"""B 站 DASH 预览会话的后端约束测试（结果区播放器用）。

盯三类只能靠线上事故发现的错：
1. MPD 里 SegmentBase 的 init/index 区间写错一个字节，整段就播不了，而 dash.js
   只会报 "manifest parse error"，界面上根本看不出是这里；
2. 同一档清晰度同时下发 AVC/HEVC，混进一个 AdaptationSet 会让部分机器整段黑屏；
3. 代理端点只要肯接受 URL 参数，本机就成了开放 SSRF 跳板——所以这里钉住"只认会话里
   已解析的流"和"未知会话一律 404"。
"""
from __future__ import annotations

import xml.etree.ElementTree as ET

import pytest

from backend.preview import (
    BiliPreviewError,
    BiliPreviewManager,
    build_mpd,
    parse_request_body,
    prefer_audio_stream,
    prefer_video_streams,
)

NS = {"dash": "urn:mpeg:dash:schema:mpd:2011"}
BV = "BV1GJ411x7h7"


class _Store:
    def __init__(self, credentials: dict[str, str] | None) -> None:
        self.credentials = credentials

    def load_bili_credentials(self) -> dict[str, str] | None:
        return self.credentials


def _item(kind: str, quality: int, height: int, codec: str, bandwidth: int, **extra):
    item = {
        "id": quality,
        "baseUrl": f"https://cdn.example.com/{kind}{quality}.m4s",
        "backupUrl": [f"https://backup.example.com/{kind}{quality}.m4s"],
        "bandwidth": bandwidth,
        "mimeType": "video/mp4" if kind == "video" else "audio/mp4",
        "codecs": codec,
        "width": 1920 if kind == "video" else 0,
        "height": height if kind == "video" else 0,
        "segment_base": {"initialization": "0-1081", "index_range": "1082-1629"},
    }
    item.update(extra)
    return item


def _view_payload(pages: int = 2) -> dict:
    return {
        "code": 0,
        "data": {
            "title": "测试视频",
            "duration": 120,
            "pages": [
                {"page": index, "cid": 1000 + index, "part": f"P{index}", "duration": 60}
                for index in range(1, pages + 1)
            ],
        },
    }


def _playurl_payload(video=None, audio=None, durl=None) -> dict:
    return {
        "code": 0,
        "data": {
            "dash": {
                "video": video
                if video is not None
                else [
                    _item("video", 80, 1080, "avc1.640032", 2629444),
                    _item("video", 64, 720, "avc1.640028", 1752673),
                    _item("video", 80, 1080, "hev1.1.6.L150.90", 749418),
                ],
                "audio": audio
                if audio is not None
                else [
                    _item("audio", 30280, 0, "mp4a.40.2", 203786),
                    _item("audio", 30216, 0, "mp4a.40.5", 43962),
                ],
            },
            "durl": durl or [],
        },
    }


def _manager(playurl=None, view=None, credentials=None) -> BiliPreviewManager:
    store = _Store(
        credentials if credentials is not None else {"sessdata": "fake", "bili_jct": ""}
    )
    resolved_view = view or _view_payload()
    resolved_playurl = playurl or _playurl_payload()

    def fetch(url: str, params: dict, headers: dict) -> dict:
        if url.endswith("/view"):
            return resolved_view
        if url.endswith("/player/playurl"):
            return resolved_playurl
        raise AssertionError(f"unexpected url {url}")

    return BiliPreviewManager(store, fetch_json=fetch)


def test_resolve_returns_manifest_and_best_quality() -> None:
    manager = _manager()
    payload = manager.resolve(f"https://www.bilibili.com/video/{BV}")
    assert payload["bvid"] == BV
    assert payload["page"] == 1
    assert payload["height"] == 1080
    assert payload["codec"].startswith("avc1")
    assert payload["manifest_url"].endswith("/manifest.mpd")
    assert payload["duration"] == pytest.approx(60.0)


def test_manifest_is_on_demand_with_segment_base() -> None:
    manager = _manager()
    payload = manager.resolve(f"https://www.bilibili.com/video/{BV}")
    manifest = manager.manifest(payload["session_id"])
    root = ET.fromstring(manifest)
    assert root.tag == f"{{{NS['dash']}}}MPD"
    assert root.get("type") == "static"
    period = root.find("dash:Period", NS)
    assert period is not None
    video_sets = period.findall("dash:AdaptationSet", NS)
    assert [item.get("contentType") for item in video_sets] == ["video", "audio"]

    video = video_sets[0]
    reps = video.findall("dash:Representation", NS)
    # 只保留 AVC：HEVC 那一路不能混进同一个 AdaptationSet
    assert {rep.get("codecs") for rep in reps} == {"avc1.640032", "avc1.640028"}
    best = max(reps, key=lambda rep: int(rep.get("height")))
    assert best.get("height") == "1080"
    assert best.find("dash:BaseURL", NS).text == "video/80"
    segment_base = best.find("dash:SegmentBase", NS)
    assert segment_base.get("indexRange") == "1082-1629"
    init = segment_base.find("dash:Initialization", NS)
    assert init.get("range") == "0-1081"

    audio = video_sets[1]
    audio_rep = audio.find("dash:Representation", NS)
    assert audio_rep.get("codecs") == "mp4a.40.2"
    assert audio_rep.find("dash:BaseURL", NS).text == "audio/30280"


