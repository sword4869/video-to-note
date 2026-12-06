"""B 站扫码登录：直接走 passport 的二维码协议，二维码在本地生成。

早先的实现是拉起一个独立的 Edge/Chrome（CDP）让用户扫窗口里的码。这条路在部分
机器上不可靠：由后台服务拉起的**可见**浏览器窗口，渲染进程会崩（`_bili_profile/
Crashpad/reports` 里留下 dump），用户只看到一片白，而后端只认「进程还活着」，
于是一直等到超时。无头模式在同样的机器上也会让 CDP 命令超时。

现在改为纯 HTTP，全程不启动浏览器：

    GET /x/passport-login/web/qrcode/generate
        → data.url（二维码内容）+ data.qrcode_key
    GET /x/passport-login/web/qrcode/poll?qrcode_key=…
        → data.code: 86101 未扫码 / 86090 已扫码待确认 / 86038 二维码失效 / 0 成功
    成功后 Set-Cookie 带 SESSDATA / bili_jct / buvid3（data.url 里是同样参数的 URL 编码版）

二维码用 ``qrcode`` 在本地画成 PNG，由 ``/api/bili-login/qr`` 直接给前端显示。
好处是：不依赖浏览器与 GPU、失败点少（只有两个 JSON 接口）、错误能直接说清楚
（过期 / 未扫码 / 已扫码待确认）。

管理器自己不留 cookie 副本；拿到 cookie 时交给构造时传入的 ``save_cookies`` 落本机
（由 main 接成加密存储）。
"""
from __future__ import annotations

import asyncio
import json
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from io import BytesIO
from pathlib import Path
from typing import Any, Callable

GENERATE_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/generate"
POLL_URL = "https://passport.bilibili.com/x/passport-login/web/qrcode/poll"
BILI_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
)
# 官方二维码 180 秒失效；留 5 秒余量，避免刚好在边界上还告诉用户「能扫」
QR_TTL_SECONDS = 175
# 前端每 2 秒轮询一次状态；后端再兜一层，避免多个标签页把它打成高频请求
POLL_MIN_INTERVAL_SECONDS = 1.2

# data.code 的口径（B 站二维码协议）
STATE_SCANNED = 86090
STATE_EXPIRED = 86038
STATE_WAITING = 86101

# 只认这几个；其余 cookie 由 B 站自己维护，不需要落盘
_COOKIE_FIELDS = (
    ("SESSDATA", "sessdata"),
    ("bili_jct", "bili_jct"),
    ("buvid3", "buvid3"),
)

# 直连优先：B 站在国内，走系统代理反而容易被 Clash 规则带偏
_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _request_json(url: str) -> tuple[dict[str, Any], list[str]]:
    """请求 JSON，同时把 Set-Cookie 头带回来（登录成功时要靠它取 SESSDATA）。"""
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": BILI_USER_AGENT,
            "Referer": "https://www.bilibili.com/",
        },
    )
    try:
        response = _DIRECT_OPENER.open(request, timeout=12)
    except Exception:
        # 直连失败（公司网络必须走代理之类）再退回系统代理重试一次
        response = urllib.request.urlopen(request, timeout=12)
    with response:
        payload = json.loads(response.read().decode("utf-8", "replace"))
        set_cookies = response.headers.get_all("Set-Cookie") or []
    return payload, set_cookies


def render_qr_png(content: str) -> bytes:
    """把登录链接画成二维码 PNG。本地生成，不走任何外部服务。"""
    import qrcode

    image = qrcode.make(content)
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


@dataclass
class BiliQrSession:
    """一次扫码会话：qrcode_key 决定查询哪个码，png 是本地画好的图片。"""

    key: str
    url: str
    png: bytes
    created_at: float
    state: str = "waiting"  # waiting | ready | timeout | failed
    message: str = "请用 B 站手机 App 扫码登录"
    cookies: dict[str, str] | None = None
    saved: bool = False
    save_error: str = ""
    last_poll: float = 0.0


