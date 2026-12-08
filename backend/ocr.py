"""离线 OCR 引擎：RapidOCR（PP-OCR 的 ONNX 推理实现）。

为什么是它：LunaTranslator 的「本地 OCR」是 DBNet 检测 + CRNN 识别的 C++ 实现，
跑在 onnxruntime 上，模型来自 PaddleOCR。它的 Python 侧只是 Qt 界面与下载器，
直接抄过来既拖进 Qt/config 依赖，也把 GPL-3.0 传染给本项目（本项目是 MIT）。
这里改用上游同源模型的 Apache-2.0 Python 包 ``rapidocr-onnxruntime``：同一套
PP-OCR 模型、同样离线，纯 Python，pip 装完即可用。

GPU：RapidOCR 的三个组件各自接受 ``*_use_cuda``。但 CUDA 不是装个包就有——
需要 ``onnxruntime-gpu`` 且运行库能加载（CUDA 12 + cuDNN 9）。所以这里先探测
``CUDAExecutionProvider``，可用才建 GPU 会话；建不起来就退回 CPU，并把原因
留给调用方写进任务日志，绝不让「想用 GPU」把 OCR 整个判死。
"""
from __future__ import annotations

import glob
import importlib.util
import os
import site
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


def cuda_available() -> bool:
    """本机是否真的能跑 CUDA 推理。

    光装 onnxruntime-gpu 不够：CUDA 12 / cuDNN 9 的运行库加载不起来时，
    provider 列表里根本不会出现 CUDAExecutionProvider。
    """
    # DLL 目录必须在 import onnxruntime 之前挂上：provider 的依赖是在导入时解析的
    _add_cuda_dll_directories()
    try:
        import onnxruntime  # noqa: PLC0415 - 探测失败不影响 CPU 路径
    except Exception:
        return False
    try:
        return "CUDAExecutionProvider" in onnxruntime.get_available_providers()
    except Exception:
        return False


def _add_cuda_dll_directories() -> list[str]:
    """把 pip 装的 CUDA / cuDNN DLL 目录挂进 Windows 的搜索路径。

    ``nvidia-cuda-runtime-cu12`` / ``nvidia-cudnn-cu12`` 这类包把 DLL 放在
    ``site-packages/nvidia/<组件>/bin``，而 onnxruntime 不会自己去那里找。
    """
    if os.name != "nt":
        return []
    roots: list[str] = []
    try:
        roots.extend(site.getsitepackages())
    except Exception:  # pragma: no cover - 解释器环境异常
        pass
    try:
        roots.append(site.getusersitepackages())
    except Exception:  # pragma: no cover
        pass
    added: list[str] = []
    for root in roots:
        for pattern in ("nvidia/*/bin", "nvidia/*/lib/x64"):
            for directory in glob.glob(os.path.join(root, pattern)):
                try:
                    os.add_dll_directory(directory)
                except OSError:
                    continue
                added.append(directory)
    if added:
        # 只调 add_dll_directory 不够：ORT 的 provider DLL 在加载时按默认搜索顺序解析
        # 依赖，不会看 user dirs。PATH 必须一起补，cublasLt64_12.dll 才找得到。
        current = os.environ.get("PATH", "")
        wanted = [directory for directory in added if directory not in current.split(os.pathsep)]
        if wanted:
            os.environ["PATH"] = os.pathsep.join(wanted + [current]) if current else os.pathsep.join(wanted)
    return added


def _engine_uses_cuda(engine: Any) -> bool:
    """读会话真实生效的 provider。

    ORT 在 provider 初始化失败时会**静默回落 CPU**（只打一行 warning），
    构造不抛异常不代表真的用上了显卡，所以要看 ``get_providers()``。
    """
    for attr in ("text_rec", "text_det", "text_cls"):
        sub = getattr(engine, attr, None)
        session = getattr(sub, "session", None)
        inner = getattr(session, "session", None)
        providers = getattr(inner, "get_providers", None)
        if providers is None:
            continue
        try:
            return "CUDAExecutionProvider" in providers()
        except Exception:  # pragma: no cover - 某版本的包装层差异
            continue
    return False


class RapidOcrEngine:
    """懒加载的 RapidOCR 封装；CPU / GPU 各缓存一个会话，进程内复用。"""

    def __init__(self) -> None:
        self._engines: dict[bool, Any] = {}
        self._errors: dict[bool, Exception] = {}
        self._cuda_active = False
        # 递归调用（CUDA 失败退回 CPU）要重入，普通 Lock 会把自己锁死
        self._lock = threading.RLock()

    def load(self, use_cuda: bool = False) -> Any:
        want_cuda = bool(use_cuda) and cuda_available()
        with self._lock:
            if want_cuda in self._engines:
                return self._engines[want_cuda]
            if want_cuda in self._errors:
                # 之前已经证明 CUDA 会话建不起来：直接走 CPU，原因留在 last_cuda_error()
                return self.load(False)
            try:
                from rapidocr_onnxruntime import RapidOCR
            except ImportError as exc:  # pragma: no cover - 依赖缺失只在部署环境出现
                raise OcrUnavailable(
                    "未安装离线 OCR 依赖 rapidocr-onnxruntime，"
                    "请运行 pip install -r backend/requirements.txt"
                ) from exc

            if want_cuda:
                _add_cuda_dll_directories()
            try:
                engine = (
                    RapidOCR(
                        det_use_cuda=True,
                        cls_use_cuda=True,
                        rec_use_cuda=True,
                    )
                    if want_cuda
                    else RapidOCR()
                )
            except Exception as exc:  # noqa: BLE001 - 模型损坏/CUDA 不可用都归为一类
                self._errors[want_cuda] = exc
                if want_cuda:
                    # CUDA 会话建不起来（缺 DLL、显存不足…）时退回 CPU，
                    # 让「勾了 GPU」变成慢一点，而不是整个任务失败
                    return self.load(False)
                raise OcrUnavailable(
                    f"OCR 模型加载失败：{type(exc).__name__}: {exc}"
                ) from exc
            if want_cuda and not _engine_uses_cuda(engine):
                self._errors[True] = RuntimeError(
                    "onnxruntime 报告 CUDAExecutionProvider 未生效（已回落到 CPU）"
                )
                self._engines.pop(want_cuda, None)
                return self.load(False)
            if want_cuda:
                self._cuda_active = True
            self._engines[want_cuda] = engine
            return engine

    def actual_device(self, requested_cuda: bool) -> str:
        """这次实际跑在什么设备上（CUDA 没真正生效时如实回报 cpu）。"""
        return "cuda" if requested_cuda and self._cuda_active else "cpu"

    def last_cuda_error(self) -> Exception | None:
        return self._errors.get(True)

    def recognize(
        self, image: np.ndarray, min_score: float = 0.5, use_cuda: bool = False
    ) -> list[OcrBlock]:
        """识别一张 BGR 图，按「先上后下、先左后右」排好序返回。"""
        if image is None or image.size == 0:
            return []
        engine = self.load(use_cuda)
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
