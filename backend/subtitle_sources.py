"""平台字幕来源的统一抽象。

`process_video_task` 以前用 `if is_bilibili` 决定要不要走 AI 字幕通道：平台差异
（cid、分 P、WBI 签名、登录凭据）和「这个平台根本没有字幕」都挤在同一个分支里，
主函数因此长出十几层缩进。这里把「去哪儿找字幕」收成一组可遍历的来源：

- :class:`YtDlpSubtitleSource`  通用字幕轨（B 站 CC 字幕、YouTube 等），始终先试；
- :class:`BilibiliSubtitleSource`  B 站 AI 字幕专用通道，只有 B 站链接才加入；
- :class:`DouyinSubtitleSource`  显式返回 unsupported —— 抖音没有字幕轨这件事
  从此是代码里的结论，而不是「恰好没人处理」。

每个来源返回统一的 :class:`SubtitleAttempt`，产物仍是 ``TranscriptSegment``，
所以下游（分 P 合并、切块、质检、交给 LLM）完全不必知道来源平台。

顺序有意义：先通用轨（不消耗接口配额），再平台专属通道（要登录、要签名），
最后才是「没有字幕」。首个拿到结果的来源即胜出，其余来源不再被调用。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol, Sequence, runtime_checkable

from .video_processor import (
    BiliPage,
    BiliSubtitleOutcome,
    SubtitleResult,
    VideoProcessor,
    VideoSource,
)


# 所有来源都没拿到字幕时的收尾提示。以前只有 B 站分支会打印，YouTube / 抖音
# 无声无息地掉进语音转写；统一后「为什么在转写」在任何平台都有一行依据。
UNRESOLVED_LOG = "未找到可用平台字幕，将进行语音转写"


def format_page_nums(pages: Sequence[Any]) -> str:
    """把分 P 对象 / 页码列表格式化为 "1、2、3"。"""
    nums = sorted(int(page.page if hasattr(page, "page") else page) for page in pages)
    return "、".join(str(num) for num in nums)


@dataclass(frozen=True)
class SubtitleRequest:
    """一次取字幕的输入：来源自己决定用得上哪些字段。"""

    url: str
    info: dict[str, Any]
    cookie: dict[str, str] | None = None
    only_pages: Sequence[int] | None = None


@dataclass(frozen=True)
class SubtitleAttempt:
    """单个来源的取字幕结果。

    reason 与 ``BiliSubtitleOutcome.reason`` 同义（ok / partial / credentials_missing /
    no_track / error / empty），另加两个只有来源层用的值：

    - ``none``：这个来源没有找到可用字幕，后续来源可以继续；
    - ``unsupported``：该平台没有字幕能力，没有必要再问别的来源（配合 terminal）。

    pages / subtitle_by_page / pages_to_transcribe 只在 B 站多分 P 时有值，用来在
    语音转写补齐后按原顺序合并时间轴。
    """

    result: SubtitleResult | None = None
    reason: str = "none"
    logs: tuple[str, ...] = ()
    detail: str = ""
    title: str = ""
    total_pages: int = 0
    pages: tuple[BiliPage, ...] = ()
    subtitle_by_page: tuple[tuple[int, SubtitleResult], ...] = ()
    pages_to_transcribe: tuple[BiliPage, ...] = ()
    terminal: bool = False

    @property
    def ok(self) -> bool:
        return self.result is not None


@runtime_checkable
class SubtitleSource(Protocol):
    """平台字幕来源。新增平台 = 新增一个实现 + 登记到 SOURCES。"""

    name: str

    def supports(self, engine: VideoProcessor, url: str) -> bool:
        ...

    async def fetch(
        self, engine: VideoProcessor, request: SubtitleRequest
    ) -> SubtitleAttempt:
        ...


class YtDlpSubtitleSource:
    """yt-dlp 解析出来的字幕轨：B 站普通 CC 字幕、YouTube 自动字幕等。

    不需要登录，也不额外发请求（轨道清单已经在 video info 里），所以放在最前面。
    """

    name = "yt_dlp"

    def supports(self, engine: VideoProcessor, url: str) -> bool:
        return True

    async def fetch(
        self, engine: VideoProcessor, request: SubtitleRequest
    ) -> SubtitleAttempt:
        subtitle = await engine.fetch_subtitles(request.url, request.info, request.cookie)
        if subtitle is None or not subtitle.segments:
            return SubtitleAttempt(reason="none")
        return SubtitleAttempt(
            result=subtitle,
            reason="ok",
            logs=(
                f"已使用平台字幕：{subtitle.language}，共 {len(subtitle.segments)} 段",
            ),
        )


class BilibiliSubtitleSource:
    """B 站 AI 字幕专属通道（需要登录凭据，支持多分 P）。

    yt-dlp 的 bilibili 提取器不暴露 ``ai-*`` 轨道，所以这条通道直调 player API：
    view 接口拿 cid 清单 → player/wbi/v2 拿字幕轨 → 下载 JSON → 按 P 合并时间轴。
    具体实现留在 :class:`VideoProcessor`（它同时被分 P 预览接口复用），这里只做
    「来源」这一层的判断、日志和结果归一。
    """

    name = "bilibili_ai_subtitle"

    def supports(self, engine: VideoProcessor, url: str) -> bool:
        try:
            return engine.detect_source(url) == VideoSource.BILIBILI
        except ValueError:
            return False

    async def fetch(
        self, engine: VideoProcessor, request: SubtitleRequest
    ) -> SubtitleAttempt:
        outcome = await engine.fetch_bilibili_subtitles(
            request.url, request.cookie, only_pages=request.only_pages
        )
        return self._attempt(outcome)

    @staticmethod
    def _attempt(outcome: BiliSubtitleOutcome | None) -> SubtitleAttempt:
        if outcome is None:
            return SubtitleAttempt(reason="none")

        pages = tuple(outcome.pages)
        logs: list[str] = []
        if outcome.total_pages > 1 and pages:
            logs.append(
                f"检测到 B 站分 P 视频：共 {outcome.total_pages} 个分 P，"
                f"本次处理 {format_page_nums(pages)}"
            )
        if outcome.result is not None:
            logs.append(
                f"已使用 B 站 AI 字幕：{outcome.result.language}，"
                f"共 {len(outcome.result.segments)} 段"
            )
            if outcome.pages_to_transcribe:
                logs.append(
                    f"分 P {format_page_nums(outcome.pages_to_transcribe)}"
                    " 无 AI 字幕，将通过语音转写补齐"
                )
        else:
            logs.append(_bili_reason_log(outcome.reason, outcome.detail))
            if outcome.pages_to_transcribe:
                logs.append(
                    f"分 P {format_page_nums(outcome.pages_to_transcribe)} 将通过语音转写"
                )
        return SubtitleAttempt(
            result=outcome.result,
            reason=outcome.reason,
            logs=tuple(logs),
            detail=outcome.detail,
            title=outcome.title,
            total_pages=outcome.total_pages,
            pages=pages,
            subtitle_by_page=tuple(outcome.subtitle_by_page),
            pages_to_transcribe=tuple(outcome.pages_to_transcribe),
        )


class DouyinSubtitleSource:
    """抖音：没有字幕轨。

    抖音的解析链路只负责拿媒体直链（分享页 router_data），平台上不存在可供
    下载的字幕数据。这里显式返回 ``unsupported`` 并终止来源遍历——以前这条
    结论是隐式的（通用来源返回 None 后没人再说话），排查时看不出是「没字幕」
    还是「解析失败」。
    """

    name = "douyin"

    def supports(self, engine: VideoProcessor, url: str) -> bool:
        try:
            return engine.detect_source(url) == VideoSource.DOUYIN
        except ValueError:
            return False

    async def fetch(
        self, engine: VideoProcessor, request: SubtitleRequest
    ) -> SubtitleAttempt:
        return SubtitleAttempt(
            reason="unsupported",
            logs=("抖音链接没有字幕轨，本视频完全依赖本地语音转写",),
            terminal=True,
        )


# 登记顺序即尝试顺序：通用轨 → 平台专属 → 显式 unsupported。
SOURCES: tuple[SubtitleSource, ...] = (
    YtDlpSubtitleSource(),
    BilibiliSubtitleSource(),
    DouyinSubtitleSource(),
)


def subtitle_sources_for(engine: VideoProcessor, url: str) -> list[SubtitleSource]:
    """该链接适用的来源（保持登记顺序）。"""
    return [source for source in SOURCES if source.supports(engine, url)]


@dataclass(frozen=True)
class SubtitleResolution:
    """所有来源跑完后的结论，字段名与 ``SubtitleAttempt`` 对齐，方便直接取用。"""

    attempt: SubtitleAttempt
    logs: tuple[str, ...]
    resolved_by: str | None = None

    @property
    def result(self) -> SubtitleResult | None:
        return self.attempt.result

    @property
    def title(self) -> str:
        return self.attempt.title

    @property
    def total_pages(self) -> int:
        return self.attempt.total_pages

    @property
    def pages(self) -> tuple[BiliPage, ...]:
        return self.attempt.pages

    @property
    def subtitle_by_page(self) -> tuple[tuple[int, SubtitleResult], ...]:
        return self.attempt.subtitle_by_page

    @property
    def pages_to_transcribe(self) -> tuple[BiliPage, ...]:
        return self.attempt.pages_to_transcribe

    @property
    def reason(self) -> str:
        return self.attempt.reason


def _bili_reason_log(reason: str, detail: str = "") -> str:
    """把 ``BiliSubtitleOutcome.reason`` 翻译成用户能照着做的一句话。"""
    if reason == "credentials_missing":
        return (
            "未读取到可用的 B 站字幕轨；AI 字幕需要填写当前账号的 SESSDATA 等访问凭据"
        )
    if reason == "no_track":
        return "当前账号已登录，但该视频没有可用的 AI 字幕轨"
    if reason == "empty":
        return "B 站字幕轨存在但内容为空"
    if reason == "error":
        return f"读取 B 站 AI 字幕失败（网络或接口异常，{detail}）"
    return "该视频没有可用的平台字幕"


async def resolve_subtitles(
    engine: VideoProcessor,
    url: str,
    info: dict[str, Any],
    cookie: dict[str, str] | None = None,
    only_pages: Sequence[int] | None = None,
) -> SubtitleResolution:
    """按顺序问每个来源要字幕，首个成功的即返回。

    返回值总是确定性的：``result`` 为 None 表示「该走的来源都走过了，没有字幕」，
    ``logs`` 里带完整依据。调用方拿 ``pages_to_transcribe`` 决定要不要补语音转写，
    拿 ``subtitle_by_page`` 在合并时复用已有字幕。
    """
    request = SubtitleRequest(url=url, info=info, cookie=cookie, only_pages=only_pages)
    logs: list[str] = []
    last: SubtitleAttempt | None = None
    for source in subtitle_sources_for(engine, url):
        attempt = await source.fetch(engine, request)
        logs.extend(attempt.logs)
        if attempt.result is not None:
            return SubtitleResolution(attempt, tuple(logs), resolved_by=source.name)
        last = attempt
        if attempt.terminal:
            return SubtitleResolution(attempt, tuple(logs), resolved_by=source.name)
    if last is None:
        last = SubtitleAttempt()
    logs.append(UNRESOLVED_LOG)
    return SubtitleResolution(last, tuple(logs), resolved_by=None)
