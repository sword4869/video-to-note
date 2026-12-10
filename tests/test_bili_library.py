"""B 站素材库（收藏夹 / 稍后再看）的读取口径测试。

这里钉的是"UI 上看不出来、但会直接把人带沟里"的几件事：

1. 失效稿件的 ``attr`` 不是 0，点进去必然播不了——列表必须提前标出来；
2. 未登录（-101）与风控（-412）要分开报：前者让用户扫码，后者让用户等一等，
   混成一句"读取失败"就只剩反复刷新；
3. 翻页参数写错（ps 超过 20、pn 从 0 开始）会让"加载更多"要么重复要么跳过；
4. 稍后再看一次给全量，已看完的 ``progress`` 不该继续显示"看到 12:34"。
"""
from __future__ import annotations

import pytest

from backend import bili_library


@pytest.fixture(autouse=True)
def _fast_and_clean(monkeypatch: pytest.MonkeyPatch) -> None:
    bili_library.reset_cache()
    monkeypatch.setattr(bili_library, "MIN_REQUEST_INTERVAL", 0.0)
    yield
    bili_library.reset_cache()


class _FakeApi:
    """按 URL 分发的假 B 站：记录请求次数与参数，供断言。"""

    def __init__(self, responses: dict[str, dict]) -> None:
        self.responses = responses
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, url: str, params: dict, cookie) -> dict:  # noqa: ANN001
        self.calls.append((url, dict(params)))
        return self.responses[url]


def _nav(mid: int = 42, name: str = "测试账号") -> dict:
    return {
        "code": 0,
        "data": {"isLogin": True, "mid": mid, "uname": name, "face": "//i0.hdslb.com/a.jpg"},
    }


def _fav_page(items: list[dict], has_more: bool = True, total: int = 100) -> dict:
    return {
        "code": 0,
        "data": {
            "info": {"id": 7, "title": "默认收藏夹", "media_count": total},
            "medias": items,
            "has_more": has_more,
        },
    }


def _fav_raw(**overrides) -> dict:
    raw = {
        "bvid": "BV1xx411c7mD",
        "title": "一条视频",
        "cover": "//i1.hdslb.com/bfs/archive/a.jpg",
        "duration": 1822,
        "attr": 0,
        "upper": {"name": "某个 UP"},
        "fav_time": 1796916104,
    }
    raw.update(overrides)
    return raw


def _toview(items: list[dict], count: int | None = None) -> dict:
    return {"code": 0, "data": {"count": count if count is not None else len(items), "list": items}}


COOKIE = {"sessdata": "sess", "bili_jct": "jct", "buvid3": "buv"}


def test_fav_items_are_normalised_for_the_ui(monkeypatch: pytest.MonkeyPatch) -> None:
    api = _FakeApi(
        {
            bili_library.FOLDERS_URL: {
                "code": 0,
                "data": {"list": [{"id": 7, "title": "默认收藏夹", "media_count": 100, "attr": 0}]},
            },
            bili_library.FAV_ITEMS_URL: _fav_page(
                [_fav_raw(), _fav_raw(bvid="BV1yy411c7mE", attr=1, title="已失效")]
            ),
        }
    )
    monkeypatch.setattr(bili_library, "_request", api)

    result = bili_library.folder_items(COOKIE, 7, 2)

    assert result["page"] == 2
    assert result["has_more"] is True
    assert result["folder"]["total"] == 100
    first, second = result["items"]
    # 协议相对地址要补全，否则 <img src="//i1..."> 在本地页面里会被当成路径
    assert first["cover"] == "https://i1.hdslb.com/bfs/archive/a.jpg"
    assert first["url"] == "https://www.bilibili.com/video/BV1xx411c7mD"
    assert first["available"] is True
    # attr 非 0 = 失效/私有/付费：UI 要标灰并拦下点击
    assert second["available"] is False

    _url, params = api.calls[-1]
    assert params["pn"] == 2
    assert params["ps"] == bili_library.PAGE_SIZE == 20
    assert params["platform"] == "web"


def test_empty_folder_is_not_an_error(monkeypatch: pytest.MonkeyPatch) -> None:
    api = _FakeApi(
        {
            bili_library.FOLDERS_URL: {"code": 0, "data": {"list": []}},
            bili_library.FAV_ITEMS_URL: {
                "code": 0,
                "data": {"info": {"id": 7, "title": "空夹", "media_count": 0}, "medias": None},
            },
        }
    )
    monkeypatch.setattr(bili_library, "_request", api)

    result = bili_library.folder_items(COOKIE, 7)

    assert result["items"] == []
    assert result["has_more"] is False
    assert result["folder"]["total"] == 0


def test_not_logged_in_is_401_so_the_ui_can_offer_a_qr_code(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        bili_library,
        "_request",
        _FakeApi({bili_library.NAV_URL: {"code": -101, "message": "账号未登录", "data": {"isLogin": False}}}),
    )

    with pytest.raises(bili_library.BiliLibraryError) as error:
        bili_library.list_folders(COOKIE)

    assert error.value.status_code == 401
    assert "登录" in error.value.message


