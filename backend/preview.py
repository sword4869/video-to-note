"""B 站 DASH 预览：用本机凭据把流代理给结果区播放器（dash.js）。

为什么不直接 iframe 官方播放器：官方 embed 是跨站 iframe，拿不到本机保存的
SESSDATA（第三方 cookie），画质被压到 720P 以下，还不能播会员内容。这里改由
后端用已保存的凭据调 ``player/playurl``，自己生成 MPD 并代理分片，页面里就是
真·登录态。代价是本模块要自己守住下面这些边界。

安全边界（改动本文件时先读这三条）：
- 代理端点不接受 URL、host 或任何可拼进上游的参数。真实媒体地址只存在服务端
  会话里，前端只拿到随机会话 id，所以不存在"拿本机当跳板拉任意地址"的 SSRF。
- 会话 id 是 32 位随机十六进制，失配一律 404，不做任何模糊匹配。
- 上游失败（403/404，通常只是 CDN 地址过期）只允许用同一会话重新签发的
  playurl 地址重试一次；绝不回退到用户输入、也不扩大到别的域名。

凭据口径与任务一致：显式传入 > 本机加密存储。两者都没有就 401，不静默降级成
匿名播放——匿名会把"没登录"伪装成"解析失败"，用户看不出真正原因。
"""
from __future__ import annotations

import json
import logging
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import xml.sax.saxutils as saxutils
from dataclasses import dataclass, field
from typing import Any, Callable, Iterator

from .config_store import BiliCredentialsUnavailable
from .video_processor import VideoProcessor, _page_requested

LOGGER = logging.getLogger(__name__)

VIEW_API = "https://api.bilibili.com/x/web-interface/view"
PLAYURL_API = "https://api.bilibili.com/x/player/playurl"
# 与任务链路一致的真实浏览器 UA：B 站按 UA 判定风险，缺了直接 412
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
# 登录态失效的返回码：-101 账号未登录、-104 未登录/被封禁
LOGGED_OUT_CODES = frozenset({-101, -104})

SESSION_TTL_SECONDS = 3 * 3600
MAX_SESSIONS = 24
# 同一会话两次刷新 playurl 的最小间隔：多个分片同时 403 时只让第一个真的去刷新
REFRESH_THROTTLE_SECONDS = 30.0
STREAM_CHUNK_BYTES = 128 * 1024

_RANGE_RE = re.compile(r"^\d+-\d*$")
_MIME_VIDEO = "video/mp4"
_MIME_AUDIO = "audio/mp4"


class BiliPreviewError(RuntimeError):
    """预览失败：带 HTTP 状态码，路由层原样转成 JSON detail。"""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@dataclass(frozen=True)
class PreviewStream:
    kind: str
    quality: int
    bandwidth: int
    codecs: str
    mime_type: str
    width: int
    height: int
    init_range: str
    index_range: str
    urls: tuple[str, ...]


@dataclass(frozen=True)
class PreviewPage:
    page: int
    cid: int
    part: str
    duration: float


@dataclass
class PreviewSession:
    session_id: str
    bvid: str
    aid: int
    cid: int
    page: int
    part: str
    title: str
    duration: float
    pages: tuple[PreviewPage, ...]
    video: tuple[PreviewStream, ...]
    audio: tuple[PreviewStream, ...]
    durl_urls: tuple[str, ...]
    cookie: dict[str, str]
    expires_at: float
    refresh_lock: threading.Lock = field(default_factory=threading.Lock)
    last_refresh: float = 0.0


def _now() -> float:
    return time.monotonic()


def _is_range(value: Any) -> bool:
    """B 站给的是 ``0-1081`` 这种字节区间；缺了它 dash.js 无法按需取流。"""
    return bool(_RANGE_RE.match(str(value or "").strip()))


def _stream_urls(item: dict[str, Any]) -> tuple[str, ...]:
    candidates = [item.get("baseUrl"), *(item.get("backupUrl") or [])]
    return tuple(
        url
        for url in candidates
        if isinstance(url, str) and url.startswith("http")
    )


