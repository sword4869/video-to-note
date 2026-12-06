"""离线 OCR 引擎：RapidOCR（PP-OCR 的 ONNX 推理实现）。

为什么是它：LunaTranslator 的「本地 OCR」是 DBNet 检测 + CRNN 识别的 C++ 实现，
跑在 onnxruntime 上，模型来自 PaddleOCR。它的 Python 侧只是 Qt 界面与下载器，
直接抄过来既拖进 Qt/config 依赖，也把 GPL-3.0 传染给本项目（本项目是 MIT）。
这里改用上游同源模型的 Apache-2.0 Python 包 ``rapidocr-onnxruntime``：同一套
PP-OCR 模型、同样离线，纯 Python，pip 装完即可用。

引擎实例是进程级单例：模型加载约 1–2 秒、占用几百 MB，按任务重复加载没有意义；
推理串行执行（字幕带场景下加并发只是抢同一批 CPU 核）。
"""
from __future__ import annotations

import importlib.util
import threading
from dataclasses import dataclass
from typing import Any

import numpy as np


class OcrUnavailable(RuntimeError):
    """没装 rapidocr-onnxruntime，或模型/运行库加载失败。"""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class OcrBlock:
    """一块识别结果：文本、置信度、以及左上角坐标（用于按阅读顺序排）。"""

    text: str
    score: float
    x: float
    y: float


def is_available() -> bool:
    """只查包在不在，不触发模型加载（供 /api/health 与界面提示用）。"""
    return importlib.util.find_spec("rapidocr_onnxruntime") is not None


class RapidOcrEngine:
    """懒加载的 RapidOCR 封装，进程内复用同一个会话。"""

    def __init__(self) -> None:
        self._engine: Any = None
        self._error: Exception | None = None
        self._lock = threading.Lock()

    def load(self) -> Any:
        with self._lock:
            if self._engine is not None:
                return self._engine
            if self._error is not None:
                raise OcrUnavailable(
                    f"OCR 模型加载失败：{type(self._error).__name__}: {self._error}"
                )
            try:
                from rapidocr_onnxruntime import RapidOCR
            except ImportError as exc:  # pragma: no cover - 依赖缺失只在部署环境出现
                raise OcrUnavailable(
                    "未安装离线 OCR 依赖 rapidocr-onnxruntime，"
                    "请运行 pip install -r backend/requirements.txt"
                ) from exc
            try:
                self._engine = RapidOCR()
            except Exception as exc:  # noqa: BLE001 - 模型文件损坏/运行库缺失都归为一类
                self._error = exc
                raise OcrUnavailable(
                    f"OCR 模型加载失败：{type(exc).__name__}: {exc}"
                ) from exc
            return self._engine

    def recognize(self, image: np.ndarray, min_score: float = 0.5) -> list[OcrBlock]:
        """识别一张 BGR 图，按「先上后下、先左后右」排好序返回。"""
        if image is None or image.size == 0:
            return []
        engine = self.load()
        with self._lock:
            result, _elapse = engine(image)
        blocks: list[OcrBlock] = []
        for item in result or []:
            try:
                box, text, score = item[0], item[1], item[2]
            except (TypeError, IndexError):
                continue
            text = str(text or "").strip()
            if not text or float(score) < min_score:
                continue
            xs = [float(point[0]) for point in box]
            ys = [float(point[1]) for point in box]
            blocks.append(
                OcrBlock(
                    text=text,
                    score=float(score),
                    x=min(xs),
                    y=sum(ys) / len(ys),
                )
            )
        # 同一行的多块按 x 排；行与行之间按 y 排。字幕带通常只有一行，这里是兜底。
        blocks.sort(key=lambda block: (round(block.y / 16), block.x))
        return blocks


# 进程级引擎：模型只加载一次，后续任务直接复用
engine = RapidOcrEngine()