def test_resolve_honours_page_param() -> None:
    manager = _manager()
    payload = manager.resolve(f"https://www.bilibili.com/video/{BV}", page=2)
    assert payload["page"] == 2
    assert payload["part"] == "P2"


def test_url_page_param_is_followed() -> None:
    manager = _manager()
    payload = manager.resolve(f"https://www.bilibili.com/video/{BV}?p=2")
    assert payload["page"] == 2


def test_codec_preference_keeps_one_family() -> None:
    streams = prefer_video_streams(
        [
            _item("video", 80, 1080, "av01.0.08M.08", 900000),
            _item("video", 80, 1080, "hev1.1.6.L150.90", 749418),
            _item("video", 80, 1080, "avc1.640032", 2629444),
        ]
    )
    assert {stream.codecs for stream in streams} == {"avc1.640032"}


def test_codec_preference_falls_back_to_hevc() -> None:
    streams = prefer_video_streams(
        [
            _item("video", 80, 1080, "hev1.1.6.L150.90", 749418),
            _item("video", 64, 720, "hev1.1.6.L120.90", 358814),
        ]
    )
    assert {stream.codecs for stream in streams} == {
        "hev1.1.6.L150.90",
        "hev1.1.6.L120.90",
    }


def test_audio_keeps_only_highest_aac() -> None:
    streams = prefer_audio_stream(
        [
            _item("audio", 30280, 0, "mp4a.40.2", 203786),
            _item("audio", 30216, 0, "mp4a.40.5", 43962),
        ]
    )
    assert [stream.quality for stream in streams] == [30280]


def test_stream_without_index_range_is_unusable() -> None:
    broken = _item("video", 80, 1080, "avc1.640032", 2629444, segment_base={})
    assert prefer_video_streams([broken]) == ()


def test_resolve_without_credentials_is_401() -> None:
    manager = _manager(credentials=None)
    store = _Store(None)
    manager._store = store  # noqa: SLF001
    with pytest.raises(BiliPreviewError) as error:
        manager.resolve(f"https://www.bilibili.com/video/{BV}")
    assert error.value.status_code == 401
    assert "登录" in error.value.message


def test_expired_credentials_is_401_not_anonymous() -> None:
    manager = _manager(playurl={"code": -101, "message": "账号未登录"})
    with pytest.raises(BiliPreviewError) as error:
        manager.resolve(f"https://www.bilibili.com/video/{BV}")
    assert error.value.status_code == 401


def test_unknown_session_is_404() -> None:
    manager = _manager()
    with pytest.raises(BiliPreviewError) as error:
        manager.manifest("not-a-session")
    assert error.value.status_code == 404


def test_unknown_quality_is_404_without_upstream_call() -> None:
    manager = _manager()
    payload = manager.resolve(f"https://www.bilibili.com/video/{BV}")
    with pytest.raises(BiliPreviewError) as error:
        manager.open_stream(payload["session_id"], "video", 999, "bytes=0-1")
    assert error.value.status_code == 404


def test_durl_fallback_is_exposed_when_dash_missing() -> None:
    playurl = _playurl_payload(
        video=[], durl=[{"url": "https://cdn.example.com/all.mp4"}]
    )
    manager = _manager(playurl=playurl)
    payload = manager.resolve(f"https://www.bilibili.com/video/{BV}")
    assert payload["fallback_url"].endswith("/durl/0")
    with pytest.raises(BiliPreviewError) as error:
        manager.manifest(payload["session_id"])
    assert error.value.status_code == 502


def test_parse_request_body_requires_sessdata_for_explicit_cookie() -> None:
    url, cookie, page = parse_request_body(
        {"video_url": BV, "page": 3, "bilibili_cookie": {"bili_jct": "x"}}
    )
    assert url == BV
    assert cookie is None
    assert page == 3


def test_build_mpd_uses_session_duration() -> None:
    manager = _manager()
    payload = manager.resolve(f"https://www.bilibili.com/video/{BV}")
    session = manager.session(payload["session_id"])
    manifest = build_mpd(session)
    assert 'mediaPresentationDuration="PT60.000S"' in manifest