def _parse_stream(kind: str, item: dict[str, Any]) -> PreviewStream | None:
    segment_base = item.get("segment_base") or {}
    init_range = str(segment_base.get("initialization") or "").strip()
    index_range = str(segment_base.get("index_range") or "").strip()
    urls = _stream_urls(item)
    if not urls or not _is_range(init_range) or not _is_range(index_range):
        return None
    try:
        quality = int(item.get("id") or 0)
    except (TypeError, ValueError):
        quality = 0
    return PreviewStream(
        kind=kind,
        quality=quality,
        bandwidth=int(item.get("bandwidth") or 0),
        codecs=str(item.get("codecs") or ""),
        mime_type=str(item.get("mimeType") or ""),
        width=int(item.get("width") or 0),
        height=int(item.get("height") or 0),
        init_range=init_range,
        index_range=index_range,
        urls=urls,
    )


def prefer_video_streams(items: list[dict[str, Any]]) -> tuple[PreviewStream, ...]:
    """挑一套能播的视频表示。

    B 站同一档清晰度会同时下发 AVC 与 HEVC（1080P 常见 avc1 + hev1）。MSE 对
    HEVC 的支持取决于机器与硬件解码，所以优先 AVC；只有没有 AVC 时才退 HEVC，
    最后才轮到 AV1 这类更小众的编码。同一套 AdaptationSet 里不能混编码，
    因此这里只返回同一编码族的表示，按高度排序供 ABR 选择。
    """
    parsed = [stream for item in items for stream in [_parse_stream("video", item)] if stream]
    if not parsed:
        return ()
    for predicate in (
        lambda codec: codec.startswith("avc1"),
        lambda codec: codec.startswith(("hev1", "hvc1")),
    ):
        picked = tuple(stream for stream in parsed if predicate(stream.codecs.lower()))
        if picked:
            return tuple(sorted(picked, key=lambda stream: (stream.height, stream.bandwidth)))
    return tuple(sorted(parsed, key=lambda stream: (stream.height, stream.bandwidth)))


def prefer_audio_stream(items: list[dict[str, Any]]) -> tuple[PreviewStream, ...]:
    """只留一路码率最高的 AAC：预览不需要多音轨，切轨反而多一种失败面。"""
    parsed = [stream for item in items for stream in [_parse_stream("audio", item)] if stream]
    if not parsed:
        return ()
    aac = [stream for stream in parsed if stream.codecs.lower().startswith("mp4a")]
    picked = aac or parsed
    return (max(picked, key=lambda stream: stream.bandwidth),)


def _find_stream(
    streams: tuple[PreviewStream, ...], quality: int
) -> PreviewStream | None:
    return next((stream for stream in streams if stream.quality == quality), None)


def build_mpd(session: PreviewSession) -> str:
    """把 playurl 的 DASH 描述翻成 dash.js 能吃的 MPD（on-demand profile）。

    B 站每个流就是一个完整的 fMP4 文件，靠 ``SegmentBase`` 的 init/index 字节区间
    按需取，因此 MPD 里只需要一个 Representation + SegmentBase，不需要自己切分片。
    """
    duration = max(1.0, float(session.duration or 0))
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        (
            '<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" '
            'profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" '
            f'type="static" mediaPresentationDuration="PT{duration:.3f}S" '
            'minBufferTime="PT2S">'
        ),
        f'  <Period duration="PT{duration:.3f}S">',
        (
            '    <AdaptationSet contentType="video" mimeType="video/mp4" '
            'segmentAlignment="true" startWithSAP="1" '
            'subsegmentAlignment="true" subsegmentStartsWithSAP="1">'
        ),
    ]
    for stream in session.video:
        lines.extend(
            [
                (
                    f'      <Representation id="v{stream.quality}" '
                    f'bandwidth="{stream.bandwidth}" '
                    f'codecs="{saxutils.escape(stream.codecs)}" '
                    f'width="{stream.width}" height="{stream.height}">'
                ),
                f"        <BaseURL>video/{stream.quality}</BaseURL>",
                f'        <SegmentBase indexRange="{stream.index_range}">',
                f'          <Initialization range="{stream.init_range}"/>',
                "        </SegmentBase>",
                "      </Representation>",
            ]
        )
    lines.extend(["    </AdaptationSet>"])
    if session.audio:
        lines.extend(
            [
                (
                    '    <AdaptationSet contentType="audio" mimeType="audio/mp4" '
                    'segmentAlignment="true" startWithSAP="1" '
                    'subsegmentAlignment="true" subsegmentStartsWithSAP="1">'
                )
            ]
        )
        for stream in session.audio:
            lines.extend(
                [
                    (
                        f'      <Representation id="a{stream.quality}" '
                        f'bandwidth="{stream.bandwidth}" '
                        f'codecs="{saxutils.escape(stream.codecs)}">'
                    ),
                    f"        <BaseURL>audio/{stream.quality}</BaseURL>",
                    f'        <SegmentBase indexRange="{stream.index_range}">',
                    f'          <Initialization range="{stream.init_range}"/>',
                    "        </SegmentBase>",
                    "      </Representation>",
                ]
            )
        lines.extend(["    </AdaptationSet>"])
    lines.extend(["  </Period>", "</MPD>", ""])
    return "\n".join(lines)