class BiliLoginManager:
    def __init__(
        self,
        profile_root: Path | None = None,
        save_cookies: Callable[[dict[str, str]], None] | None = None,
    ) -> None:
        # profile_root 只为兼容既有构造签名保留：扫码路径不再落浏览器 profile
        self.profile_root = profile_root
        self.save_cookies = save_cookies
        self.session: BiliQrSession | None = None

    # ---- 对外接口 ----

    async def start(self, force: bool = False) -> dict[str, Any]:
        existing = self.session
        if (
            not force
            and existing is not None
            and existing.state == "waiting"
            and not self._expired(existing)
        ):
            return self._describe()
        try:
            session = await asyncio.to_thread(self._generate)
        except Exception as exc:  # noqa: BLE001 - 网络/接口异常都归为「生成失败」
            self.session = None
            return {
                "ok": False,
                "state": "failed",
                "cookies": None,
                "message": f"生成登录二维码失败：{exc}",
                "has_qr": False,
            }
        self.session = session
        return self._describe()

    async def status(self) -> dict[str, Any]:
        session = self.session
        if session is None:
            return self._describe()
        if session.state == "ready":
            return self._describe()
        if self._expired(session):
            session.state = "timeout"
            session.message = "二维码已失效，请点「扫码登录导入」重新获取"
            return self._describe()
        if time.time() - session.last_poll < POLL_MIN_INTERVAL_SECONDS:
            return self._describe()
        session.last_poll = time.time()
        try:
            payload, set_cookies = await asyncio.to_thread(self._poll, session.key)
        except Exception as exc:  # noqa: BLE001 - 轮询失败不该让会话直接死掉
            session.message = f"状态查询失败，正在重试（{type(exc).__name__}）"
            return self._describe()
        return self._apply_poll(session, payload, set_cookies)

    async def cancel(self) -> dict[str, Any]:
        self.session = None
        return {"ok": True, "message": "登录会话已结束", "state": "idle", "cookies": None}

    def qr_png(self) -> bytes | None:
        session = self.session
        if session is None or session.state != "waiting":
            return None
        return session.png

    # ---- 内部实现 ----

    @staticmethod
    def _expired(session: BiliQrSession) -> bool:
        return time.time() - session.created_at > QR_TTL_SECONDS

    def _generate(self) -> BiliQrSession:
        payload, _ = _request_json(GENERATE_URL)
        if payload.get("code") != 0:
            raise RuntimeError(
                f"接口返回 code={payload.get('code')} {payload.get('message') or ''}".strip()
            )
        data = payload.get("data") or {}
        key = str(data.get("qrcode_key") or "").strip()
        url = str(data.get("url") or "").strip()
        if not key or not url:
            raise RuntimeError("接口没有返回二维码内容")
        return BiliQrSession(
            key=key,
            url=url,
            png=render_qr_png(url),
            created_at=time.time(),
        )

    def _poll(self, key: str) -> tuple[dict[str, Any], list[str]]:
        return _request_json(f"{POLL_URL}?qrcode_key={urllib.parse.quote(key)}")

    def _apply_poll(
        self,
        session: BiliQrSession,
        payload: dict[str, Any],
        set_cookies: list[str],
    ) -> dict[str, Any]:
        if payload.get("code") != 0:
            session.message = (
                f"状态查询被拒绝（code={payload.get('code')} "
                f"{payload.get('message') or ''}）".strip()
            )
            return self._describe()
        data = payload.get("data") or {}
        code = int(data.get("code") or 0)
        if code == STATE_WAITING:
            session.message = "请用 B 站手机 App 扫码登录"
        elif code == STATE_SCANNED:
            session.message = "已扫码，请在手机上确认登录"
        elif code == STATE_EXPIRED:
            session.state = "timeout"
            session.message = "二维码已失效，请点「扫码登录导入」重新获取"
        elif code == 0:
            cookies = self._extract_cookies(payload, set_cookies)
            if not cookies.get("sessdata"):
                session.state = "failed"
                session.message = "登录返回成功，但没有拿到 SESSDATA（接口口径变化？）"
                return self._describe()
            session.cookies = cookies
            session.state = "ready"
            session.message = "登录成功，凭据已导入"
            self._save(session, cookies)
        else:
            session.message = f"等待扫码登录（状态码 {code}）"
        return self._describe()

    @staticmethod
    def _extract_cookies(
        payload: dict[str, Any], set_cookies: list[str]
    ) -> dict[str, str]:
        found: dict[str, str] = {}
        # Set-Cookie 给的是原始值，优先用它
        for header in set_cookies:
            pair = header.split(";", 1)[0]
            name, _, value = pair.partition("=")
            name = name.strip()
            for raw, field_name in _COOKIE_FIELDS:
                if name == raw and value.strip():
                    found[field_name] = value.strip()
        # 成功响应里的 data.url 也带着同样参数（URL 编码），补 Set-Cookie 缺的字段
        query = urllib.parse.parse_qs(
            urllib.parse.urlparse(str((payload.get("data") or {}).get("url") or "")).query
        )
        for raw, field_name in _COOKIE_FIELDS:
            if field_name not in found and query.get(raw):
                found[field_name] = urllib.parse.unquote(query[raw][-1])
        return found

    def _save(self, session: BiliQrSession, cookies: dict[str, str]) -> None:
        if self.save_cookies is None:
            return
        # 扫一次码就得重扫一遍是群测里真实的抱怨：拿到就替用户存进本机。存失败不能把
        # 这次登录判成失败——cookie 已经在手里，这一趟至少得在页面里可用。
        try:
            self.save_cookies(cookies)
            session.saved = True
        except Exception as exc:  # noqa: BLE001
            session.save_error = str(exc)
            session.message = "登录成功，但凭据没能存进本机（本次仍可用）"

    def _describe(self) -> dict[str, Any]:
        session = self.session
        if session is None:
            return {
                "ok": False,
                "state": "idle",
                "cookies": None,
                "message": "无进行中的登录会话",
                "has_qr": False,
                "saved": False,
                "save_error": "",
            }
        return {
            "ok": True,
            "state": session.state,
            "cookies": session.cookies,
            "message": session.message,
            "has_qr": session.state == "waiting",
            "saved": session.saved,
            "save_error": session.save_error,
        }
