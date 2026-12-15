"""离线 OCR 引擎的设备选择与回退。

真正的 CUDA 推理没法在 CI 上跑（要显卡 + CUDA 运行库），所以这里用假的
onnxruntime / rapidocr 模块验证设备选择和错误边界：
1. provider 列表里没有 CUDA 时绝不误判为可用；
2. 勾了 GPU 但 CUDA 会话建不起来时退回 CPU，而不是把任务判死；
3. onnxruntime 静默回落 CPU 时，actual_device 如实回报 cpu；
4. 同一设备只建一次会话，初始化失败也不会递归重试；
5. CUDA 推理失败后原帧改用 CPU，CPU 异常与取消直接传给上层。
"""
from __future__ import annotations

import asyncio
import os
import sys
import types
from concurrent.futures import CancelledError

import numpy as np
import pytest

from backend import ocr


@pytest.fixture(autouse=True)
def _isolate_process_caches():
    """两个进程级缓存都要在每个用例前后清掉。

    探测结果和 DLL 目录注入都是"整个进程只做一次"的，跨用例复用会让断言
    读到上一个用例的状态；打包/健康检查路径真的预热过之后更是如此。
    """
    ocr.reset_cuda_probe_cache()
    ocr._DLL_DIRS_CACHE = None
    yield
    ocr.reset_cuda_probe_cache()
    ocr._DLL_DIRS_CACHE = None


def _fake_onnxruntime(providers: list[str]) -> types.ModuleType:
    module = types.ModuleType("onnxruntime")
    module.get_available_providers = lambda: providers
    return module


class _InnerSession:
    def __init__(self, cuda: bool) -> None:
        self._cuda = cuda

    def get_providers(self) -> list[str]:
        return (
            ["CUDAExecutionProvider", "CPUExecutionProvider"]
            if self._cuda
            else ["CPUExecutionProvider"]
        )


class _SubModel:
    def __init__(self, cuda: bool) -> None:
        self.session = types.SimpleNamespace(session=_InnerSession(cuda))


def _fake_rapidocr_class(cuda_works: bool, created: list[bool] | None = None):
    class FakeRapidOCR:
        def __init__(self, det_use_cuda=False, cls_use_cuda=False, rec_use_cuda=False):
            if created is not None:
                created.append(bool(det_use_cuda))
            if det_use_cuda and not cuda_works:
                # 情况一：构造直接抛（缺 DLL 等）
                raise RuntimeError("CUDA provider 初始化失败")
            self.cuda = bool(det_use_cuda) and cuda_works
            self.text_rec = _SubModel(self.cuda)
            self.text_det = _SubModel(self.cuda)

        def __call__(self, image):
            return [], []

    return FakeRapidOCR


def _install_fake_rapidocr(monkeypatch, rapidocr_class) -> None:
    module = types.ModuleType("rapidocr_onnxruntime")
    module.RapidOCR = rapidocr_class
    monkeypatch.setitem(sys.modules, "rapidocr_onnxruntime", module)


def test_cuda_available_reads_onnxruntime_providers(monkeypatch) -> None:
    monkeypatch.setitem(
        sys.modules,
        "onnxruntime",
        _fake_onnxruntime(["CUDAExecutionProvider", "CPUExecutionProvider"]),
    )
    assert ocr.cuda_available() is True

    monkeypatch.setitem(sys.modules, "onnxruntime", _fake_onnxruntime(["CPUExecutionProvider"]))
    # 结果按进程缓存，换了 provider 列表要显式丢掉缓存才会重新探测
    ocr.reset_cuda_probe_cache()
    assert ocr.cuda_available() is False


def test_engine_falls_back_to_cpu_when_cuda_session_fails(monkeypatch) -> None:
    _install_fake_rapidocr(monkeypatch, _fake_rapidocr_class(cuda_works=False))
    monkeypatch.setattr(ocr, "cuda_available", lambda: True)

    engine = ocr.RapidOcrEngine()
    loaded = engine.load(use_cuda=True)

    # 退回的是 CPU 会话（构造时没要 CUDA）
    assert loaded.text_rec.session.session.get_providers() == ["CPUExecutionProvider"]
    assert engine.actual_device(True) == "cpu"
    assert engine.last_cuda_error() is not None


