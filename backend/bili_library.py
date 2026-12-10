"""B 站素材库：只读地列出「收藏夹」与「稍后再看」。

为什么单独一个模块
------------------
首页输入框只认一条链接；收藏夹/稍后再看是「一堆链接」，读法、错误口径和缓存策略
都不一样，塞进 ``video_processor`` 会让那个文件更沉。这里只做三件事：

1. ``login_state``：一次 ``/x/web-interface/nav``，拿 mid 并判断登录是否还有效；
2. ``list_folders`` / ``folder_items`` / ``watch_later``：把 B 站的原始字段
   压成前端直接能画的一张卡片；
3. 错误翻译：未登录（-101）、风控（-412 / -352）、收藏夹不存在（-404）各自
   说清该干什么，别退化成「你没有收藏夹」。

边界
----
**只读**。不移出收藏夹、不删稍后再看：写接口要 csrf（bili_jct），还会明显扩大
风控暴露面，等只读版本站稳再说。

凭据由调用方决定（显式传入 > 本机加密存储），这里不碰 config_store。
"""
from __future__ import annotations

import hashlib
import threading
import time
from typing import Any

from .video_processor import VideoProcessor

NAV_URL = "https://api.bilibili.com/x/web-interface/nav"
FOLDERS_URL = "https://api.bilibili.com/x/v3/fav/folder/created/list-all"
FAV_ITEMS_URL = "https://api.bilibili.com/x/v3/fav/resource/list"
TOVIEW_URL = "https://api.bilibili.com/x/v2/history/toview"

# 收藏夹内容接口一页最多 20 条，写大了 B 站会按 20 返回，前端就没法判断「还有没有下一页」
PAGE_SIZE = 20

# 列表不是实时数据：短时间内反复开关弹窗没必要重打接口，也少给风控递话柄
FOLDERS_TTL = 300.0
FAV_ITEMS_TTL = 180.0
TOVIEW_TTL = 60.0
NAV_TTL = 600.0

# 连续翻页时人为留一点间隔：收藏夹翻 10 页只要 3 秒，但对 B 站就是 10 次请求
MIN_REQUEST_INTERVAL = 0.3

_cache: dict[str, tuple[float, Any]] = {}
_cache_lock = threading.Lock()
_throttle_lock = threading.Lock()
_last_request_at = 0.0


class BiliLibraryError(Exception):
    """带 HTTP 状态码的错误：main 直接拿它回给前端，不再二次翻译。"""

    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message


# ---- 缓存 / 限速 ----


def _account_key(cookie: dict[str, str] | None) -> str:
    """只拿 SESSDATA 的摘要做缓存键：换账号时不会读到上一个人的收藏夹。"""
    sessdata = (cookie or {}).get("sessdata", "")
    return hashlib.sha256(sessdata.encode("utf-8")).hexdigest()[:16]


def _cache_get(key: str) -> Any | None:
    with _cache_lock:
        hit = _cache.get(key)
        if hit is None:
            return None
        expires_at, value = hit
        if expires_at < time.monotonic():
            _cache.pop(key, None)
            return None
        return value


def _cache_set(key: str, value: Any, ttl: float) -> None:
    with _cache_lock:
        _cache[key] = (time.monotonic() + ttl, value)


def reset_cache() -> None:
    """测试与「手动刷新」共用：把这一轮读到的列表全部作废。"""
    with _cache_lock:
        _cache.clear()


def _throttle() -> None:
    global _last_request_at
    with _throttle_lock:
        wait = MIN_REQUEST_INTERVAL - (time.monotonic() - _last_request_at)
        if wait > 0:
            time.sleep(wait)
        _last_request_at = time.monotonic()


# ---- HTTP ----


def _request(url: str, params: dict[str, Any], cookie: dict[str, str] | None) -> dict[str, Any]:
    """打 B 站 JSON 接口；传输层失败直接抛，业务码交给 ``_data_of`` 翻译。

    复用 ``VideoProcessor`` 的请求头与「无签名被拒就补 wbi 签名」的兜底：
    ``fav/resource/list`` 要不要签名各路说法不一致，两边都试一次最省事。
    """
    _throttle()
    payload = VideoProcessor._bilibili_get_json(
        url, params, VideoProcessor._bili_headers(cookie)
    )
    if payload.get("error"):
        raise BiliLibraryError(502, f"连接 B 站失败：{payload['error']}")
    return payload


def _data_of(payload: dict[str, Any], action: str) -> dict[str, Any]:
    code = payload.get("code")
    if code == 0:
        data = payload.get("data")
        return data if isinstance(data, dict) else {}
    message = str(payload.get("message") or "").strip()
    if code == -101:
        raise BiliLibraryError(401, "B 站还没有登录，或登录已过期；请扫码登录后再打开。")
    if code in (-412, -352):
        raise BiliLibraryError(
            502,
            f"B 站风控拦截（{code}）：稍等一会儿再刷新，短时间内反复打开更容易被拦。",
        )
    if code == -403:
        raise BiliLibraryError(403, "这个收藏夹没有访问权限（可能是别人的私密收藏夹）。")
    if code == -404:
        raise BiliLibraryError(404, "收藏夹不存在或已删除。")
    suffix = f"（B 站返回 {code}：{message}）" if message else f"（B 站返回 {code}）"
    raise BiliLibraryError(502, f"{action}失败{suffix}")


# ---- 字段归一化 ----


def _int(value: Any) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return 0


def _cover_url(value: Any) -> str:
    text = str(value or "").strip()
    if text.startswith("//"):
        return "https:" + text
    if text.startswith("http://"):
        return "https://" + text[len("http://") :]
    return text


