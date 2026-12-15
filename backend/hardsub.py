"""硬字幕直读：抽帧 → 裁底部字幕带 → 离线 OCR → 合并连续相同文本。

产物是 ``TranscriptSegment``，和平台字幕、ASR 完全同构，所以下游（切块、质检、
交给 LLM、导出 srt）不需要任何改动。

设计取舍：

- **固定 0.5 秒采样**：硬字幕一句可能只挂半秒，2 秒一采样会整句漏掉；现在短视频
  和长视频都按 0.5 秒取帧，优先保证不漏字，耗时随视频时长线性增长；
- **只裁底部字幕带**：检测框少一大半，单帧耗时从整屏的约 1 秒降到约 0.4 秒，
  也顺手排除了画面中部的水印/角标；
- **先确认再复用**：稳定后才跳过相似画面，定期重识别；复用帧延长时间轴但不投票；
- **按句投票**：相似写法按真实识别置信度累积，数字、否定和空白断句单独保护；
- **读不够就不装成功**：覆盖率和字数不达标时回退语音转写，而不是拿半句话的
  字幕稿硬生成笔记。
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Callable, Iterator

import numpy as np

from .ocr import RapidOcrEngine, engine as default_engine
from .transcript import TranscriptSegment

DEFAULT_INTERVAL_SECONDS = 2.0  # 底层/测试的兜底值；OCR 流水线固定传 0.5
# 硬字幕可能只挂半秒：流水线统一 0.5 秒一帧，长视频也一样（先保证不漏字）。
FINE_INTERVAL_SECONDS = 0.5
# 字幕带：底部 45%。旧值 0.65 会把字幕字形顶部裁掉（低分辨率预览尤其明显），
# OCR 因此把「完善」读成「元善」、把「我」读成「找」；放宽到 0.55 后同一帧能稳定读对。
SUBTITLE_BAND = (0.55, 1.0)
MIN_BAND_HEIGHT = 40
MIN_SCORE = 0.5
SIMILARITY_THRESHOLD = 0.82
REUSE_MIN_SCORE = 0.80  # 一帧里最不确定的文字块也要过线
RECHECK_SECONDS = 2.0  # 即使画面不动也要定期复核，不能一直沿用上次的误读
# 判定「确实读到了硬字幕」的门槛：字数下限 + 有文本的采样占比下限
MIN_CHARACTERS = 20
MIN_TEXT_COVERAGE = 0.2

_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
_NOISE_RE = re.compile(r"[\s\u3000·．.，,、。:：;；!！?？\"“”'‘’()（）\[\]【】<>《》\-—_~|/\\]+")
_NUMBER_RE = re.compile(r"[+−-]?\d+(?:\.\d+)?%?|[零〇一二三四五六七八九十百千万亿两]+")
_NEGATION_RE = re.compile(r"禁止|不得|不能|没有|[不没无未非否别勿禁]|\b(?:no|not|never|cannot)\b|n't\b", re.I)


@dataclass(frozen=True)
class FrameSample:
    time: float
    text: str
    score: float = 1.0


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
    """OCR 采样间隔固定 0.5 秒：短视频、长视频一视同仁，优先不漏短字幕。"""
    return FINE_INTERVAL_SECONDS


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


def crop_frame_region(
    frame: np.ndarray, region: dict[str, float] | None
) -> np.ndarray:
    """按归一化 (x, y, w, h) 裁出画面区域；非法/缺失时退回默认字幕带。

    前端框选出来的坐标是相对整帧的比例，这里只做夹取和最小 2px 保护，
    不让越界坐标切出空图（空图会让 OCR 直接返回空结果）。
    """
    height, width = frame.shape[:2]
    if not isinstance(region, dict) or height <= 0 or width <= 0:
        return crop_subtitle_band(frame)
    try:
        x = float(region.get("x", 0.0))
        y = float(region.get("y", 0.0))
        w = float(region.get("w", 0.0))
        h = float(region.get("h", 0.0))
    except (TypeError, ValueError):
        return crop_subtitle_band(frame)
    if w <= 0 or h <= 0:
        return crop_subtitle_band(frame)

    x = min(max(x, 0.0), 0.999)
    y = min(max(y, 0.0), 0.999)
    w = min(w, 1.0 - x)
    h = min(h, 1.0 - y)
    x0 = min(int(round(x * width)), width - 1)
    y0 = min(int(round(y * height)), height - 1)
    x1 = min(width, max(x0 + 2, int(round((x + w) * width))))
    y1 = min(height, max(y0 + 2, int(round((y + h) * height))))
    return frame[y0:y1, x0:x1]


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
    # 必须在去标点之前检查：-20、20、2.0 不能因为归一化都变成 20 就合并。
    left, right = (unicodedata.normalize("NFKC", s).lower() for s in (left, right))
    if _NUMBER_RE.findall(left) != _NUMBER_RE.findall(right):
        return False
    a, b = normalize_text(left), normalize_text(right)
    if not a or not b:
        return False
    # 允许逐字补全（如“今天天气”→“今天天气不错”），不能把插入的“不”当噪声。
    if a.startswith(b) or b.startswith(a):
        return True
    if _NEGATION_RE.findall(left) != _NEGATION_RE.findall(right):
        return False
    return SequenceMatcher(None, a, b).ratio() >= SIMILARITY_THRESHOLD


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


@dataclass
class _Vote:
    text: str
    best_score: float
    weight: float = 0.0

    @property
    def rank(self) -> tuple[float, int]:
        return self.weight, len(self.text)


class _SegmentMerger:
    """把逐帧 OCR 文本流式合并成句：一句结束就立刻交出去。

    ``merge_samples`` 和边扫边出的实时字幕共用这一份合并规则，避免两处各写一遍
    之后时间轴/相似度判断慢慢跑偏。只保留当前句的候选写法，换句、空白或结束就输出。
    """

    def __init__(
        self,
        interval: float,
        emit: Callable[[TranscriptSegment], None],
    ) -> None:
        self._interval = interval
        self._emit = emit
        self._votes: dict[str, _Vote] = {}
        self._winner: _Vote | None = None
        self._start = 0.0
        self._current_end = 0.0

    def push(self, sample: FrameSample, *, reused: bool = False) -> None:
        if not sample.text.strip():
            self._flush()
            return
        if reused:
            # 只续时，不把缓存当作新的独立证据。
            self._current_end = sample.time + self._interval
            return
        if self._winner and (
            sample.time > self._current_end + self._interval * 0.5
            or not _similar(self._winner.text, sample.text)
        ):
            self._flush()
        self._current_end = sample.time + self._interval
        if not self._winner:
            self._start = sample.time
        key = normalize_text(sample.text)
        vote = self._votes.get(key)
        if vote is None:
            vote = self._votes[key] = _Vote(sample.text, sample.score)
        elif (sample.score, len(sample.text)) > (vote.best_score, len(vote.text)):
            vote.text, vote.best_score = sample.text, sample.score
        vote.weight += sample.score
        if not self._winner or vote.rank > self._winner.rank:
            self._winner = vote

    def close(self) -> None:
        self._flush()

    def _flush(self) -> None:
        winner = self._winner
        if winner is None:
            return
        self._winner = None
        self._votes.clear()
        self._emit(
            TranscriptSegment(
                start=round(max(0.0, self._start), 2),
                end=round(self._current_end, 2),
                text=winner.text,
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
    # 长时间只出现一条固定文字，常见于片名或水印；短片不作这种推断。
    if duration >= 60 and coverage >= 0.8 and len({normalize_text(s.text) for s in segments}) == 1:
        metrics["static_text"] = True
        return False, metrics
    return True, metrics


def _same_subtitle_image(reference: np.ndarray, current: np.ndarray) -> bool:
    """比较裁剪后的局部笔画变化，不用全图均值（一个小数点就能改变含义）。"""
    if reference.shape != current.shape:
        return False
    try:
        import cv2  # RapidOCR 的依赖；缺少时只允许完全一致的像素复用
    except ImportError:
        return np.array_equal(reference, current)

    peak = cv2.norm(reference, current, cv2.NORM_INF)
    if peak <= 6:  # 轻微压缩噪声
        return True
    if peak >= 48:  # 任一通道出现明显局部变化，宁可多识别一次
        return False
    # 对两帧的有符号差取高频残差。缓慢的亮度漂移可忽略，细笔画的增减不能忽略。
    delta = cv2.subtract(current, reference, dtype=cv2.CV_16S)
    return cv2.norm(delta, cv2.blur(delta, (5, 5)), cv2.NORM_INF) <= 10


class _FrameReuse:
    """只保存最近一次实际识别的裁剪图，避免逐帧微小变化累积后仍命中。"""

    def __init__(self) -> None:
        self.image: np.ndarray | None = None
        self.sample: FrameSample | None = None
        self.stable = False

    def lookup(self, timestamp: float, band: np.ndarray) -> FrameSample | None:
        last = self.sample
        if not self.stable or last is None or self.image is None:
            return None
        if timestamp - last.time >= RECHECK_SECONDS or not _same_subtitle_image(self.image, band):
            return None
        return FrameSample(timestamp, last.text, last.score)

    def record(self, sample: FrameSample, band: np.ndarray, reliable: bool) -> None:
        # 连续两次真实识别一致才稳定。空白也必须确认两次，低置信度则永不复用。
        self.stable = reliable and self.sample is not None and sample.text == self.sample.text
        self.sample = sample if reliable else None
        self.image = band.copy() if self.stable else None


def recognize_video(
    video_path: Path,
    *,
    interval: float = DEFAULT_INTERVAL_SECONDS,
    ocr_engine: RapidOcrEngine | None = None,
    should_abort: Callable[[], bool] | None = None,
    progress: Callable[[float, float], None] | None = None,
    segment_callback: Callable[[TranscriptSegment], None] | None = None,
    region: dict[str, float] | None = None,
    use_cuda: bool = False,
    deduplicate: bool = True,
) -> HardSubResult:
    """整段视频跑一遍硬字幕识别。取消/异常由调用方兜住。

    segment_callback：每合并出一句完整的字幕就回调一次。OCR 是逐帧扫的，等整段
    扫完再一次性返回时，界面上几分钟都没有字；回调让任务层能边扫边展示。

    region：前端手动框选的字幕区域（整帧比例 x/y/w/h）；None 时走默认底部字幕带。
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
    cache = _FrameReuse() if deduplicate and interval < RECHECK_SECONDS else None
    reused_frames = 0
    for timestamp, frame in iter_sampled_frames(
        video_path, interval=interval, should_abort=should_abort
    ):
        sampled += 1
        if cache and timestamp - last_time > interval * 1.5:
            cache = _FrameReuse()  # 丢帧/时间戳跳变不能跨过去续写
        last_time = timestamp
        band = crop_frame_region(frame, region) if region else crop_subtitle_band(frame)
        sample = cache.lookup(timestamp, band) if cache else None
        reused = sample is not None
        if sample is None:
            blocks = engine.recognize(band, min_score=MIN_SCORE, use_cuda=use_cuda)
            text = join_blocks([block.text for block in blocks])
            score = sum(block.score for block in blocks) / len(blocks) if blocks else 0.0
            sample = FrameSample(timestamp, text, score)
            if cache:
                cache.record(sample, band, all(block.score >= REUSE_MIN_SCORE for block in blocks))
        else:
            reused_frames += 1
        if sample.text:
            text_frames += 1
        merger.push(sample, reused=reused)
        if progress is not None:
            progress(timestamp, 0.0)
    merger.close()

    duration = last_time + interval if sampled else 0.0
    accepted, metrics = evaluate(segments, duration, sampled, text_frames)
    metrics.update(ocr_frames=sampled - reused_frames, reused_frames=reused_frames)
    reason = ""
    if metrics.get("static_text"):
        reason = "长时间只识别到同一段固定文字，疑似水印或片名"
    elif not accepted:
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
