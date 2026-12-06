"""B 站扫码登录：二维码协议 + 本地出图。

旧实现是拉起可见浏览器让用户扫窗口，渲染进程崩了就只剩白屏（profile 里留 dump），
后端还只能一直等到超时。现在改为纯 HTTP：generate → 本地画码 → poll，状态码直接
映射成人话。
"""
from __future__ import annotations

import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import bili_login, main
from backend.config_store import ConfigStore


def _session(**overrides):
    base = dict(
        key="k" * 32,
        url="https://account.bilibili.com/h5/account-h5/auth/scan-web?qrcode_key=" + "k" * 32,
        png=b"\x89PNG\r\n\x1a\nfake",
        created_at=time.time(),
    )
    base.update(overrides)
    return bili_login.BiliQrSession(**base)


def test_render_qr_png_produces_a_real_png() -> None:
    png = bili_login.render_qr_png(
        "https://passport.bilibili.com/x/passport-login/web/qrcode?qrcode_key=abc"
    )

    assert png.startswith(b"\x89PNG\r\n\x1a\n")
    assert len(png) > 500


@pytest.mark.asyncio
async def test_start_creates_a_waiting_session_with_qr(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    manager = bili_login.BiliLoginManager()
    monkeypatch.setattr(manager, "_generate", lambda: _session())

    result = await manager.start()

    assert result["ok"] is True
    assert result["state"] == "waiting"
    assert result["has_qr"] is True
    assert manager.qr_png() == b"\x89PNG\r\n\x1a\nfake"


@pytest.mark.asyncio
async def test_start_reuses_a_live_qr_but_force_replaces_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    manager = bili_login.BiliLoginManager()
    calls: list[int] = []

    def fake_generate() -> bili_login.BiliQrSession:
        calls.append(1)
        return _session(png=b"png-" + str(len(calls)).encode())

    monkeypatch.setattr(manager, "_generate", fake_generate)

    await manager.start()
    again = await manager.start()
    assert len(calls) == 1
    assert again["state"] == "waiting"

    await manager.start(force=True)
    assert len(calls) == 2


def test_poll_maps_waiting_scanned_and_expired() -> None:
    manager = bili_login.BiliLoginManager()
    session = _session()
    manager.session = session

    manager._apply_poll(session, {"code": 0, "data": {"code": 86101}}, [])
    assert session.state == "waiting"
    assert "扫码" in session.message

    manager._apply_poll(session, {"code": 0, "data": {"code": 86090}}, [])
    assert session.state == "waiting"
    assert "确认" in session.message

    manager._apply_poll(session, {"code": 0, "data": {"code": 86038}}, [])
    assert session.state == "timeout"
    assert manager.qr_png() is None


def test_poll_success_reads_cookies_from_set_cookie() -> None:
    saved: dict[str, str] = {}
    manager = bili_login.BiliLoginManager(
        None, save_cookies=lambda cookies: saved.update(cookies)
    )
    session = _session()
    manager.session = session

    result = manager._apply_poll(
        session,
        {"code": 0, "data": {"code": 0}},
        [
            "SESSDATA=abc%2Cdef; Path=/; Domain=.bilibili.com; HttpOnly",
            "bili_jct=token123; Path=/",
            "buvid3=buv-1; Path=/",
        ],
    )

    assert result["state"] == "ready"
    assert session.cookies == {
        "sessdata": "abc%2Cdef",
        "bili_jct": "token123",
        "buvid3": "buv-1",
    }
    assert saved["sessdata"] == "abc%2Cdef"
    assert session.saved is True


def test_poll_success_falls_back_to_cookies_in_data_url() -> None:
    manager = bili_login.BiliLoginManager()
    session = _session()
    manager.session = session

    manager._apply_poll(
        session,
        {
            "code": 0,
            "data": {
                "code": 0,
                "url": "https://passport.biligame.com/x?DedeUserID=1&SESSDATA=xyz%2C1"
                "&bili_jct=j1&buvid3=b1",
            },
        },
        [],
    )

    assert session.cookies == {
        "sessdata": "xyz,1",
        "bili_jct": "j1",
        "buvid3": "b1",
    }


def test_poll_success_without_sessdata_is_a_failure() -> None:
    manager = bili_login.BiliLoginManager()
    session = _session()
    manager.session = session

    manager._apply_poll(session, {"code": 0, "data": {"code": 0}}, [])

    assert session.state == "failed"
    assert session.cookies is None


@pytest.mark.asyncio
async def test_status_marks_an_old_qr_as_expired() -> None:
    manager = bili_login.BiliLoginManager()
    manager.session = _session(
        created_at=time.time() - bili_login.QR_TTL_SECONDS - 10
    )

    result = await manager.status()

    assert result["state"] == "timeout"
    assert "重新获取" in result["message"]
    assert manager.qr_png() is None


@pytest.mark.asyncio
async def test_cancel_drops_the_session() -> None:
    manager = bili_login.BiliLoginManager()
    manager.session = _session()

    result = await manager.cancel()

    assert result["state"] == "idle"
    assert manager.qr_png() is None


def test_qr_endpoint_404_when_no_session(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(main.bili_login_manager, "qr_png", lambda: None)

    response = TestClient(main.app).get("/api/bili-login/qr")

    assert response.status_code == 404


def test_qr_endpoint_serves_png_without_caching(monkeypatch: pytest.MonkeyPatch) -> None:
    png = b"\x89PNG\r\n\x1a\npayload"
    monkeypatch.setattr(main.bili_login_manager, "qr_png", lambda: png)

    response = TestClient(main.app).get("/api/bili-login/qr")

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/png"
    assert response.headers["cache-control"] == "no-store"
    assert response.content == png


def test_scanned_cookies_are_saved_to_the_machine(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """扫码成功必须顺手落本机：否则用户每次开页面都要重扫一遍。"""
    monkeypatch.setattr(main, "config_store", ConfigStore(tmp_path))
    manager = bili_login.BiliLoginManager(
        None, save_cookies=main.save_scanned_bili_credentials
    )
    session = _session()
    manager.session = session

    manager._apply_poll(
        session,
        {"code": 0, "data": {"code": 0}},
        [
            "SESSDATA=abcdefghijklmnop1234; Path=/",
            "bili_jct=j1; Path=/",
            "buvid3=b1; Path=/",
        ],
    )

    assert session.saved is True
    assert ConfigStore(tmp_path).load_bili_credentials() == {
        "sessdata": "abcdefghijklmnop1234",
        "bili_jct": "j1",
        "buvid3": "b1",
    }
    status = TestClient(main.app).get("/api/bili-credentials").json()
    assert "abcdefghijklmnop1234" not in str(status)
    assert status["saved"] is True


def test_save_failure_does_not_fail_the_login() -> None:
    """存不上也不能把这次登录判死：cookie 已经在手里，这一趟页面上要能用。"""

    def broken(_cookies: dict[str, str]) -> None:
        raise RuntimeError("本机加密不可用")

    manager = bili_login.BiliLoginManager(None, save_cookies=broken)
    session = _session()
    manager.session = session

    result = manager._apply_poll(
        session, {"code": 0, "data": {"code": 0}}, ["SESSDATA=s2; Path=/"]
    )

    assert result["state"] == "ready"
    assert session.saved is False
    assert "加密" in session.save_error