def test_risk_control_is_502_and_says_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        bili_library,
        "_request",
        _FakeApi(
            {
                bili_library.NAV_URL: _nav(),
                bili_library.FOLDERS_URL: {"code": -412, "message": "请求被拦截"},
            }
        ),
    )

    with pytest.raises(bili_library.BiliLibraryError) as error:
        bili_library.list_folders(COOKIE)

    assert error.value.status_code == 502
    assert "风控" in error.value.message


def test_missing_folder_is_404(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        bili_library,
        "_request",
        _FakeApi(
            {
                bili_library.NAV_URL: _nav(),
                bili_library.FAV_ITEMS_URL: {"code": -404, "message": "啥都木有"},
            }
        ),
    )

    with pytest.raises(bili_library.BiliLibraryError) as error:
        bili_library.folder_items(COOKIE, 999)

    assert error.value.status_code == 404


def test_watch_later_marks_finished_progress_as_zero(monkeypatch: pytest.MonkeyPatch) -> None:
    api = _FakeApi(
        {
            bili_library.NAV_URL: _nav(),
            bili_library.TOVIEW_URL: _toview(
                [
                    {
                        "bvid": "BV1aa411c7mF",
                        "title": "看了一半",
                        "pic": "http://i0.hdslb.com/b.jpg",
                        "duration": 600,
                        "progress": 120,
                        "owner": {"name": "UP"},
                    },
                    {
                        "bvid": "BV1bb411c7mG",
                        "title": "已经看完",
                        "duration": 600,
                        "progress": 600,
                        "attr": 0,
                    },
                ]
            ),
        }
    )
    monkeypatch.setattr(bili_library, "_request", api)

    result = bili_library.watch_later(COOKIE)

    assert result["total"] == 2
    assert result["items"][0]["progress"] == 120
    assert result["items"][0]["cover"] == "https://i0.hdslb.com/b.jpg"
    # 看完了就不再显示"看到 10:00"，否则用户以为还没看完
    assert result["items"][1]["progress"] == 0


def test_lists_are_cached_per_account(monkeypatch: pytest.MonkeyPatch) -> None:
    api = _FakeApi(
        {
            bili_library.NAV_URL: _nav(),
            bili_library.FOLDERS_URL: {
                "code": 0,
                "data": {"list": [{"id": 7, "title": "默认收藏夹", "media_count": 1, "attr": 0}]},
            },
        }
    )
    monkeypatch.setattr(bili_library, "_request", api)

    bili_library.list_folders(COOKIE)
    calls_after_first = len(api.calls)
    bili_library.list_folders(COOKIE)

    assert len(api.calls) == calls_after_first, "同一账号短时间内反复打开弹窗不该重复打接口"

    # 换一个账号必须重新取：缓存键里带 SESSDATA 摘要
    bili_library.list_folders({**COOKIE, "sessdata": "another"})
    assert len(api.calls) > calls_after_first


def test_folders_carry_privacy_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    api = _FakeApi(
        {
            bili_library.NAV_URL: _nav(),
            bili_library.FOLDERS_URL: {
                "code": 0,
                "data": {
                    "list": [
                        {"id": 7, "title": "默认收藏夹", "media_count": 3, "attr": 0},
                        {"id": 8, "title": "私密夹", "media_count": 5, "attr": 1},
                    ]
                },
            },
        }
    )
    monkeypatch.setattr(bili_library, "_request", api)

    result = bili_library.list_folders(COOKIE)

    assert result["user"] == {"mid": 42, "name": "测试账号", "avatar": "https://i0.hdslb.com/a.jpg"}
    assert [folder["private"] for folder in result["folders"]] == [False, True]
    assert result["folders"][1]["count"] == 5


# ---- 接口层：没有凭据要 401，前端据此弹「扫码登录」而不是「你没有收藏夹」 ----

from fastapi.testclient import TestClient  # noqa: E402

from backend import main  # noqa: E402


def test_endpoint_without_credentials_is_401(monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(main.app)
    monkeypatch.setattr(main.config_store, "load_bili_credentials", lambda: None)

    response = client.post("/api/bili-library/folders", json={})

    assert response.status_code == 401
    assert "登录" in response.json()["detail"]


def test_endpoint_uses_explicit_cookie(monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(main.app)
    monkeypatch.setattr(
        bili_library,
        "_request",
        _FakeApi(
            {
                bili_library.NAV_URL: _nav(),
                bili_library.TOVIEW_URL: _toview(
                    [{"bvid": "BV1aa411c7mF", "title": "一条", "duration": 60}]
                ),
            }
        ),
    )

    response = client.post(
        "/api/bili-library/watch-later",
        json={"bilibili_cookie": {"sessdata": "s", "bili_jct": "j", "buvid3": "b"}},
    )

    assert response.status_code == 200
    assert response.json()["items"][0]["url"] == "https://www.bilibili.com/video/BV1aa411c7mF"