def test_engine_detects_silent_cpu_fallback(monkeypatch) -> None:
    """构造不抛异常、但 provider 列表里没有 CUDA：这种静默回落也要认出来。"""

    class SilentFallback:
        def __init__(self, det_use_cuda=False, cls_use_cuda=False, rec_use_cuda=False):
            # 假装接受参数，实际仍跑 CPU
            self.text_rec = _SubModel(False)
            self.text_det = _SubModel(False)

        def __call__(self, image):
            return [], []

    _install_fake_rapidocr(monkeypatch, SilentFallback)
    monkeypatch.setattr(ocr, "cuda_available", lambda: True)

    engine = ocr.RapidOcrEngine()
    engine.load(use_cuda=True)

    assert engine.actual_device(True) == "cpu"
    assert "未生效" in str(engine.last_cuda_error())


def test_engine_reuses_one_session_per_device(monkeypatch) -> None:
    created: list[bool] = []
    _install_fake_rapidocr(monkeypatch, _fake_rapidocr_class(True, created))
    monkeypatch.setattr(ocr, "cuda_available", lambda: True)

    engine = ocr.RapidOcrEngine()
    engine.load(use_cuda=True)
    engine.load(use_cuda=True)
    engine.load(use_cuda=False)

    assert created == [True, False]  # 每种设备各建一次
    assert engine.actual_device(True) == "cuda"


@pytest.mark.parametrize("use_cuda", [False, True])
def test_cpu_load_failure_is_cached_without_recursion(monkeypatch, use_cuda) -> None:
    created = []

    def broken_model(det_use_cuda=False, **kwargs):
        created.append(det_use_cuda)
        raise RuntimeError("CUDA 初始化失败" if det_use_cuda else "CPU 模型损坏")

    _install_fake_rapidocr(monkeypatch, broken_model)
    monkeypatch.setattr(ocr, "cuda_available", lambda: True)
    engine = ocr.RapidOcrEngine()

    for _ in range(2):
        with pytest.raises(ocr.OcrUnavailable, match="CPU 模型损坏") as error:
            engine.load(use_cuda=use_cuda)
        assert isinstance(error.value.__cause__, RuntimeError)
    assert created == ([True, False] if use_cuda else [False])
    assert engine.actual_device(use_cuda) == "cpu"
    if use_cuda:
        assert str(engine.last_cuda_error()) == "CUDA 初始化失败"
    else:
        assert engine.last_cuda_error() is None


def test_cuda_inference_retries_same_frame_then_stays_on_cpu(monkeypatch) -> None:
    created = []
    calls = []
    failure = RuntimeError("CUDA 显存不足")

    class FailingGpu(_fake_rapidocr_class(True, created)):
        def __call__(self, image):
            calls.append(image)
            if self.cuda:
                raise failure
            box = [[0, 0], [4, 0], [4, 2], [0, 2]]
            return [(box, " 字幕 ", 0.95), (box, "低分", 0.6)], []

    _install_fake_rapidocr(monkeypatch, FailingGpu)
    monkeypatch.setattr(ocr, "cuda_available", lambda: True)
    engine = ocr.RapidOcrEngine()
    engine.load(use_cuda=True)
    assert engine.actual_device(True) == "cuda"
    first = np.zeros((4, 4, 3), dtype=np.uint8)
    second = first.copy()
    for frame in (first, second):
        assert engine.recognize(frame, min_score=0.8, use_cuda=True) == [
            ocr.OcrBlock("字幕", 0.95, 0.0, 1.0)
        ]
        assert engine.actual_device(True) == "cpu"
        assert engine.last_cuda_error() is failure
    assert created == [True, False]
    assert len(calls) == 3
    assert calls[0] is calls[1] is first and calls[2] is second


