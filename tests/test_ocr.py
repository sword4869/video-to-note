"""离线 OCR 引擎的设备选择与回退。

真正的 CUDA 推理没法在 CI 上跑（要显卡 + CUDA 运行库），所以这里用假的
onnxruntime / rapidocr 模块验证四件事：
1. provider 列表里没有 CUDA 时绝不误判为可用；
2. 勾了 GPU 但 CUDA 会话建不起来时退回 CPU，而不是把任务判死；
3. onnxruntime 静默回落 CPU 时，actual_device 如实回报 cpu；
4. 同一设备只建一次会话。
"""
from __future__ import annotations

import sys
import types

from backend import ocr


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
            effective_cuda = bool(det_use_cuda) and cuda_works
            self.text_rec = _SubModel(effective_cuda)
            self.text_det = _SubModel(effective_cuda)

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
