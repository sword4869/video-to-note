"""硬字幕直读：抽帧 → 裁底部字幕带 → 离线 OCR → 合并连续相同文本。

产物是 ``TranscriptSegment``，和平台字幕、ASR 完全同构，所以下游（切块、质检、
交给 LLM、导出 srt）不需要任何改动。

设计取舍：

- **按视频长短选采样密度**：硬字幕一句可能只挂半秒，固定 2 秒一采样会整句漏掉；
  默认 0.5 秒一采样，长视频再用总帧数预算（约 1200 帧）逐步放宽到最长 2 秒，
  让短视频尽量不漏字、长视频不把 OCR 拖到不可用；
- **只裁底部字幕带**：检测框少一大半，单帧耗时从整屏的约 1 秒降到约 0.4 秒，
  也顺手排除了画面中部的水印/角标；
- **相邻相似即合并**：字幕有淡入淡出和断句变化，靠文本相似度（而非完全相等）
  判断是不是同一句，保留更长的那种写法；
- **读不够就不装成功**：覆盖率和字数不达标时回退语音转写，而不是拿半句话的
  字幕稿硬生成笔记。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Callable, Iterator

import numpy as np

from .ocr import RapidOcrEngine, engine as default_engine
from .transcript import TranscriptSegment

DEFAULT_INTERVAL_SECONDS = 2.0
# 采样密度按视频时长自适应：短视频 0.5 秒一帧（硬字幕可能只挂半秒），
# 总帧数控制在 TARGET_SAMPLE_FRAMES 附近，长视频最粗退到 2 秒（与旧行为一致）。
FINE_INTERVAL_SECONDS = 0.5
MAX_INTERVAL_SECONDS = 2.0
TARGET_SAMPLE_FRAMES = 1200
# 字幕带：底部 35%。竖屏视频字幕同样在下方，比例通用。
SUBTITLE_BAND = (0.65, 1.0)
MIN_BAND_HEIGHT = 40
MIN_SCORE = 0.5
SIMILARITY_THRESHOLD = 0.82
# 判定「确实读到了硬字幕」的门槛：字数下限 + 有文本的采样占比下限
MIN_CHARACTERS = 20
MIN_TEXT_COVERAGE = 0.2

_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
_NOISE_RE = re.compile(r"[\s\u3000·．.，,、。:：;；!！?？\"“”'‘’()（）\[\]【】<>《》\-—_~|/\\]+")


@dataclass(frozen=True)
class FrameSample:
    time: float
    text: str


@dataclass
class HardSubResult:
    """一次硬字幕识别的完整结论（含没读够时的诊断信息）。"""

    segments: list[TranscriptSegment] = field(default_factory=list)
    sampled_frames: int = 0
    text_frames: int = 0
    duration: float = 0.0
    accepted: bool = False
    reason: str = ""
    metrics: dict[str, Any] = field(default_factory=dict)
    # 实际跑在什么设备上：勾了 GPU 但 CUDA 不可用时是 cpu
    device: str = "cpu"


def sample_interval_for(duration: float) -> float:
    """按视频时长选采样间隔：短视频细扫，长视频用总帧数预算兜住耗时。"""
    duration = float(duration or 0.0)
    if duration <= 0:
        return DEFAULT_INTERVAL_SECONDS
    return min(
        MAX_INTERVAL_SECONDS,
        max(FINE_INTERVAL_SECONDS, duration / TARGET_SAMPLE_FRAMES),
    )


def probe_duration(video_path: Path) -> float:
    """读视频时长，供采样密度决策；读不到时返回 0（调用方退回默认间隔）。

    本地文件的 get_video_info 不带时长（duration=0），所以不能只依赖上游元数据，
    这里自己开一次容器拿视频流/容器时长。只影响采样密度，失败不判任务失败。
    """
    try:
        import av

        with av.open(str(video_path)) as container:
            stream = next(
                (item for item in container.streams if item.type == "video"), None
            )
            if stream is not None and stream.duration and stream.time_base:
                return float(stream.duration * stream.time_base)
            if container.duration:
                return float(container.duration / av.time_base)
    except Exception:  # noqa: BLE001 - 探测失败只影响采样密度
        return 0.0
    return 0.0


def _looks_cjk(text: str) -> bool:
    return bool(_CJK_RE.search(text))


def join_blocks(texts: list[str]) -> str:
    """同一行里的多块按阅读顺序拼接：中文直接连，英文补空格。"""
    merged = ""
    for text in texts:
        if not merged:
            merged = text
            continue
        if _looks_cjk(merged[-1:]) or _looks_cjk(text[:1]):
            merged += text
        else:
            merged += " " + text
    return merged.strip()


def crop_subtitle_band(
    frame: np.ndarray, band: tuple[float, float] = SUBTITLE_BAND
) -> np.ndarray:
    """裁出字幕带；视频太矮时保证至少 MIN_BAND_HEIGHT 像素高。"""
    height = int(frame.shape[0])
    if height <= 0:
        return frame
    top = int(height * band[0])
    bottom = max(top + 1, int(height * band[1]))
    if bottom - top < MIN_BAND_HEIGHT:
        top = max(0, bottom - MIN_BAND_HEIGHT)
    return frame[top:bottom, :]


def iter_sampled_frames(
    video_path: Path,
    interval: float = DEFAULT_INTERVAL_SECONDS,
    should_abort: Callable[[], bool] | None = None,
) -> Iterator[tuple[float, np.ndarray]]:
    """按固定间隔取帧。顺序解码而不是逐点 seek：GOP 长的视频 seek 反而更慢。"""
    import av

    with av.open(str(video_path)) as container:
        stream = next(
            (item for item in container.streams if item.type == "video"), None
        )
        if stream is None:
            return
        next_at = 0.0
        for frame in container.decode(stream):
            if should_abort is not None and should_abort():
                return
            timestamp = float(frame.time or 0.0)
            if timestamp + 1e-6 < next_at:
                continue
            next_at = timestamp + interval
            yield timestamp, frame.to_ndarray(format="bgr24")


def normalize_text(text: str) -> str:
    """去掉空白与标点再比相似度：字幕的标点/空格经常在帧间抖动。"""
    return _NOISE_RE.sub("", text).lower()


def _similar(left: str, right: str) -> bool:
    if left == right:
        return True
    if not left or not right:
        return False
    # 字幕逐字浮现/淡入时，前面几帧只有半句：包含关系直接算同一句
    if left in right or right in left:
        return True
    return (
        SequenceMatcher(None, left, right).ratio() >= SIMILARITY_THRESHOLD
    )


def merge_samples(
    samples: list[FrameSample], interval: float = DEFAULT_INTERVAL_SECONDS
) -> list[TranscriptSegment]:
    """连续相似的采样合并成一句，时间区间取首末采样的覆盖范围。"""
    merged: list[TranscriptSegment] = []
    merger = _SegmentMerger(interval, merged.append)
    for sample in samples:
        merger.push(sample)
    merger.close()
    return merged


class _SegmentMerger:
    """把逐帧 OCR 文本流式合并成句：一句结束就立刻交出去。

    ``merge_samples`` 和边扫边出的实时字幕共用这一份合并规则，避免两处各写一遍
    之后时间轴/相似度判断慢慢跑偏。只在文本发生变化时 flush，所以最后的半句要由
    :meth:`close` 收尾。
    """

    def __init__(
        self,
        interval: float,
        emit: Callable[[TranscriptSegment], None],
    ) -> None:
        self._interval = interval
        self._emit = emit
        self._current: FrameSample | None = None
        self._current_end = 0.0

    def push(self, sample: FrameSample) -> None:
        if self._current is None:
            self._current = sample
        elif _similar(
            normalize_text(self._current.text), normalize_text(sample.text)
        ):
            # 淡入淡出会让同一句忽长忽短：保留信息更全的那份
            if len(sample.text) > len(self._current.text):
                self._current = FrameSample(self._current.time, sample.text)
        else:
            self._flush()
            self._current = sample
        self._current_end = sample.time + self._interval

    def close(self) -> None:
        self._flush()

    def _flush(self) -> None:
        current = self._current
        if current is None:
            return
        self._current = None
        self._emit(
            TranscriptSegment(
                start=round(max(0.0, current.time), 2),
                end=round(max(self._current_end, current.time + self._interval), 2),
                text=current.text,
            )
        )


def evaluate(
    segments: list[TranscriptSegment],
    duration: float,
    sampled_frames: int,
    text_frames: int,
) -> tuple[bool, dict[str, Any]]:
    """够不够当转录用：字数与「有文字的采样占比」双门槛。"""
    characters = sum(len(segment.text) for segment in segments)
    coverage = (text_frames / sampled_frames) if sampled_frames else 0.0
    speech_seconds = sum(max(0.0, s.end - s.start) for s in segments)
    metrics = {
        "characters": characters,
        "segments": len(segments),
        "sampled_frames": sampled_frames,
        "text_frames": text_frames,
        "text_coverage": round(coverage, 4),
        "speech_seconds": round(speech_seconds, 2),
        "characters_per_second": round(
            characters / duration, 4
        ) if duration > 0 else 0.0,
    }
    if not segments or characters < MIN_CHARACTERS:
        return False, metrics
    if coverage < MIN_TEXT_COVERAGE:
        return False, metrics
    return True, metrics


def recognize_video(
    video_path: Path,
    *,
    interval: float = DEFAULT_INTERVAL_SECONDS,
    ocr_engine: RapidOcrEngine | None = None,
    should_abort: Callable[[], bool] | None = None,
    progress: Callable[[float, float], None] | None = None,
    segment_callback: Callable[[TranscriptSegment], None] | None = None,
    use_cuda: bool = False,
) -> HardSubResult:
    """整段视频跑一遍硬字幕识别。取消/异常由调用方兜住。

    segment_callback：每合并出一句完整的字幕就回调一次。OCR 是逐帧扫的，等整段
    扫完再一次性返回时，界面上几分钟都没有字；回调让任务层能边扫边展示。
    """
    engine = ocr_engine or default_engine
    segments: list[TranscriptSegment] = []
    sampled = 0
    text_frames = 0
    last_time = 0.0

    def emit(segment: TranscriptSegment) -> None:
        segments.append(segment)
        if segment_callback is not None:
            segment_callback(segment)

    merger = _SegmentMerger(interval, emit)
    for timestamp, frame in iter_sampled_frames(
        video_path, interval=interval, should_abort=should_abort
    ):
        sampled += 1
        last_time = timestamp
        band = crop_subtitle_band(frame)
        blocks = engine.recognize(band, min_score=MIN_SCORE, use_cuda=use_cuda)
        texts = [block.text for block in blocks]
        text = join_blocks(texts)
        if text:
            text_frames += 1
            merger.push(FrameSample(timestamp, text))
        if progress is not None:
            progress(timestamp, 0.0)
    merger.close()

    duration = last_time + interval if sampled else 0.0
    accepted, metrics = evaluate(segments, duration, sampled, text_frames)
    reason = ""
    if not accepted:
        reason = (
            f"硬字幕识别结果不足（{metrics['characters']} 字，"
            f"有文字的画面占 {metrics['text_coverage']:.0%}）"
        )
    device = "cpu"
    if hasattr(engine, "actual_device"):
        device = engine.actual_device(use_cuda)
    return HardSubResult(
        segments=segments,
        sampled_frames=sampled,
        text_frames=text_frames,
        duration=duration,
        accepted=accepted,
        reason=reason,
        metrics=metrics,
        device=device,
    )
