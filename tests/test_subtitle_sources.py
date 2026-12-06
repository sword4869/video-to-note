"""平台字幕来源层的行为约定。

主流程只依赖 :func:`resolve_subtitles` 的返回值，所以这里不启动 FastAPI，
直接对来源层断言：顺序、短路、多分 P 数据透传、无字幕时的显式结论。
"""
from __future__ import annotations

from pathlib import Path

import pytest

from backend.subtitle_sources import (
    UNRESOLVED_LOG,
    resolve_subtitles,
    subtitle_sources_for,
)
from backend.transcript import TranscriptSegment
from backend.video_processor import (
    BiliPage,
    BiliSubtitleOutcome,
    SubtitleResult,
    VideoProcessor,
)


def _result(text: str, source: str = "platform_subtitle") -> SubtitleResult:
    return SubtitleResult([TranscriptSegment(0, 4, text)], "zh-CN", source)


def test_source_order_follows_platform(tmp_path: Path) -> None:
    engine = VideoProcessor(tmp_path)

    def names(url: str) -> list[str]:
        return [source.name for source in subtitle_sources_for(engine, url)]

    # 通用轨永远第一：它不发额外请求，能命中就不该打扰平台接口
    assert names("https://www.bilibili.com/video/BV1xx411c7mD") == [
        "yt_dlp",
        "bilibili_ai_subtitle",
    ]
    assert names("https://www.douyin.com/video/7300000000000000000") == [
        "yt_dlp",
        "douyin",
    ]
    assert names("https://www.youtube.com/watch?v=abc") == ["yt_dlp"]


@pytest.mark.asyncio
async def test_douyin_declares_no_subtitles_explicitly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = VideoProcessor(tmp_path)

    async def no_track(*args, **kwargs):
        return None

    monkeypatch.setattr(engine, "fetch_subtitles", no_track)

    resolution = await resolve_subtitles(
        engine, "https://www.douyin.com/video/7300000000000000000", {}
    )

    assert resolution.result is None
    assert resolution.resolved_by == "douyin"
    assert any("抖音" in log and "语音转写" in log for log in resolution.logs)
    # terminal：既然「该平台没有字幕」已有结论，就不该再补一条泛泛的兜底提示
    assert UNRESOLVED_LOG not in resolution.logs


@pytest.mark.asyncio
async def test_generic_subtitle_short_circuits_platform_channel(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = VideoProcessor(tmp_path)
    calls: list[str] = []

    async def generic(url, info, cookie):
        calls.append("generic")
        return _result("通用字幕")

    async def bili(*args, **kwargs):
        calls.append("bili")
        raise AssertionError("通用轨已命中，不该再调 B 站 AI 字幕接口")

    monkeypatch.setattr(engine, "fetch_subtitles", generic)
    monkeypatch.setattr(engine, "fetch_bilibili_subtitles", bili)

    resolution = await resolve_subtitles(
        engine, "https://www.bilibili.com/video/BV1xx411c7mD", {}
    )

    assert calls == ["generic"]
    assert resolution.resolved_by == "yt_dlp"
    assert resolution.result is not None
    assert resolution.result.segments[0].text == "通用字幕"
    assert resolution.logs == ("已使用平台字幕：zh-CN，共 1 段",)


@pytest.mark.asyncio
async def test_bilibili_multi_page_logs_and_pages_are_passed_through(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = VideoProcessor(tmp_path)
    pages = (
        BiliPage(page=1, part="第一部分", cid=101, duration=60),
        BiliPage(page=2, part="第二部分", cid=102, duration=90),
    )
    page1 = SubtitleResult(
        [TranscriptSegment(0, 5, "P1字幕")], "zh-CN", "bilibili_ai_subtitle"
    )

    async def no_generic(*args, **kwargs):
        return None

    async def bili(url, cookie, only_pages=None):
        return BiliSubtitleOutcome(
            SubtitleResult(
                [TranscriptSegment(0, 5, "P1字幕")], "zh-CN", "bilibili_ai_subtitle"
            ),
            "partial",
            title="分P测试视频",
            total_pages=2,
            pages=pages,
            subtitle_by_page=((1, page1),),
            pages_to_transcribe=(pages[1],),
        )

    monkeypatch.setattr(engine, "fetch_subtitles", no_generic)
    monkeypatch.setattr(engine, "fetch_bilibili_subtitles", bili)

    resolution = await resolve_subtitles(
        engine, "https://www.bilibili.com/video/BV1xx411c7mD", {}, only_pages=[1, 2]
    )

    assert resolution.result is not None
    assert resolution.result.source == "bilibili_ai_subtitle"
    assert resolution.title == "分P测试视频"
    assert resolution.total_pages == 2
    assert resolution.pages == pages
    assert dict(resolution.subtitle_by_page) == {1: page1}
    assert resolution.pages_to_transcribe == (pages[1],)
    assert resolution.logs[0] == (
        "检测到 B 站分 P 视频：共 2 个分 P，本次处理 1、2"
    )
    assert resolution.logs[1] == "已使用 B 站 AI 字幕：zh-CN，共 1 段"
    assert resolution.logs[2].endswith("无 AI 字幕，将通过语音转写补齐")


@pytest.mark.asyncio
async def test_bilibili_credentials_missing_keeps_pages_for_asr(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = VideoProcessor(tmp_path)
    pages = (BiliPage(page=1, part="P1", cid=101, duration=60),)

    async def no_generic(*args, **kwargs):
        return None

    async def bili(url, cookie, only_pages=None):
        return BiliSubtitleOutcome(
            None,
            "credentials_missing",
            total_pages=1,
            pages=pages,
            pages_to_transcribe=pages,
        )

    monkeypatch.setattr(engine, "fetch_subtitles", no_generic)
    monkeypatch.setattr(engine, "fetch_bilibili_subtitles", bili)

    resolution = await resolve_subtitles(
        engine, "https://www.bilibili.com/video/BV1xx411c7mD", {}
    )

    assert resolution.result is None
    # 没有来源交付结果，resolved_by 保持 None；但原因和分 P 数据必须带出来
    assert resolution.resolved_by is None
    assert resolution.reason == "credentials_missing"
    assert any("SESSDATA" in log for log in resolution.logs)
    assert resolution.pages == pages
    assert resolution.pages_to_transcribe == pages
    assert resolution.logs[-1] == UNRESOLVED_LOG


@pytest.mark.asyncio
async def test_platform_without_sources_reports_unresolved(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = VideoProcessor(tmp_path)

    async def no_track(*args, **kwargs):
        return None

    monkeypatch.setattr(engine, "fetch_subtitles", no_track)

    resolution = await resolve_subtitles(
        engine, "https://www.youtube.com/watch?v=abc", {}
    )

    assert resolution.result is None
    assert resolution.logs == (UNRESOLVED_LOG,)
