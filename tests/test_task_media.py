"""结果区播放器的媒体接口。

点时间轴跳转依赖这一条链路：任务目录里挑出浏览器能播的那份文件（``/api/task/{id}/media``），
再让任务载荷告诉前端"这条任务有没有可播文件"。这里钉住三件容易回归的事：
- Range 必须真的返回 206（拖动进度条靠它，整文件重下会卡住长视频）；
- 任务目录里没有可播文件时是 404，而不是把 .mkv / .m4s 也当成能播；
- 路径只从白名单里找，请求里的任务 ID 拼不出别的目录。
"""
from __future__ import annotations

import os
from pathlib import Path
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from backend import main

TASK_ID = "11111111-1111-1111-1111-111111111111"


def make_task_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(main, "WORKSPACE_DIR", tmp_path)
    directory = tmp_path / TASK_ID
    directory.mkdir()
    return directory


def test_media_route_answers_range_requests(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    directory = make_task_dir(tmp_path, monkeypatch)
    payload = bytes(range(64))
    (directory / "preview.mp4").write_bytes(payload)
    client = TestClient(main.app)

    head = client.get(f"/api/task/{TASK_ID}/media")
    assert head.status_code == 200
    assert head.headers["content-type"] == "video/mp4"
    assert head.headers["accept-ranges"] == "bytes"
    assert head.content == payload

    ranged = client.get(
        f"/api/task/{TASK_ID}/media", headers={"Range": "bytes=10-19"}
    )
    assert ranged.status_code == 206
    assert ranged.headers["content-range"] == "bytes 10-19/64"
    assert ranged.content == payload[10:20]


def test_media_route_prefers_the_original_upload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """本地原文件比平台预览视频更适合回看：它带音轨、分辨率也高。"""
    directory = make_task_dir(tmp_path, monkeypatch)
    (directory / "preview.mp4").write_bytes(b"preview")
    (directory / "input.mp4").write_bytes(b"original")
    assert main.resolve_task_media(TASK_ID).name == "input.mp4"


def test_media_route_skips_containers_the_browser_cannot_play(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """mkv 交出去只会得到黑框：跳过它继续找 preview.mp4；都不可播就 404。"""
    directory = make_task_dir(tmp_path, monkeypatch)
    (directory / "input.mkv").write_bytes(b"matroska")
    (directory / "preview.mp4").write_bytes(b"preview")
    assert main.resolve_task_media(TASK_ID).name == "preview.mp4"

    (directory / "preview.mp4").unlink()
    client = TestClient(main.app)
    response = client.get(f"/api/task/{TASK_ID}/media")
    assert response.status_code == 404
    assert "没有可播放" in response.json()["detail"]


def test_media_route_never_leaves_the_task_directory() -> None:
    client = TestClient(main.app)
    for task_id in ("..", "%2e%2e", "not-a-task"):
        response = client.get(f"/api/task/{task_id}/media")
        assert response.status_code in {400, 404}, task_id


def test_media_descriptor_tells_audio_apart_from_video(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    directory = make_task_dir(tmp_path, monkeypatch)
    (directory / "input.m4a").write_bytes(b"aac")
    media = main.describe_task_media(TASK_ID)
    assert media == {
        "available": True,
        "kind": "audio",
        "name": "input.m4a",
        "bytes": 3,
        "has_audio": True,
        "bili_multi_page": False,
    }


def test_task_payload_flags_multi_page_bilibili_tasks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """多 P 合并后的时间戳是跨 P 累计的，单 P 预览流对不上，前端据此不跳。"""
    directory = make_task_dir(tmp_path, monkeypatch)
    (directory / "preview.mp4").write_bytes(b"preview")
    (directory / "task.json").write_text(
        '{"task_id": "%s", "bili_pages": [{"page": 1, "part": "上"}]}' % TASK_ID,
        encoding="utf-8",
    )
    task = {"task_id": TASK_ID, "status": "completed"}
    media = main.task_status_payload(TASK_ID, task)["media"]
    assert media["available"] is True
    assert media["bili_multi_page"] is True


def _box(kind: bytes, payload: bytes) -> bytes:
    return (8 + len(payload)).to_bytes(4, "big") + kind + payload


def _track(handler: bytes) -> bytes:
    # hdlr 载荷：version/flags(4) + pre_defined(4) + handler_type(4)
    return _box(b"hdlr", b"\x00" * 8 + handler)


def test_media_descriptor_flags_silent_preview_videos(tmp_path: Path) -> None:
    """平台预览视频是纯画面轨：前端要靠这个标记改用带声音的 B 站流。

    B 站任务回看时「点时间轴有画面没声音」就是这里漏了：preview.mp4 按
    worstvideo 下载，从来没有音轨。
    """
    silent = tmp_path / "preview.mp4"
    silent.write_bytes(_box(b"ftyp", b"isom") + _box(b"moov", _track(b"vide")))
    assert main.media_has_audio(silent) is False

    with_audio = tmp_path / "input.mp4"
    with_audio.write_bytes(
        _box(b"ftyp", b"isom")
        + _box(b"moov", _track(b"vide") + _track(b"soun"))
    )
    assert main.media_has_audio(with_audio) is True

    # 纯音频文件不用嗅，直接算有声音
    (tmp_path / "input.m4a").write_bytes(b"aac")
    assert main.media_has_audio(tmp_path / "input.m4a") is True

    # 看不出轨道结构的文件不能瞎判成哑的
    unknown = tmp_path / "odd.mp4"
    unknown.write_bytes(b"not-a-real-mp4")
    assert main.media_has_audio(unknown) is True


async def test_polling_probes_audio_once_per_file_version(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    directory = make_task_dir(tmp_path, monkeypatch)
    monkeypatch.setattr(main, "tasks", {TASK_ID: main.new_task()})
    video = directory / "preview.mp4"
    video.write_bytes(_track(b"vide"))
    first = video.stat()
    probe = Mock(wraps=main.mmap.mmap)
    monkeypatch.setattr(main.mmap, "mmap", probe)

    async def check(expected: bool, scans: int) -> None:
        for _ in range(2):
            media = (await main.get_task_status(TASK_ID))["media"]
            assert media["has_audio"] is expected
            assert media["bytes"] == video.stat().st_size
        assert probe.call_count == scans

    await check(False, 1)
    # 同大小覆写，只改时间；再保持时间不变，只改大小。
    video.write_bytes(_track(b"soun"))
    changed = first.st_mtime_ns + 2_000_000_000
    os.utime(video, ns=(changed, changed))
    await check(True, 2)
    video.write_bytes(_track(b"vide") + b"more")
    os.utime(video, ns=(changed, changed))
    await check(False, 3)
    # 原子替换时，新文件即便沿用相同的时间和大小也不能命中旧缓存。
    replacement = directory / "replacement.mp4"
    replacement.write_bytes(_track(b"soun") + b"more")
    os.utime(replacement, ns=(changed, changed))
    replacement.replace(video)
    await check(True, 4)
    video.unlink()
    assert not (await main.get_task_status(TASK_ID))["media"]["available"]


def test_audio_probe_retries_transient_errors(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    video = tmp_path / "preview.webm"
    video.write_bytes(b"V_VP9")
    with monkeypatch.context() as patch:
        patch.setattr(main.mmap, "mmap", Mock(side_effect=OSError("busy")))
        assert main.media_has_audio(video) is True
    assert main.media_has_audio(video) is False
