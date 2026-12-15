"""硬字幕直读：裁带/合并/门槛，以及它在流水线里的接入点。

OCR 引擎本身用假实现替换：真实模型在 CI 上跑会引入 1–2 秒的模型加载和与字体
渲染相关的抖动，而这里要验证的是「抽帧 → 裁带 → 合并 → 是否采纳」这套逻辑。
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from unittest.mock import AsyncMock

import numpy as np
import pytest

from backend import hardsub, main
from backend.hardsub import FrameSample, crop_subtitle_band, evaluate, merge_samples
from backend.ocr import OcrBlock
from backend.transcript import TranscriptSegment


def test_crop_subtitle_band_keeps_subtitle_glyph_tops() -> None:
    frame = np.zeros((1000, 1920, 3), dtype=np.uint8)
    band = crop_subtitle_band(frame)
    assert band.shape[0] == 450  # 1000 * (1 - 0.55)，留出字幕字形顶部
    assert band.shape[1] == 1920


def test_crop_subtitle_band_enforces_minimum_height() -> None:
    frame = np.zeros((50, 320, 3), dtype=np.uint8)
    assert crop_subtitle_band(frame).shape[0] >= hardsub.MIN_BAND_HEIGHT


def test_join_blocks_spaces_latin_but_not_cjk() -> None:
    assert hardsub.join_blocks(["Hello", "world"]) == "Hello world"
    assert hardsub.join_blocks(["这是", "字幕"]) == "这是字幕"
    assert hardsub.join_blocks([]) == ""


def test_merge_samples_coalesces_adjacent_duplicates() -> None:
    samples = [
        FrameSample(0.0, "第一句话"),
        FrameSample(2.0, "第一句话。"),
        FrameSample(4.0, "第二句话"),
    ]
    merged = merge_samples(samples, interval=2.0)

    assert [segment.text for segment in merged] == ["第一句话。", "第二句话"]
    assert merged[0].start == 0.0
    assert merged[0].end == 4.0
    assert merged[1].end == 6.0


def test_merge_samples_keeps_longer_variant_of_same_line() -> None:
    samples = [FrameSample(0.0, "今天天气"), FrameSample(2.0, "今天天气不错")]
    assert merge_samples(samples)[0].text == "今天天气不错"


def test_merge_samples_splits_short_repeated_words() -> None:
    # 「好」和「好的」算同一句；「好」和「谢谢」不能合并
    merged = merge_samples([FrameSample(0.0, "好"), FrameSample(2.0, "谢谢")])
    assert [segment.text for segment in merged] == ["好", "谢谢"]


def test_sample_interval_is_fixed_for_all_durations() -> None:
    """硬字幕一句可能只挂半秒：短视频、长视频都固定 0.5 秒一帧，先保证不漏字。"""
    assert hardsub.sample_interval_for(188) == 0.5
    assert hardsub.sample_interval_for(600) == 0.5
    assert hardsub.sample_interval_for(1200) == 0.5
    assert hardsub.sample_interval_for(2400) == 0.5
    assert hardsub.sample_interval_for(10800) == 0.5
    assert hardsub.sample_interval_for(0) == 0.5


def test_crop_frame_region_uses_normalized_box() -> None:
    frame = np.zeros((100, 200, 3), dtype=np.uint8)
    frame[50:100, 20:120] = 255
    band = hardsub.crop_frame_region(
        frame, {"x": 0.1, "y": 0.5, "w": 0.5, "h": 0.5}
    )
    assert band.shape == (50, 100, 3)
    assert float(band.mean()) == pytest.approx(255.0)


def test_crop_frame_region_falls_back_when_region_is_invalid() -> None:
    frame = np.zeros((1000, 1920, 3), dtype=np.uint8)
    band = hardsub.crop_frame_region(frame, {"x": 0, "y": 0, "w": 0, "h": 0})
    assert band.shape[0] == 450  # 退回默认字幕带（底部 45%）


def test_recognize_video_uses_custom_region(monkeypatch: pytest.MonkeyPatch) -> None:
    shapes: list[tuple[int, ...]] = []
    frame = np.zeros((100, 200, 3), dtype=np.uint8)
    monkeypatch.setattr(
        hardsub, "iter_sampled_frames", lambda *a, **k: iter([(0.0, frame)])
    )

    class FakeEngine:
        def recognize(self, image, min_score=0.5, use_cuda=False):
            shapes.append(image.shape)
            return [OcrBlock("画面里的字幕内容", 0.99, 0.0, 10.0)]

    hardsub.recognize_video(
        Path("dummy.mp4"),
        ocr_engine=FakeEngine(),
        region={"x": 0.1, "y": 0.5, "w": 0.5, "h": 0.5},
    )

    assert shapes == [(50, 100, 3)]


def test_evaluate_rejects_sparse_results() -> None:
    accepted, metrics = evaluate(
        [TranscriptSegment(0, 2, "只有一句")], duration=600, sampled_frames=100, text_frames=3
    )
    assert accepted is False
    assert metrics["text_coverage"] == pytest.approx(0.03)


def test_evaluate_accepts_dense_subtitles() -> None:
    segments = [TranscriptSegment(i, i + 2, "这是一句足够长的硬字幕内容") for i in range(0, 40, 2)]
    accepted, metrics = evaluate(segments, duration=40, sampled_frames=20, text_frames=20)
    assert accepted is True
    assert metrics["characters"] > hardsub.MIN_CHARACTERS


def test_recognize_video_merges_frames_and_reports(monkeypatch: pytest.MonkeyPatch) -> None:
    frames = [
        (0.0, np.zeros((100, 320, 3), dtype=np.uint8)),
        (2.0, np.zeros((100, 320, 3), dtype=np.uint8)),
        (4.0, np.zeros((100, 320, 3), dtype=np.uint8)),
    ]
    texts = iter([
        "这是第一句足够长的硬字幕内容",
        "这是第一句足够长的硬字幕内容",
        "接下来播放的是完全不同的一段内容",
    ])

    monkeypatch.setattr(
        hardsub, "iter_sampled_frames", lambda *a, **k: iter(frames)
    )

    class FakeEngine:
        def recognize(self, image, min_score=0.5, use_cuda=False):
            return [OcrBlock(next(texts), 0.99, 0.0, 10.0)]

    seen: list[float] = []
    result = hardsub.recognize_video(
        Path("dummy.mp4"),
        ocr_engine=FakeEngine(),
        progress=lambda position, _total: seen.append(position),
    )

    assert result.sampled_frames == 3
    assert result.text_frames == 3
    assert [segment.text for segment in result.segments] == [
        "这是第一句足够长的硬字幕内容",
        "接下来播放的是完全不同的一段内容",
    ]
    assert result.accepted is True
    assert seen == [0.0, 2.0, 4.0]


def test_recognize_video_streams_merged_segments_while_scanning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """字幕要边扫边出：一句在下一帧换文时立刻回调，不能等整段视频扫完。"""
    frames = [
        (float(timestamp), np.zeros((100, 320, 3), dtype=np.uint8))
        for timestamp in (0, 2, 4, 6, 8)
    ]
    first = "这是第一句足够长的硬字幕内容"
    second = "接下来播放的是完全不同的一段内容"
    texts = iter([first, first, first, second, second])
    order: list[tuple[str, str]] = []

    monkeypatch.setattr(hardsub, "iter_sampled_frames", lambda *a, **k: iter(frames))

    class FakeEngine:
        def recognize(self, image, min_score=0.5, use_cuda=False):
            text = next(texts)
            order.append(("frame", text))
            return [OcrBlock(text, 0.99, 0.0, 10.0)]

    def on_segment(segment: TranscriptSegment) -> None:
        order.append(("segment", segment.text))

    result = hardsub.recognize_video(
        Path("dummy.mp4"), ocr_engine=FakeEngine(), segment_callback=on_segment
    )

    # 第 6 秒换成第二句时，第一句在扫到第 8 秒之前就已经交出去了
    assert order == [
        ("frame", first),
        ("frame", first),
        ("frame", first),
        ("frame", second),
        ("segment", first),
        ("frame", second),
        ("segment", second),
    ]
    assert [(s.start, s.end, s.text) for s in result.segments] == [
        (0.0, 6.0, first),
        (6.0, 10.0, second),
    ]


@pytest.mark.asyncio
async def test_pipeline_uses_hardsub_instead_of_asr(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task_id = "hardsub-task"
    media = tmp_path / task_id / "input.mp4"
    media.parent.mkdir()
    media.write_bytes(b"fake video bytes")

    class FakeProcessor:
        @staticmethod
        def detect_source(*args, **kwargs):
            return main.VideoSource.LOCAL

        @staticmethod
        async def get_video_info(url_or_path, cookie=None, allow_local=False, notes=None):
            return {"title": "硬字幕测试", "source": "local", "duration": 120}

        @staticmethod
        async def fetch_subtitles(*args, **kwargs):
            return None

        @staticmethod
        async def cleanup(value):
            return None

    def fake_recognize(video_path, should_abort=None, progress=None, segment_callback=None, interval=None, region=None, use_cuda=False):
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 2, "画面里的硬字幕内容")],
            sampled_frames=60,
            text_frames=60,
            duration=120,
            accepted=True,
            metrics={"characters": 9},
        )

    async def forbidden_asr(*args, **kwargs):
        raise AssertionError("硬字幕读够了就不该再跑语音转写")

    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "video_processor", FakeProcessor())
    monkeypatch.setattr(main, "run_transcription", forbidden_asr)
    monkeypatch.setattr(main.hardsub, "recognize_video", fake_recognize)

    task = main.new_task(status="uploaded", task_id=task_id)
    task.update(uploaded_file_path=str(media), uploaded_filename="硬字幕测试.mp4")
    main.tasks[task_id] = task

    await main.process_video_task(
        task_id,
        main.SummarizeRequest(
            video_url=str(media),
            output="transcript",
            ocr_hardsub=True,
            llm_config=main.LLMConfig(),
        ),
    )

    finished = main.tasks[task_id]
    assert finished["status"] == "completed", (
        ascii(finished.get("error")), ascii(finished.get("logs")[-3:])
    )
    assert finished["result"]["transcript_source"] == "hardsub_ocr"
    assert any("硬字幕识别" in log for log in finished["logs"])
    # OCR 也是逐句推进实时字幕栏的：这一轮必须开过「硬字幕」的 reporter
    assert finished["_live_run"] >= 1
    assert finished["_live_page_label"] == "硬字幕"


@pytest.mark.asyncio
async def test_hardsub_uses_fine_sampling_for_ocr(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """OCR 统一 0.5 秒采样：2 秒一帧会整句漏掉只挂半秒的字幕。"""
    task_id = "fine-sample"
    media = tmp_path / "input.mp4"
    media.write_bytes(b"video")
    task = main.new_task(status="running", task_id=task_id)
    main.tasks[task_id] = task
    seen: dict[str, float] = {}

    def fake_recognize(
        video_path,
        should_abort=None,
        progress=None,
        segment_callback=None,
        interval=None,
        region=None,
        use_cuda=False,
    ):
        seen["interval"] = interval
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 2, "画面里的硬字幕内容")],
            sampled_frames=10,
            text_frames=10,
            duration=20,
            accepted=True,
            metrics={"characters": 9},
            device="cpu",
        )

    monkeypatch.setattr(main.hardsub, "recognize_video", fake_recognize)

    await main.run_hardsub_ocr(
        task, task_id, True, str(media), "", None, lambda: False, [], duration=188
    )

    assert seen["interval"] == 0.5
    assert any("每 0.5 秒一帧" in log for log in task["logs"])


@pytest.mark.asyncio
async def test_hardsub_probes_local_duration_when_metadata_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """本地文件 get_video_info 的 duration=0；OCR 自己探容器时长，日志里的预计帧数才准。"""
    task_id = "probe-duration"
    media = tmp_path / "input.mp4"
    media.write_bytes(b"video")
    task = main.new_task(status="running", task_id=task_id)
    main.tasks[task_id] = task
    seen: dict[str, float] = {}

    monkeypatch.setattr(main.hardsub, "probe_duration", lambda path: 188.0)

    def fake_recognize(
        video_path,
        should_abort=None,
        progress=None,
        segment_callback=None,
        interval=None,
        region=None,
        use_cuda=False,
    ):
        seen["interval"] = interval
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 2, "画面里的硬字幕内容")],
            sampled_frames=10,
            text_frames=10,
            duration=20,
            accepted=True,
            metrics={"characters": 9},
            device="cpu",
        )

    monkeypatch.setattr(main.hardsub, "recognize_video", fake_recognize)

    await main.run_hardsub_ocr(
        task, task_id, True, str(media), "", None, lambda: False, [], duration=0
    )

    assert seen["interval"] == 0.5
    assert any("预计约 376 帧" in log for log in task["logs"])


@pytest.mark.asyncio
async def test_hardsub_passes_manual_region_to_recognizer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """前端框选的区域要原样传到 OCR，并在任务日志里写清楚这次读的是哪块。"""
    task_id = "manual-region"
    media = tmp_path / "input.mp4"
    media.write_bytes(b"video")
    task = main.new_task(status="running", task_id=task_id)
    main.tasks[task_id] = task
    seen: dict = {}

    def fake_recognize(
        video_path,
        should_abort=None,
        progress=None,
        segment_callback=None,
        interval=None,
        region=None,
        use_cuda=False,
    ):
        seen["region"] = region
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 2, "画面里的硬字幕内容")],
            sampled_frames=10,
            text_frames=10,
            duration=20,
            accepted=True,
            metrics={"characters": 9},
            device="cpu",
        )

    monkeypatch.setattr(main.hardsub, "recognize_video", fake_recognize)

    await main.run_hardsub_ocr(
        task,
        task_id,
        True,
        str(media),
        "",
        None,
        lambda: False,
        [],
        duration=188,
        region=main.HardsubRegion(x=0.1, y=0.6, w=0.8, h=0.3),
    )

    assert seen["region"] == {"x": 0.1, "y": 0.6, "w": 0.8, "h": 0.3}
    assert any("手动框选" in log for log in task["logs"])


@pytest.mark.asyncio
async def test_hardsub_progress_log_is_throttled_for_fine_sampling(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """0.5 秒采样时不能每帧写一条「已扫到」：日志和落盘都按约 2 秒一次。"""
    task_id = "throttled-progress"
    media = tmp_path / "input.mp4"
    media.write_bytes(b"video")
    task = main.new_task(status="running", task_id=task_id)
    main.tasks[task_id] = task

    def fake_recognize(
        video_path,
        should_abort=None,
        progress=None,
        segment_callback=None,
        interval=None,
        region=None,
        use_cuda=False,
    ):
        for step in range(20):  # 0.5 秒一帧，共 10 秒
            progress(step * 0.5, 0.0)
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 2, "画面里的硬字幕内容")],
            sampled_frames=20,
            text_frames=20,
            duration=10,
            accepted=True,
            metrics={"characters": 9},
            device="cpu",
        )

    monkeypatch.setattr(main.hardsub, "recognize_video", fake_recognize)

    await main.run_hardsub_ocr(
        task, task_id, True, str(media), "", None, lambda: False, [], duration=188
    )
    for _ in range(3):
        await asyncio.sleep(0)

    scanned = [log for log in task["logs"] if "已扫到" in log]
    assert 1 <= len(scanned) <= 7, scanned


@pytest.mark.asyncio
async def test_pipeline_falls_back_to_asr_when_hardsub_is_sparse(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task_id = "hardsub-sparse"
    media = tmp_path / task_id / "input.mp4"
    media.parent.mkdir()
    media.write_bytes(b"fake video bytes")

    class FakeProcessor:
        @staticmethod
        def detect_source(*args, **kwargs):
            return main.VideoSource.LOCAL

        @staticmethod
        async def get_video_info(url_or_path, cookie=None, allow_local=False, notes=None):
            return {"title": "稀疏测试", "source": "local", "duration": 120}

        @staticmethod
        async def fetch_subtitles(*args, **kwargs):
            return None

        @staticmethod
        async def cleanup(value):
            return None

    def sparse_recognize(video_path, should_abort=None, progress=None, segment_callback=None, interval=None, region=None, use_cuda=False):
        return hardsub.HardSubResult(
            segments=[],
            sampled_frames=60,
            text_frames=0,
            duration=120,
            accepted=False,
            reason="硬字幕识别结果不足（0 字，有文字的画面占 0%）",
            metrics={"characters": 0, "text_coverage": 0.0},
        )

    async def fake_transcribe(
        media_path,
        model,
        use_gpu,
        title,
        cancel_event,
        progress_callback=None,
        download_progress_callback=None,
        segment_callback=None,
    ):
        return {
            "segments": [
                TranscriptSegment(index, index + 6, "语音转写得到的口播内容示例")
                for index in range(0, 120, 6)
            ],
            "language": "zh",
            "model": model,
            "requested_model": model,
            "device": "cpu",
            "duration": 120,
        }

    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "video_processor", FakeProcessor())
    monkeypatch.setattr(main, "run_transcription", fake_transcribe)
    monkeypatch.setattr(main.hardsub, "recognize_video", sparse_recognize)

    task = main.new_task(status="uploaded", task_id=task_id)
    task.update(uploaded_file_path=str(media), uploaded_filename="稀疏测试.mp4")
    main.tasks[task_id] = task

    await main.process_video_task(
        task_id,
        main.SummarizeRequest(
            video_url=str(media),
            output="transcript",
            ocr_hardsub=True,
            llm_config=main.LLMConfig(),
        ),
    )

    finished = main.tasks[task_id]
    assert finished["status"] == "completed", (
        ascii(finished.get("error")), ascii(finished.get("logs")[-3:])
    )
    assert finished["result"]["transcript_source"] == "faster_whisper"
    assert any("将进行语音转写" in log for log in finished["logs"])


@pytest.mark.asyncio
async def test_hardsub_online_preview_notes_reach_the_task_log(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """在线视频走 OCR 时，预览下载的兜底说明必须能写进任务日志。

    回归：run_hardsub_ocr 是模块级函数，早期直接调用了 process_video_task 里的
    闭包 note_api_fallback，在线视频一进 OCR 就 NameError（本地文件路径不经过
    那段代码，所以单测没兜住）。
    """
    task_id = "hardsub-online"
    (tmp_path / task_id).mkdir()
    seen_notes: list[str] = []

    class FakeProcessor:
        @staticmethod
        def detect_source(*args, **kwargs):
            return main.VideoSource.BILIBILI

        @staticmethod
        async def get_video_info(*args, **kwargs):
            return {"title": "在线硬字幕", "source": "bilibili", "duration": 120}

        @staticmethod
        async def fetch_subtitles(*args, **kwargs):
            return None

        @staticmethod
        async def fetch_bilibili_subtitles(*args, **kwargs):
            return None

        @staticmethod
        async def download_preview_video(
            url, task_id, cookie=None, should_abort=None, notes=None
        ):
            seen_notes.append("预览视频走了接口直连（测试）")
            if notes is not None:
                notes.append("预览视频走了接口直连（测试）")
            path = tmp_path / task_id / "preview.mp4"
            path.write_bytes(b"video")
            return path

        @staticmethod
        async def cleanup(value):
            return None

    def fake_recognize(video_path, should_abort=None, progress=None, segment_callback=None, interval=None, region=None, use_cuda=False):
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 120, "画面里的硬字幕内容" * 10)],
            sampled_frames=60,
            text_frames=60,
            duration=120,
            accepted=True,
            metrics={"characters": 900},
        )

    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "video_processor", FakeProcessor())
    monkeypatch.setattr(main.hardsub, "recognize_video", fake_recognize)

    main.tasks[task_id] = main.new_task(status="running", task_id=task_id)
    await main.process_video_task(
        task_id,
        main.SummarizeRequest(
            video_url="https://www.bilibili.com/video/BV1xx411c7mD",
            output="transcript",
            ocr_hardsub=True,
            llm_config=main.LLMConfig(),
        ),
    )

    finished = main.tasks[task_id]
    assert finished["status"] == "completed", finished.get("error")
    assert seen_notes, "应该走了在线预览下载分支"
    assert any("预览视频走了接口直连" in log for log in finished["logs"])


@pytest.mark.parametrize("local", [False, True], ids=["online", "upload"])
async def test_region_reruns_keep_video_but_recognize_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, local: bool
) -> None:
    """连续两次框选：不用旧字幕、不重新下载，删掉上一份媒体仍能回看。"""
    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "tasks", {})
    monkeypatch.setattr(main, "running_jobs", {})
    download = AsyncMock(side_effect=AssertionError("不应重新下载预览"))
    monkeypatch.setattr(main.video_processor, "download_preview_video", download)
    monkeypatch.setattr(main.video_processor, "get_video_info", AsyncMock(side_effect=AssertionError))
    old_id = "before-region"
    old = tmp_path / old_id
    old.mkdir()
    url = "" if local else "https://www.bilibili.com/video/BV1xx411c7mD?p=2"
    manifest = {"source_url": url, "title": "测试视频", "duration": 10}
    if local:
        manifest["uploaded_filename"] = "测试视频.mp4"
        (old / "notes.md").write_text("来源：本地文件（未提供视频链接）", encoding="utf-8")
    else:
        manifest["bilibili_pages"] = [2]
    (old / "task.json").write_text(json.dumps(manifest), encoding="utf-8")
    (old / "transcript.json").write_text(
        '{"segments":[{"start":0,"end":10,"text":"旧字幕"}]}', encoding="utf-8"
    )
    media = old / ("input.mp4" if local else "preview.mp4")
    media.write_bytes(b"existing video")
    seen = []

    def recognize(path, *, region, **kwargs):
        seen.append((path, region))
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 10, f"第 {len(seen)} 次框选的新字幕")], accepted=True
        )

    monkeypatch.setattr(hardsub, "recognize_video", recognize)
    for n in (1, 2):
        region = main.HardsubRegion(x=0.1, y=0.1 * n, w=0.8, h=0.3)
        request = main.SummarizeRequest(
            video_url=url, resume_task_id=old_id, retranscribe=True, prefer_subtitles=False,
            output="transcript", ocr_hardsub=True, hardsub_region=region, llm_config={},
        )
        response = await main.submit_video_task(request, "web")
        new_id = response["task_id"]
        await main.running_jobs[new_id]
        task = main.tasks[new_id]
        assert task["status"] == "completed", task["error"]
        download.assert_not_awaited()
        assert any("复用已有视频" in entry for entry in task["logs"])
        new_media = tmp_path / new_id / media.name
        assert seen[-1] == (new_media, region.model_dump())
        transcript = main.load_transcript_result(new_media.parent)
        assert transcript["segments"][0].text == f"第 {n} 次框选的新字幕"
        media.unlink()
        assert main.resolve_task_media(new_id).read_bytes() == b"existing video"
        media, old_id = new_media, new_id


@pytest.mark.parametrize("case", ["missing", "partial", "empty", "url", "page", "selection", "restart"])
async def test_region_rerun_downloads_when_preview_cannot_be_reused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    monkeypatch.setattr(main, "tasks", {})
    monkeypatch.setattr(main, "running_jobs", {})
    old = tmp_path / "old"
    old.mkdir()
    url = "https://www.bilibili.com/video/BV1xx411c7mD?p=1"
    (old / "task.json").write_text(
        json.dumps({"source_url": url, "bilibili_pages": [1]}), encoding="utf-8"
    )
    if case == "partial":
        (old / "preview.mp4.part").write_bytes(b"partial")
        (old / "preview.temp.mp4").write_bytes(b"partial")
        (old / "audio.mp4").write_bytes(b"audio")
    elif case != "missing":
        (old / "preview.mp4").write_bytes(b"" if case == "empty" else b"wrong")
    if case == "page":
        url = url.replace("?p=1", "?p=2")
    elif case == "url":
        url = url.replace("BV1xx", "BV2xx")
    fresh = tmp_path / "fresh.mp4"
    download = AsyncMock(return_value=fresh)
    monkeypatch.setattr(main.video_processor, "download_preview_video", download)
    monkeypatch.setattr(main.video_processor, "get_video_info", AsyncMock(return_value={
        "title": "新视频", "source": "bilibili", "duration": 10,
    }))

    seen = []

    def recognize(path, **kwargs):
        seen.append(path)
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 10, "重新下载的画面")], accepted=True
        )

    monkeypatch.setattr(hardsub, "recognize_video", recognize)
    request = main.SummarizeRequest(
        video_url=url, resume_task_id="old", retranscribe=True, prefer_subtitles=False,
        processing_mode="restart" if case == "restart" else "reuse",
        bilibili_pages=[2] if case == "selection" else [1],
        output="transcript", ocr_hardsub=True, llm_config={},
        hardsub_region=main.HardsubRegion(x=0, y=0.6, w=1, h=0.3),
    )
    response = await main.submit_video_task(request, "web")
    task_id = response["task_id"]
    await main.running_jobs[task_id]
    download.assert_awaited_once()
    assert seen == [fresh]
    assert main.tasks[task_id]["status"] == "completed", main.tasks[task_id]["error"]


def test_reuse_ocr_video_copies_m4s_without_hardlinks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old, new = tmp_path / "old", tmp_path / "new"
    old.mkdir()
    new.mkdir()
    (old / "preview.m4s").write_bytes(b"dash video")

    def unsupported(*args):
        raise OSError("no hard links")

    monkeypatch.setattr(Path, "hardlink_to", unsupported)
    result = main.reuse_ocr_video(old, new, local=False)
    assert result == new / "preview.m4s"
    assert result.read_bytes() == b"dash video"
    assert list(new.iterdir()) == [result]


@pytest.mark.asyncio
async def test_hardsub_gpu_request_falls_back_to_cpu_with_a_log(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """勾了 GPU 但本机没有 CUDA 运行库时：OCR 继续用 CPU，并在日志里说清楚。"""
    task_id = "gpu-fallback"
    media = tmp_path / "input.mp4"
    media.write_bytes(b"video")
    task = main.new_task(status="running", task_id=task_id)
    main.tasks[task_id] = task
    monkeypatch.setattr(main.ocr, "cuda_available", lambda: False)

    def fake_recognize(video_path, should_abort=None, progress=None, segment_callback=None, interval=None, region=None, use_cuda=False):
        assert use_cuda is False
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 2, "画面里的硬字幕内容")],
            sampled_frames=10,
            text_frames=10,
            duration=20,
            accepted=True,
            metrics={"characters": 9},
            device="cpu",
        )

    monkeypatch.setattr(main.hardsub, "recognize_video", fake_recognize)

    result = await main.run_hardsub_ocr(
        task,
        task_id,
        True,
        str(media),
        "",
        None,
        lambda: False,
        [],
        use_gpu=True,
    )

    assert result is not None and result["source"] == "hardsub_ocr"
    assert any("CUDA" in log for log in task["logs"])
    assert any("设备 cpu" in log for log in task["logs"])


@pytest.mark.asyncio
async def test_hardsub_gpu_request_is_passed_through_when_available(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    task_id = "gpu-ok"
    media = tmp_path / "input.mp4"
    media.write_bytes(b"video")
    task = main.new_task(status="running", task_id=task_id)
    main.tasks[task_id] = task
    monkeypatch.setattr(main.ocr, "cuda_available", lambda: True)
    seen: dict[str, bool] = {}

    def fake_recognize(video_path, should_abort=None, progress=None, segment_callback=None, interval=None, region=None, use_cuda=False):
        seen["use_cuda"] = use_cuda
        return hardsub.HardSubResult(
            segments=[TranscriptSegment(0, 2, "画面里的硬字幕内容")],
            sampled_frames=10,
            text_frames=10,
            duration=20,
            accepted=True,
            metrics={"characters": 9},
            device="cuda",
        )

    monkeypatch.setattr(main.hardsub, "recognize_video", fake_recognize)

    await main.run_hardsub_ocr(
        task, task_id, True, str(media), "", None, lambda: False, [], use_gpu=True
    )

    assert seen["use_cuda"] is True
    assert any("设备 cuda" in log for log in task["logs"])
