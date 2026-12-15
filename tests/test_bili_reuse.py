"""复用的是这一组选集的转录，不是同一 BV 下任意一次任务。"""
from __future__ import annotations

import json
import os
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from backend import main
from backend.transcript import TranscriptSegment
from backend.video_processor import BiliPage, BiliSubtitleOutcome, SubtitleResult, VideoProcessor


URL = "https://www.bilibili.com/video/BV1xx411c7mD"


@pytest.fixture(autouse=True)
def workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "tasks", {})
    monkeypatch.setattr(main, "running_jobs", {})
    monkeypatch.setattr(main, "video_processor", VideoProcessor(tmp_path))
    monkeypatch.setattr(main.config_store, "load_bili_credentials", lambda: None)


def history(name: str, url: str = URL, **metadata) -> Path:
    directory = main.WORKSPACE_DIR / name
    directory.mkdir()
    manifest = {"source_url": url, "title": "历史课程", "duration": 10, **metadata}
    (directory / "task.json").write_text(json.dumps(manifest), encoding="utf-8")
    (directory / "transcript.json").write_text(
        '{"segments":[{"start":0,"end":10,"text":"第一集的字幕"}]}', encoding="utf-8"
    )
    return directory


@pytest.mark.parametrize("explicit_resume", [False, True])
@pytest.mark.parametrize("use_checkbox", [False, True])
async def test_p2_never_returns_p1_transcript(monkeypatch, explicit_resume, use_checkbox):
    history("old", URL + "?p=1", bilibili_pages=[1])
    processor = main.video_processor
    monkeypatch.setattr(processor, "get_video_info", AsyncMock(return_value={
        "title": "课程", "source": "bilibili", "duration": 10,
    }))
    monkeypatch.setattr(processor, "fetch_subtitles", AsyncMock(return_value=None))
    page = BiliPage(page=2, part="第二章", cid=102, duration=10)
    subtitle = SubtitleResult([TranscriptSegment(0, 10, "第二集的字幕")], "zh", "bilibili_ai_subtitle")
    fetch = AsyncMock(return_value=BiliSubtitleOutcome(
        subtitle, "ok", total_pages=3, pages=(page,), subtitle_by_page=((2, subtitle),),
    ))
    monkeypatch.setattr(processor, "fetch_bilibili_subtitles", fetch)
    request = main.TranscribeRequest(
        video_url=URL + ("?p=1" if use_checkbox else "?p=2"),
        bilibili_pages=[2] if use_checkbox else None,
        resume_task_id="old" if explicit_resume else None,
    )
    result = await main.start_transcribe(request)
    task_id = result["task_id"]
    await main.running_jobs[task_id]
    assert result["reused_task_id"] is None
    assert main.tasks[task_id]["status"] == "completed", main.tasks[task_id]["error"]
    fetch.assert_awaited_once_with(URL + "?p=2", None, only_pages=request.bilibili_pages)
    transcript = main.load_transcript_result(main.task_directory(task_id))
    assert transcript["segments"][0].text == "第二集的字幕"
    # 这次生成的 P2 可被同范围的 URL 直接命中，且不会被当作全集。
    assert main.find_reusable_task(URL + "?p=2&t=90") == task_id
    assert main.find_reusable_task(URL) is None


def test_find_older_matching_scope_ignores_order_duplicates_and_tracking():
    older = history("matching", URL + "/?p=1&spm_id_from=test", bilibili_pages=[3, 2])
    os.utime(older, (1000000000, 1000000000))
    history("latest", bilibili_pages=[1, 2])
    assert main.find_reusable_task(URL + "?p=1", [2, 2, 3]) == "matching"
    assert main.find_reusable_task(URL, [1, 2]) == "latest"
    assert main.find_reusable_task(URL, [2]) is None
    assert main.find_reusable_task(URL) is None


def test_actual_pages_override_polluted_selection_and_old_url():
    history("stale", URL + "?p=2", bilibili_pages=[2], bili_pages=[{"page": 1}], bili_total_pages=3)
    assert main.find_reusable_task(URL + "?p=2") is None
    assert main.find_reusable_task(URL, [1]) == "stale"
    assert main.find_reusable_task(URL) is None


def test_all_pages_and_single_page_are_not_interchangeable():
    history("all", bili_total_pages=2, bili_pages=[{"page": 1}, {"page": 2}])
    assert main.find_reusable_task(URL) == "all"
    assert main.find_reusable_task(URL + "?p=1", [2, 1]) == "all"
    assert main.find_reusable_task(URL + "?p=1") is None
    assert main.find_reusable_task(URL, [2]) is None


def test_legacy_url_and_invalid_metadata_do_not_turn_into_all_pages():
    history("legacy", URL + "?p=3")
    history("invalid", bili_pages=[{"part": "缺少页码"}])
    assert main.find_reusable_task(URL, [3]) == "legacy"
    assert main.find_reusable_task(URL + "?p=2") is None
    assert main.find_reusable_task(URL) is None


async def test_resume_by_id_preserves_original_selection_and_restart_bypasses_it(monkeypatch):
    history("old", bilibili_pages=[1])
    monkeypatch.setattr(main.video_processor, "get_video_info", AsyncMock(side_effect=AssertionError))
    result = await main.start_summarize(main.SummarizeRequest(
        resume_task_id="old", output="transcript", llm_config={},
    ))
    task_id = result["task_id"]
    await main.running_jobs[task_id]
    assert result["reused_task_id"] == "old"
    status = await main.get_task_status(task_id)
    assert status["status"] == "completed"
    assert status["bilibili_pages"] == [1]
    assert status["source_url"] == URL
    assert main._select_reusable_task(main.SummarizeRequest(
        video_url=URL, bilibili_pages=[1], processing_mode="restart", resume_task_id="old", llm_config={},
    )) is None


def test_non_bilibili_query_is_still_part_of_source_identity():
    url = "https://www.youtube.com/watch?v=video1"
    history("other", url)
    assert main.find_reusable_task(url) == "other"
    assert main.find_reusable_task(url.replace("video1", "video2")) is None
