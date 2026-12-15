"""离线 OCR 引擎：RapidOCR（PP-OCR 的 ONNX 推理实现）。

为什么是它：LunaTranslator 的「本地 OCR」是 DBNet 检测 + CRNN 识别的 C++ 实现，
跑在 onnxruntime 上，模型来自 PaddleOCR。它的 Python 侧只是 Qt 界面与下载器，
直接抄过来既拖进 Qt/config 依赖，也把 GPL-3.0 传染给本项目（本项目是 MIT）。
这里改用上游同源模型的 Apache-2.0 Python 包 ``rapidocr-onnxruntime``：同一套
PP-OCR 模型、同样离线，纯 Python，pip 装完即可用。

GPU：RapidOCR 的三个组件各自接受 ``*_use_cuda``。但 CUDA 不是装个包就有——
需要 ``onnxruntime-gpu`` 且运行库能加载（CUDA 12 + cuDNN 9）。所以这里先探测
``CUDAExecutionProvider``，可用才建 GPU 会话；构造或推理失败就退回 CPU，并把原因
留给调用方写进任务日志，绝不让「想用 GPU」把 OCR 整个判死。
"""
from __future__ import annotations

import glob
import importlib.util
import os
import site
import threading
from concurrent.futures import CancelledError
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


# Windows 的 DLL 搜索路径是进程级、有总量上限的资源：os.add_dll_directory
# 每次调用都会追加且**不去重**，累积超过约 32767 字符后，下一次调用直接抛
# WinError 206（"文件名或扩展名太长"）——哪怕传进去的路径只有几十个字符。
# 2026-12-12 实测：7 个 nvidia 目录（每个约 68 字符）重复注入到第 69 轮触顶，
# 之后 import av 就死在 PyAV 的 delvewheel 补丁上，报错指向 av.libs 这个
# 56 字符的短路径，看起来像 Windows 长路径问题，实际是这里的额度被吃光了。
# 所以注入必须严格每进程一次；探测结果也必须缓存——/api/health 过去每次
# 轮询都要重跑一遍探测，既是慢，也正是把额度啃干净的触发源。
_DLL_DIRS_LOCK = threading.Lock()
_DLL_DIRS_CACHE: list[str] | None = None

_CUDA_PROBE_LOCK = threading.Lock()
_CUDA_PROBE: bool | None = None


def cuda_available() -> bool:
    """本机是否真的能跑 CUDA 推理；结果按进程缓存，只真正探测一次。

    光装 onnxruntime-gpu 不够：CUDA 12 / cuDNN 9 的运行库加载不起来时，
    provider 列表里根本不会出现 CUDAExecutionProvider。

    探测要 import onnxruntime（约 1 秒），而这项能力在一个进程的生命周期内
    不会变，重复探测只会白付这笔时间并反复注入 DLL 目录（见 _DLL_DIRS_CACHE
    上方的说明）。多线程同时来问时由锁串行化，只会有人做一次真实探测。
    """
    global _CUDA_PROBE
    with _CUDA_PROBE_LOCK:
        if _CUDA_PROBE is None:
            _CUDA_PROBE = _probe_cuda()
        return _CUDA_PROBE


def reset_cuda_probe_cache() -> None:
    """丢掉缓存的探测结果，下次调用 cuda_available() 重新探测。

    只有测试用（换掉假的 onnxruntime 模块后需要重测）；运行时没有调用点——
    补装了显卡运行库需要重启进程才生效，缓存不会因此说谎。
    """
    global _CUDA_PROBE
    with _CUDA_PROBE_LOCK:
        _CUDA_PROBE = None


def _probe_cuda() -> bool:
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

    每进程只真正注入一次，重复调用直接返回首次的结果：Windows 的 DLL 搜索
    路径额度是全局共享的，反复注入会把额度啃光（见 _DLL_DIRS_CACHE 的说明）。
    """
    global _DLL_DIRS_CACHE
    with _DLL_DIRS_LOCK:
        if _DLL_DIRS_CACHE is None:
            _DLL_DIRS_CACHE = _inject_cuda_dll_directories()
        return _DLL_DIRS_CACHE


def _inject_cuda_dll_directories() -> list[str]:
    """真正执行注入的那一半，只在 _add_cuda_dll_directories 的锁内调用一次。"""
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
        # recognize 在锁内选会话并推理，调用 load 时需要重入。
        self._lock = threading.RLock()

    def load(self, use_cuda: bool = False) -> Any:
        with self._lock:
            if use_cuda and True not in self._errors and cuda_available():
                self._load_once(True)
                if True in self._engines:
                    return self._engines[True]

            self._load_once(False)
            if False in self._errors:
                exc = self._errors[False]
                raise OcrUnavailable(
                    f"OCR 模型加载失败：{type(exc).__name__}: {exc}"
                ) from exc
            return self._engines[False]

    def _load_once(self, use_cuda: bool) -> None:
        """在锁内尝试指定设备一次，只缓存会话或错误；是否降级由 load 决定。"""
        if use_cuda in self._engines or use_cuda in self._errors:
            return
        try:
            from rapidocr_onnxruntime import RapidOCR
        except ImportError as exc:  # pragma: no cover - 依赖缺失只在部署环境出现
            raise OcrUnavailable(
                "未安装离线 OCR 依赖 rapidocr-onnxruntime，"
                "请运行 pip install -r backend/requirements.txt"
            ) from exc

        try:
            if use_cuda:
                _add_cuda_dll_directories()
                engine = RapidOCR(det_use_cuda=True, cls_use_cuda=True, rec_use_cuda=True)
            else:
                engine = RapidOCR()
            if use_cuda and not _engine_uses_cuda(engine):
                raise RuntimeError(
                    "onnxruntime 报告 CUDAExecutionProvider 未生效（已回落到 CPU）"
                )
        except CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001 - 模型损坏/CUDA 不可用都归为一类
            self._errors[use_cuda] = exc.with_traceback(None)
        else:
            self._engines[use_cuda] = engine

    def actual_device(self, requested_cuda: bool) -> str:
        """这次实际跑在什么设备上（CUDA 没真正生效时如实回报 cpu）。"""
        with self._lock:
            return "cuda" if requested_cuda and True in self._engines else "cpu"

    def last_cuda_error(self) -> Exception | None:
        with self._lock:
            return self._errors.get(True)

    def recognize(
        self, image: np.ndarray, min_score: float = 0.5, use_cuda: bool = False
    ) -> list[OcrBlock]:
        """识别一张 BGR 图，按「先上后下、先左后右」排好序返回。"""
        if image is None or image.size == 0:
            return []
        with self._lock:
            engine = self.load(use_cuda)
            try:
                output = engine(image)
            except CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - 仅实际使用 CUDA 时重试原帧一次
                if not use_cuda or engine is not self._engines.get(True):
                    raise
                # 移除失效会话，缓存异常时不要通过 traceback 持有会话和视频帧。
                del self._engines[True]
                self._errors[True] = exc.with_traceback(None)
                cpu = self.load(False)
                output = cpu(image)
        result, _elapse = output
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