@pytest.mark.parametrize("use_cuda", [False, True])
def test_cpu_inference_error_propagates_without_retry(monkeypatch, use_cuda) -> None:
    calls = []

    class BrokenInference(_fake_rapidocr_class(True)):
        def __call__(self, image):
            calls.append(self.cuda)
            raise RuntimeError("CUDA 推理失败" if self.cuda else "CPU 推理失败")

    _install_fake_rapidocr(monkeypatch, BrokenInference)
    monkeypatch.setattr(ocr, "cuda_available", lambda: True)
    engine = ocr.RapidOcrEngine()
    image = np.zeros((4, 4, 3), dtype=np.uint8)
    for _ in range(2):
        with pytest.raises(RuntimeError, match="CPU 推理失败"):
            engine.recognize(image, use_cuda=use_cuda)
    assert calls == ([True, False, False] if use_cuda else [False, False])
    assert engine.actual_device(use_cuda) == "cpu"
    if use_cuda:
        assert str(engine.last_cuda_error()) == "CUDA 推理失败"
    else:
        assert engine.last_cuda_error() is None


@pytest.mark.parametrize("cancelled", [asyncio.CancelledError, CancelledError])
def test_cuda_inference_cancellation_does_not_disable_gpu(monkeypatch, cancelled) -> None:
    created = []

    class CancelledInference(_fake_rapidocr_class(True, created)):
        def __call__(self, image):
            raise cancelled

    _install_fake_rapidocr(monkeypatch, CancelledInference)
    monkeypatch.setattr(ocr, "cuda_available", lambda: True)
    engine = ocr.RapidOcrEngine()
    with pytest.raises(cancelled):
        engine.recognize(np.zeros((4, 4, 3), dtype=np.uint8), use_cuda=True)
    assert created == [True]
    assert engine.actual_device(True) == "cuda"
    assert engine.last_cuda_error() is None


def test_cuda_probe_runs_once_per_process(monkeypatch) -> None:
    """能力探测只做一次：/api/health 每次轮询都读它，重探测就是白烧一秒。

    更要命的是探测内部会调 _add_cuda_dll_directories()——重复执行会不断追加
    Windows 的进程级 DLL 搜索路径（见下面两个用例）。
    """
    probes: list[bool] = []

    def fake_probe() -> bool:
        probes.append(True)
        return True

    monkeypatch.setattr(ocr, "_probe_cuda", fake_probe)

    for _ in range(200):
        assert ocr.cuda_available() is True

    assert len(probes) == 1


def test_dll_directories_injected_only_once(monkeypatch) -> None:
    """DLL 目录每进程只注入一次（2026-12-12 WinError 206 事故的回归用例）。

    os.add_dll_directory 只追加、不去重，而 Windows 给每个进程的额度约
    32767 字符。重复注入把额度啃光之后，下一次调用直接抛 WinError 206，
    哪个第三方包先调谁背锅——PyAV 的 delvewheel 补丁就死在 av.libs 这个
    56 字符的短路径上，报错看着像 Windows 长路径问题，实际根因在这里。
    """
    injections: list[list[str]] = []

    def fake_inject() -> list[str]:
        injections.append(["nvidia/cublas/bin"])
        return injections[-1]

    monkeypatch.setattr(ocr, "_inject_cuda_dll_directories", fake_inject)

    first = ocr._add_cuda_dll_directories()
    for _ in range(200):
        assert ocr._add_cuda_dll_directories() == first

    assert len(injections) == 1


@pytest.mark.skipif(os.name != "nt", reason="DLL 搜索路径额度是 Windows 独有的机制")
def test_repeated_probes_do_not_exhaust_dll_search_path() -> None:
    """端到端复现事故现场：探测 200 次之后仍然 import 得动 PyAV。

    修复前这 200 次探测会注入 200 轮 nvidia 目录（每轮约 470 字符），远超
    32767 的额度，随后 import av 就在 add_dll_directory(av.libs) 上抛
    WinError 206——任务报「文件名或扩展名太长」，而那个路径只有 56 字符。
    """
    for _ in range(200):
        ocr.cuda_available()

    av = pytest.importorskip("av")
    assert av.__version__