def _video_url(bvid: str) -> str:
    return f"https://www.bilibili.com/video/{bvid}" if bvid else ""


def _fav_item(raw: dict[str, Any]) -> dict[str, Any]:
    bvid = str(raw.get("bvid") or raw.get("bv_id") or "")
    # attr 是位图：0 才是正常可看的稿件，其余（失效/私有/付费）点了也播不了
    available = _int(raw.get("attr")) == 0
    return {
        "bvid": bvid,
        "url": _video_url(bvid),
        "title": str(raw.get("title") or "（无标题）"),
        "cover": _cover_url(raw.get("cover")),
        "duration": _int(raw.get("duration")),
        "owner": str((raw.get("upper") or {}).get("name") or ""),
        "progress": 0,
        "available": available,
        "fav_time": _int(raw.get("fav_time")),
    }


def _toview_item(raw: dict[str, Any]) -> dict[str, Any]:
    bvid = str(raw.get("bvid") or "")
    duration = _int(raw.get("duration"))
    progress = _int(raw.get("progress"))
    if duration and progress >= duration:
        progress = 0  # 已看完就别再显示"看到 12:34"了
    return {
        "bvid": bvid,
        "url": _video_url(bvid),
        "title": str(raw.get("title") or "（无标题）"),
        "cover": _cover_url(raw.get("pic") or raw.get("cover")),
        "duration": duration,
        "owner": str((raw.get("owner") or {}).get("name") or ""),
        "progress": progress,
        "available": _int(raw.get("attr")) == 0,
        "fav_time": _int(raw.get("add_at")),
    }


# ---- 对外接口 ----


def login_state(cookie: dict[str, str] | None) -> dict[str, Any]:
    key = f"nav:{_account_key(cookie)}"
    cached = _cache_get(key)
    if cached is not None:
        return cached
    payload = _request(NAV_URL, {}, cookie)
    data = _data_of(payload, "读取 B 站登录状态")
    if not data.get("isLogin"):
        raise BiliLibraryError(401, "B 站还没有登录，或登录已过期；请扫码登录后再打开。")
    state = {
        "mid": _int(data.get("mid")),
        "name": str(data.get("uname") or ""),
        "avatar": _cover_url(data.get("face")),
    }
    _cache_set(key, state, NAV_TTL)
    return state


def list_folders(cookie: dict[str, str] | None) -> dict[str, Any]:
    state = login_state(cookie)
    mid = state["mid"]
    key = f"folders:{_account_key(cookie)}:{mid}"
    cached = _cache_get(key)
    if cached is None:
        payload = _request(FOLDERS_URL, {"up_mid": mid}, cookie)
        data = _data_of(payload, "读取收藏夹列表")
        folders = []
        for raw in data.get("list") or []:
            if not isinstance(raw, dict):
                continue
            folders.append(
                {
                    "id": _int(raw.get("id")),
                    "title": str(raw.get("title") or "未命名收藏夹"),
                    "count": _int(raw.get("media_count")),
                    "private": bool(_int(raw.get("attr"))),
                }
            )
        cached = {"user": state, "folders": folders}
        _cache_set(key, cached, FOLDERS_TTL)
    return {"user": cached["user"], "folders": [dict(folder) for folder in cached["folders"]]}


def folder_items(
    cookie: dict[str, str] | None,
    media_id: int,
    page: int = 1,
    order: str = "mtime",
) -> dict[str, Any]:
    media_id = _int(media_id)
    if media_id <= 0:
        raise BiliLibraryError(400, "收藏夹 id 不合法。")
    page = max(1, _int(page) or 1)
    order = order if order in {"mtime", "view", "pubtime"} else "mtime"
    key = f"fav:{_account_key(cookie)}:{media_id}:{page}:{order}"
    cached = _cache_get(key)
    if cached is None:
        params = {
            "media_id": media_id,
            "pn": page,
            "ps": PAGE_SIZE,
            "order": order,
            "platform": "web",
        }
        data = _data_of(_request(FAV_ITEMS_URL, params, cookie), "读取收藏夹内容")
        info = data.get("info") if isinstance(data.get("info"), dict) else {}
        items = [
            _fav_item(raw)
            for raw in data.get("medias") or []
            if isinstance(raw, dict) and (raw.get("bvid") or raw.get("bv_id"))
        ]
        cached = {
            "folder": {
                "id": media_id,
                "title": str(info.get("title") or ""),
                "total": _int(info.get("media_count")),
            },
            "items": items,
            "page": page,
            # 空目录时 B 站给 medias=null、has_more=false，这里直接兜住
            "has_more": bool(data.get("has_more")),
            "order": order,
        }
        _cache_set(key, cached, FAV_ITEMS_TTL)
    return {
        "folder": dict(cached["folder"]),
        "items": [dict(item) for item in cached["items"]],
        "page": cached["page"],
        "has_more": cached["has_more"],
        "order": cached["order"],
    }


def watch_later(cookie: dict[str, str] | None) -> dict[str, Any]:
    key = f"toview:{_account_key(cookie)}"
    cached = _cache_get(key)
    if cached is None:
        data = _data_of(_request(TOVIEW_URL, {}, cookie), "读取稍后再看")
        items = [
            _toview_item(raw)
            for raw in data.get("list") or []
            if isinstance(raw, dict) and raw.get("bvid")
        ]
        cached = {"items": items, "total": _int(data.get("count")) or len(items)}
        _cache_set(key, cached, TOVIEW_TTL)
    return {"items": [dict(item) for item in cached["items"]], "total": cached["total"]}