def _item_url_params(bvid: str, aid: int, cid: int) -> dict[str, Any]:
    params: dict[str, Any] = {"cid": cid, "fnval": 16, "qn": 120, "fourk": 1}
    if bvid:
        params["bvid"] = bvid
    else:
        params["aid"] = aid
    return params


class BiliPreviewManager:
    """预览会话管理 + 分片代理。

    ``fetch_json`` 可注入，便于测试里用固定 playurl 响应跑通全部逻辑而不联网。
    生产默认走 ``VideoProcessor._bilibili_get_json``：它已经带上了 UA/Referer/
    Origin/凭据与「无签名被拒时补 wbi 签名重试」的处理。
    """

    def __init__(
        self,
        config_store: Any,
        *,
        fetch_json: Callable[[str, dict[str, Any], dict[str, str]], dict[str, Any]] | None = None,
    ) -> None:
        self._store = config_store
        self._fetch_json = fetch_json or VideoProcessor._bilibili_get_json
        self._sessions: dict[str, PreviewSession] = {}
        self._lock = threading.Lock()

    # ---- 会话与凭据 ----

    def _credentials(self, explicit: dict[str, str] | None) -> dict[str, str]:
        if explicit and str(explicit.get("sessdata") or "").strip():
            return {key: str(value) for key, value in explicit.items() if value}
        try:
            saved = self._store.load_bili_credentials()
        except BiliCredentialsUnavailable as error:
            raise BiliPreviewError(str(error), 401) from error
        if not saved or not str(saved.get("sessdata") or "").strip():
            raise BiliPreviewError(
                "预览需要 B 站登录态：请先扫码登录导入，登录后凭据会自动保存到本机",
                401,
            )
        return saved

    def _fetch(self, url: str, params: dict[str, Any], cookie: dict[str, str]) -> dict[str, Any]:
        headers = VideoProcessor._bili_headers(cookie)
        payload = self._fetch_json(url, params, headers)
        if not isinstance(payload, dict):
            raise BiliPreviewError("B 站接口返回了无法解析的响应", 502)
        if payload.get("error"):
            raise BiliPreviewError(f"B 站接口请求失败（{payload['error']}）", 502)
        code = int(payload.get("code") or 0)
        if code in LOGGED_OUT_CODES:
            raise BiliPreviewError(
                "B 站登录态已失效：请重新扫码登录后再预览", 401
            )
        if code != 0:
            message = str(payload.get("message") or "").strip()
            hint = f"code={code}" + (f" {message}" if message else "")
            raise BiliPreviewError(f"B 站接口返回失败（{hint}）", 502)
        data = payload.get("data")
        return data if isinstance(data, dict) else {}

    def resolve(
        self,
        url: str,
        cookie: dict[str, str] | None = None,
        page: int | None = None,
    ) -> dict[str, Any]:
        """解析链接 → view → playurl → 建会话。返回前端要的最小信息。"""
        text = (url or "").strip()
        if not text:
            raise BiliPreviewError("请先粘贴 B 站视频链接", 400)
        bvid, aid = VideoProcessor._bilibili_ids(text)
        if not bvid and not aid:
            raise BiliPreviewError("未能从链接解析出 B 站视频（BV/av 号）", 400)
        credentials = self._credentials(cookie)

        view = self._fetch(
            VIEW_API, {"bvid": bvid} if bvid else {"aid": aid}, credentials
        )
        pages = tuple(
            PreviewPage(
                page=int(item.get("page") or index),
                cid=int(item.get("cid") or 0),
                part=str(item.get("part") or f"P{item.get('page')}"),
                duration=float(item.get("duration") or 0),
            )
            for index, item in enumerate(view.get("pages") or [], start=1)
            if item.get("cid")
        )
        if not pages:
            raise BiliPreviewError("B 站接口没有返回分 P 信息（网络或风控异常）", 502)
        wanted = int(page or _page_requested(text) or 1)
        chosen = next((item for item in pages if item.page == wanted), pages[0])

        playurl = self._fetch(
            PLAYURL_API, _item_url_params(bvid or "", aid or 0, chosen.cid), credentials
        )
        video = prefer_video_streams(playurl.get("video") or [])
        if not video:
            # 兼容旧接口形态：dash 可能被放在 data.dash 下
            dash = playurl.get("dash") or {}
            video = prefer_video_streams(dash.get("video") or [])
            audio = prefer_audio_stream(dash.get("audio") or [])
            playurl = {**playurl, **dash}
        else:
            audio = prefer_audio_stream(playurl.get("audio") or [])
        durl_urls = tuple(
            str(item.get("url") or "")
            for item in playurl.get("durl") or []
            if str(item.get("url") or "").startswith("http")
        )
        if not video and not durl_urls:
            raise BiliPreviewError(
                "B 站没有返回可播放的流（可能需要大会员，或该视频禁止外站播放）", 502
            )

        duration = float(chosen.duration or view.get("duration") or 0)
        session = PreviewSession(
            session_id=uuid.uuid4().hex,
            bvid=bvid or "",
            aid=int(aid or 0),
            cid=chosen.cid,
            page=chosen.page,
            part=chosen.part,
            title=str(view.get("title") or ""),
            duration=duration,
            pages=pages,
            video=video,
            audio=audio,
            durl_urls=durl_urls,
            cookie=credentials,
            expires_at=_now() + SESSION_TTL_SECONDS,
        )
        self._remember(session)
        best = video[-1] if video else None
        return {
            "session_id": session.session_id,
            "title": session.title,
            "bvid": session.bvid,
            "page": session.page,
            "part": session.part,
            "duration": round(duration, 2),
            "pages": [
                {"page": item.page, "part": item.part, "duration": round(item.duration, 2)}
                for item in pages
            ],
            "manifest_url": f"/api/bili-preview/{session.session_id}/manifest.mpd",
            "fallback_url": (
                f"/api/bili-preview/{session.session_id}/durl/0"
                if session.durl_urls
                else None
            ),
            "width": best.width if best else 0,
            "height": best.height if best else 0,
            "codec": best.codecs if best else "",
            "qualities": [
                {
                    "height": stream.height,
                    "codecs": stream.codecs,
                    "bandwidth": stream.bandwidth,
                }
                for stream in session.video
            ],
        }

    def _remember(self, session: PreviewSession) -> None:
        with self._lock:
            now = _now()
            for session_id in [
                key for key, value in self._sessions.items() if value.expires_at <= now
            ]:
                del self._sessions[session_id]
            while len(self._sessions) >= MAX_SESSIONS:
                oldest = min(self._sessions.values(), key=lambda item: item.expires_at)
                del self._sessions[oldest.session_id]
            self._sessions[session.session_id] = session

    def session(self, session_id: str) -> PreviewSession:
        with self._lock:
            session = self._sessions.get(session_id)
        if session is None:
            raise BiliPreviewError("预览会话不存在或已过期，请重新粘贴链接", 404)
        if session.expires_at <= _now():
            with self._lock:
                self._sessions.pop(session_id, None)
            raise BiliPreviewError("预览会话已过期，请重新粘贴链接", 410)
        return session

    # ---- MPD ----

    def manifest(self, session_id: str) -> str:
        session = self.session(session_id)
        if not session.video:
            raise BiliPreviewError("该视频没有可用的 DASH 流", 502)
        return build_mpd(session)

    # ---- 分片代理 ----

    def open_stream(
        self, session_id: str, kind: str, quality: int, range_header: str | None
    ) -> tuple[int, dict[str, str], Any]:
        """打开上游流并透传 Range。

        返回 ``(状态码, 响应头, 上游响应对象)``，由路由层包成 StreamingResponse。
        上游地址过期（403/404）时用同一会话重新签发的地址重试一次——这是 B 站
        CDN 地址约两小时过期的正常现象，不该让用户重新粘贴链接。
        """
        session = self.session(session_id)
        if kind == "durl":
            if not session.durl_urls:
                raise BiliPreviewError("该视频没有单文件备用流", 404)
            response = self._open_urls(session.durl_urls, range_header)
            if response is None:
                raise BiliPreviewError("备用流地址已失效，请重新粘贴链接", 502)
            return self._response_tuple(response, "video")

        streams = session.video if kind == "video" else session.audio if kind == "audio" else None
        if streams is None:
            raise BiliPreviewError("未知的流类型", 404)
        stream = _find_stream(streams, quality)
        if stream is None:
            raise BiliPreviewError("该清晰度不存在或已失效，请重新粘贴链接", 404)
        response = self._open_urls(stream.urls, range_header)
        if response is not None:
            return self._response_tuple(response, kind)

        self._refresh(session)
        streams = session.video if kind == "video" else session.audio
        stream = _find_stream(streams, quality)
        if stream is None:
            raise BiliPreviewError("清晰度已变化，请重新粘贴链接", 404)
        response = self._open_urls(stream.urls, range_header)
        if response is None:
            raise BiliPreviewError("媒体地址刷新后仍不可用（可能是风控），请稍后重试", 502)
        return self._response_tuple(response, kind)

    def _refresh(self, session: PreviewSession) -> None:
        """重新调 playurl 换一批地址；节流避免并发分片把接口打成风控。"""
        with session.refresh_lock:
            if _now() - session.last_refresh < REFRESH_THROTTLE_SECONDS:
                return
            playurl = self._fetch(
                PLAYURL_API,
                _item_url_params(session.bvid, session.aid, session.cid),
                session.cookie,
            )
            video = prefer_video_streams(playurl.get("video") or [])
            audio = prefer_audio_stream(playurl.get("audio") or [])
            if not video:
                dash = playurl.get("dash") or {}
                video = prefer_video_streams(dash.get("video") or [])
                audio = prefer_audio_stream(dash.get("audio") or [])
            if video:
                session.video = video
            if audio:
                session.audio = audio
            durl_urls = tuple(
                str(item.get("url") or "")
                for item in playurl.get("durl") or []
                if str(item.get("url") or "").startswith("http")
            )
            if durl_urls:
                session.durl_urls = durl_urls
            session.last_refresh = _now()

    @staticmethod
    def _open_urls(urls: tuple[str, ...], range_header: str | None) -> Any:
        headers = {
            "User-Agent": USER_AGENT,
            "Referer": "https://www.bilibili.com/",
            "Origin": "https://www.bilibili.com",
            "Accept": "*/*",
        }
        if range_header:
            headers["Range"] = range_header
        for url in urls:
            try:
                return urllib.request.urlopen(
                    urllib.request.Request(url, headers=headers), timeout=30
                )
            except urllib.error.HTTPError as error:
                error.close()
                # 403/404/412 是地址过期的典型形态；其他状态码继续试备用地址
                continue
            except Exception as error:  # noqa: BLE001 - 交给调用方统一成 502
                LOGGER.debug("预览分片请求失败：%s", error)
                continue
        return None

    @staticmethod
    def _response_tuple(
        response: Any, kind: str
    ) -> tuple[int, dict[str, str], Any]:
        status = int(getattr(response, "status", None) or response.getcode() or 200)
        upstream = response.headers
        headers: dict[str, str] = {
            "Accept-Ranges": "bytes",
            "Cache-Control": "no-store",
        }
        for name in ("Content-Type", "Content-Length", "Content-Range"):
            value = upstream.get(name)
            if value:
                headers[name] = value
        if "Content-Type" not in headers:
            # MSE 用 MPD 里的 mimeType 选 SourceBuffer，这里只保证不是 octet-stream
            headers["Content-Type"] = (
                _MIME_AUDIO if kind == "audio" else _MIME_VIDEO
            )
        if "Content-Range" in headers and status == 200:
            status = 206
        return status, headers, response


def iter_response(response: Any) -> Iterator[bytes]:
    """把上游响应分块吐给客户端；客户端中途断开时也要关掉上游连接。"""
    try:
        while True:
            chunk = response.read(STREAM_CHUNK_BYTES)
            if not chunk:
                break
            yield chunk
    finally:
        response.close()


def parse_request_body(body: dict[str, Any]) -> tuple[str, dict[str, str] | None, int | None]:
    """把路由层的 JSON 请求体收成 (url, cookie, page)，保持路由薄。"""
    url = str(body.get("video_url") or "").strip()
    cookie: dict[str, str] | None = None
    raw_cookie = body.get("bilibili_cookie")
    if isinstance(raw_cookie, dict):
        fields = {
            key: str(raw_cookie.get(key) or "").strip()
            for key in ("sessdata", "bili_jct", "buvid3")
        }
        if fields["sessdata"]:
            cookie = fields
    page_value = body.get("page")
    try:
        page = int(page_value) if page_value not in (None, "") else None
    except (TypeError, ValueError):
        page = None
    return url, cookie, page
