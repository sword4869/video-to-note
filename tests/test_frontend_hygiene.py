"""前端结构约束测试。

这里盯的都是历史上只能靠线上事故发现的那类问题：漏 bump `?v=` 让浏览器拿旧 JS
配新字段（所有模型显示"未缓存"）、HTML 改了 id 而 JS 还在绑旧 id（按钮"点了没反应"）、
以及把密钥写进浏览器存储。没有引入 JS 测试框架，这几条用源码结构就能钉住。
"""
from __future__ import annotations

import re
from pathlib import Path

FRONTEND = Path(__file__).resolve().parents[1] / "frontend"
SCRIPT = (FRONTEND / "script.js").read_text(encoding="utf-8")
PAGE = (FRONTEND / "index.html").read_text(encoding="utf-8")
STYLE = (FRONTEND / "style.css").read_text(encoding="utf-8")

BOUND_ID = re.compile(r"bindListener\('([A-Za-z][A-Za-z0-9]*)'")
DECLARED_ID = re.compile(r'id="([A-Za-z][A-Za-z0-9]*)"')
SCRIPT_TAG = re.compile(r'<script src="script\.js\?v=(\d{8}-\d+)">')

# 旧版一个设置一个散装键，其中 llm_model_id 被所有 Provider 共用，
# 正是"切到自定义接口时填进 DeepSeek 模型名"的根因；迁移后不得再写回。
RETIRED_LOOSE_KEYS = (
    "llm_provider",
    "llm_model_id",
    "custom_base_url",
    "custom_model_name",
    "theme",
)


def test_all_browser_storage_writes_go_through_one_gate() -> None:
    assert SCRIPT.count("localStorage.setItem(") == 1
    gate = SCRIPT.split("function persistPrefs()", 1)[1].split("\n}", 1)[0]
    assert "localStorage.setItem(" in gate


def test_retired_loose_preference_keys_are_never_written() -> None:
    for key in RETIRED_LOOSE_KEYS:
        assert f"setItem('{key}'" not in SCRIPT


def test_script_tag_carries_a_cache_version() -> None:
    assert SCRIPT_TAG.search(PAGE), "script.js 必须带 ?v=YYYYMMDD-N（DEVELOPMENT.md 前端约定）"


def test_note_images_are_resolved_on_every_output_path() -> None:
    """截图只在预览里改路径、导出全是坏链，就是 1.4.1 修的那个问题。"""
    assert "(?:frames|images)" in SCRIPT, "预览要同时认 frames 与历史笔记里的 images"

    download_summary = SCRIPT.split("async function downloadSummary(", 1)[1].split("\n}\n", 1)[0]
    assert "inlineServedImages(" in download_summary, "HTML 导出必须内联截图"

    markdown_download = SCRIPT.split(
        "async function downloadMarkdownFile(", 1
    )[1].split("\n}\n", 1)[0]
    assert "serverFilename(" in markdown_download, "带截图时后端发的是 zip，后缀不能写死"


def test_browser_side_downloads_are_named_after_the_note() -> None:
    """txt / html / json / png / srt 由浏览器自己拼文件名，只能取后端下发的下载名。

    写死 `video_summary_时间戳` 时，同一视频逐 P 导出的几份纯文本除了时间戳
    全都一样，用户根本分不清哪份是哪个 P。
    """
    assert "function noteFileName(" in SCRIPT
    for name in (
        "downloadSummary",
        "downloadSrtFile",
        "downloadDocxFile",
        "exportSummaryImage",
        "downloadCanvasPages",
    ):
        body = SCRIPT.split(f"function {name}(", 1)[1].split("\n}\n", 1)[0]
        assert "noteFileName(" in body, f"{name} 里的下载没取后端下发的文件名"
    assert SCRIPT.count("task.download_name") == 2, "打开任务与轮询完成两条路都要带上下载名"


def test_bili_credentials_card_tells_the_machine_store_truth() -> None:
    """B 站凭据现在扫码即自动存本机：卡片不能再写「只保留到页面关闭」，判「有没有凭据」
    也不能只看输入框——本机存过时后端会自己兜住那份，页面不该再劝人重扫。

    群测原话是「能不能让登录态保存久一点」，而本机那份一直是长期加密存的，缺的只是
    网页端从来没写入、也从来没显示。
    """
    assert "凭据只保留到页面关闭" not in PAGE, "这句承诺已经过期，会把自动落盘藏起来"
    body = SCRIPT.split("function hasBiliCredentials(", 1)[1].split("\n}\n", 1)[0]
    assert "biliSavedMask" in body, "本机存过凭据时不能判成「没有凭据」"
    assert "refreshBiliSavedState();" in SCRIPT, "开页面没读本机凭据状态，提示条会一直劝人扫码"
    assert "biliClearSavedBtn" in PAGE, "自动落盘就得同时给一条清除入口"
    # 旧 profile 会自动恢复登录；没有“换账号/重扫”的显式入口时，用户点扫码只会
    # 一次次被送回旧账号，任务又报 412——群里就是这么卡住的。
    assert 'id="biliRescanBtn"' in PAGE, "缺少重新扫码（换账号）入口"
    assert "startBiliLogin({ force: true })" in SCRIPT
    assert "已恢复上次登录的 B 站账号" in SCRIPT


def test_srt_export_is_rendered_by_the_backend() -> None:
    """字幕必须由后端从分段渲染，前端不许拿手里那份 markdown 自己拼。

    `transcript.md` 与 `currentMarkdown` 里的时间戳是整秒，前端现拼 SRT 会把每条
    字幕的毫秒抹平——Issue #4 报告人点名"写错了在播放器里表现为字幕整体偏移"，
    而分段只有后端那份带毫秒精度。
    """
    assert '<option value="srt">' in PAGE, "导出菜单里没有字幕这一项"
    assert "format === 'srt'" in SCRIPT, "菜单选了字幕却没走字幕那条路"
    body = SCRIPT.split("function downloadSrtFile(", 1)[1].split("\n}\n", 1)[0]
    assert "output_format=srt" in body
    assert "currentMarkdown" not in body, "SRT 不能由前端那份整秒 markdown 现拼"


def test_docx_export_uses_the_backend() -> None:
    """Word 由后端生成：截图与 OOXML 结构不在前端拼，前端只落盘。"""
    assert '<option value="docx">' in PAGE, "导出菜单里没有 Word 文档"
    assert "format === 'docx'" in SCRIPT, "菜单选了 Word 却没走 Word 那条路"
    body = SCRIPT.split("function downloadDocxFile(", 1)[1].split("\n}\n", 1)[0]
    assert "?format=docx" in body
    assert "serverFilename(" in body, "Word 下载也要用后端下发的文件名"


def test_model_download_dialog_is_wired() -> None:
    """未缓存模型要先给手动导入/自动下载两个出口，并显示真实下载进度。"""
    for element_id in (
        "modelDownloadModal",
        "modelDownloadBar",
        "modelManualBtn",
        "modelManualResumeBtn",
        "modelAutoBtn",
        "modelCancelBtn",
    ):
        assert f'id="{element_id}"' in PAGE, f"模型下载弹窗缺少 {element_id}"
    assert "promptModelDownload(" in SCRIPT
    assert "whisper-models/download" in SCRIPT
    assert "applyModelDownloadProgress(" in SCRIPT


def test_completed_notice_leads_with_the_titled_file() -> None:
    """群测原话"能不能用视频标题命名，现在都叫 transcript.md"——根因不是命名没做，是主行
    摆的是 UUID 任务目录，用户点进去只看到固定名的中间产物，于是以为那就是产物名。

    有归档时主行必须是带标题的归档文件；任务目录降成补充信息（音频与抽帧在里面，不能不告诉
    用户），归档失败时退回原样。
    """
    body = SCRIPT.split("async function showResult(", 1)[1].split("\n}\n", 1)[0]
    assert "archivedPath || outputDirectory" in body, "主行没优先取归档文件"
    assert "taskDirNotice" in body, "任务目录被整条删掉了（音频与抽帧在里面）"
    assert "outputPathLabel" in body, "主行换了含义，引导语必须跟着变，否则读起来是错的"


def test_retired_effort_option_is_mapped_not_silently_reset() -> None:
    """下拉里去了「最大」这一档，但存过它的浏览器偏好不能静默变成"自动"。

    那个 select 的值就是提交给后端的 reasoning_effort，静默改档等于替用户决定跑什么。
    偏好迁移与读取显示两处都要映射，只写一处就会退回 auto——第一版就漏了读取那处，
    是浏览器里点出来的。
    """
    assert "next.global.reasoning_effort === 'max'" in SCRIPT, "迁移路径没映射 max"
    assert "prefs.global.reasoning_effort === 'max'" in SCRIPT, "读取显示路径没映射 max"
    assert '<option value="max">' not in PAGE, "「最大」不该再出现在下拉里"


def test_every_bound_element_id_exists_in_the_page() -> None:
    missing = sorted(set(BOUND_ID.findall(SCRIPT)) - set(DECLARED_ID.findall(PAGE)))
    assert not missing, f"script.js 绑定了页面里不存在的元素：{missing}"


def test_result_panel_can_seek_by_clicking_timestamps() -> None:
    """点时间轴跳转的三段链路：结果区播放器、字幕行按钮、笔记正文装饰。

    任何一段被重构掉，用户看到的就是"时间戳又能选中但不能点"——外壳看着没坏，
    功能静默消失，所以用源码结构把三条都钉住。
    """
    assert "resultMediaPanel" in SCRIPT and "resultVideo" in SCRIPT
    assert "/task/${encodeURIComponent(currentTaskId)}/media" in SCRIPT
    assert "function canJumpToTime(" in SCRIPT
    assert "decorateNoteTimestamps(content)" in SCRIPT
    transcript = SCRIPT.split("function renderTranscript(", 1)[1].split("\n}\n", 1)[0]
    assert "canJumpToTime()" in transcript, "字幕行要按有没有可播媒体决定是否渲染成按钮"
    assert "dataset.start" in transcript


def test_settings_are_one_centered_dialog_with_tabs() -> None:
    """设置是独立的中置弹窗，不是常驻侧栏：正文不该再为配置让出固定宽度。

    弹窗里按类分标签（总结模型 / 识别设置 / B 站账号 / MCP 接入），
    从首页提示条跳进来时还得落到对应那一类，否则「看地址」点完什么也看不见。
    """
    assert 'id="settingsBtn"' in PAGE
    assert 'aria-controls="settingsModal"' in PAGE
    assert 'id="settingsModal"' in PAGE
    assert 'id="settingsCloseBtn"' in PAGE
    assert 'role="dialog"' in PAGE and 'aria-modal="true"' in PAGE
    for tab in ("model", "output", "recognition", "bili", "mcp"):
        assert f'data-settings-tab="{tab}"' in PAGE, f"缺少分类标签 {tab}"
        assert f'data-settings-panel="{tab}"' in PAGE, f"缺少 {tab} 面板"
    shell_rule = STYLE.split("\n.app-shell {", 1)[1].split("\n}", 1)[0]
    assert "grid-template-columns: minmax(0, 1fr)" in shell_rule, "正文又不该为侧栏让宽度"
    card_rule = STYLE.split("\n.settings-card {", 1)[1].split("\n}", 1)[0]
    assert "width: min(" in card_rule, "设置卡片要限宽才能居中"
    assert "height: min(" in card_rule
    for name in ("openSettingsModal", "closeSettingsModal", "initSettingsModal", "selectSettingsTab"):
        assert f"function {name}(" in SCRIPT
    for name, tab in (
        ("revealMcpAccess", "mcp"),
        ("revealBiliCredentials", "bili"),
        ("showBiliQr", "bili"),
    ):
        body = SCRIPT.split(f"function {name}(", 1)[1].split("\n}\n", 1)[0]
        assert f"openSettingsModal('{tab}');" in body, f"{name} 没打开对应分类"
    # 导入字幕时识别类没有意义：藏的是标签，不是面板内容，免得开出一个空分类
    assert "recognitionTab.hidden = isSubtitle;" in SCRIPT
    assert "activeSettingsTab() === 'recognition'" in SCRIPT


def test_home_page_is_one_input_row_and_the_rest_lives_in_settings() -> None:
    """首页只剩一条横栏：来源类型、链接、收藏夹、提交，行尾是历史与设置。

    用户的反馈是「这些完全可以收进一行里」，第二步是「历史和设置也可以收进 url 栏」：
    页头整块不存在了，两个入口变成行尾的图标键，名字交给 title / aria-label，
    历史数量要进无障碍名字，否则读屏只听到「历史」。
    正文不再写「输入 / 选择视频来源」，服务地址（第二个实例上会说谎的静态文本）也删掉；
    但 ``id="sourceTitle"`` 要留着——区块的 ``aria-labelledby`` 指着它，所以降级成 sr-only。
    """
    assert '<header class="workspace-header"' not in PAGE, "页头又回来了"
    assert 'id="serviceState"' not in PAGE, "服务地址节点又回来了"
    assert "本机服务 · " not in PAGE, "写死了服务地址；第二个实例（8001 起）会显示错的"
    assert '<span class="section-kicker">输入</span>' not in PAGE, "「输入」小标还在"
    assert "选择视频来源</h3>" not in PAGE, "「选择视频来源」标题还在"
    assert 'id="sourceTitle" class="sr-only"' in PAGE, "输入区标题该只留给读屏"

    source = PAGE.split('class="source-panel"', 1)[1].split("</section>", 1)[0]
    for markup in ('name="outputMode"', 'name="processingMode"', 'id="themeControl"'):
        assert markup not in source, f"首页输入区还横着 {markup}"
    # 历史和设置住在输入行里，并且只剩图标键
    row = source.split('class="source-controls"', 1)[1]
    for markup in ('id="recentTasksToggle"', 'id="settingsBtn"'):
        assert markup in row, f"{markup} 不在输入行里"
    assert 'class="history-button icon-button"' in row
    assert 'class="settings-button icon-button"' in row
    assert 'aria-label="查看历史任务"' in row, "图标键没有可读名字"
    assert 'aria-label="设置"' in row, "图标键没有可读名字"
    assert "toggle.setAttribute('aria-label', toggle.title);" in SCRIPT, (
        "历史数量没进无障碍名字"
    )

    panel = PAGE.split('data-settings-panel="output"', 1)[1].split("</section>", 1)[0]
    for markup in ('name="outputMode"', 'name="processingMode"', 'id="themeControl"'):
        assert markup in panel, f"设置「输出与外观」里缺 {markup}"

    assert "applyServiceState" not in SCRIPT, "JS 还在写已经删掉的服务地址节点"


def test_app_fills_the_window_instead_of_floating_on_a_grey_page() -> None:
    """用户反馈「并没有占满整个页面」：内容原来浮在一圈灰边里，窗口再高下面就空一截。

    现在页面是一整块应用：顶栏通栏贴顶，结果区吃掉剩余高度、两栏各自内部滚动，
    单栏（纯字幕稿/纯音频）时正文自己滚，不再把卡片顶出窗口。
    """
    workspace = STYLE.split("\n.workspace {", 1)[1].split("\n}", 1)[0]
    for rule in ("height: 100vh", "overflow: hidden", "display: flex"):
        assert rule in workspace, f"整页没撑满窗口：缺 {rule}"
    source = STYLE.split("\n.source-panel {", 1)[1].split("\n}", 1)[0]
    assert "padding: 12px 16px" in source, "顶栏又变成带外边距的卡片了"
    assert "border-bottom: 1px solid var(--border)" in source, "顶栏和内容之间没分隔线"
    split = STYLE.split("\n.result-body.is-split {", 1)[1].split("\n}", 1)[0]
    assert "flex: 1 1 auto" in split and "align-items: stretch" in split, "分栏没吃掉剩余高度"
    markdown = STYLE.split("\n.result-body.is-split > .markdown-body {", 1)[1].split("\n}", 1)[0]
    assert "height: auto" in markdown and "overflow-y: auto" in markdown, "字幕栏又长回 64vh 就停"
    single = STYLE.split("\n.result-body.is-single {", 1)[1].split("\n}", 1)[0]
    assert "flex: 1 1 auto" in single and "overflow-y: auto" in single, "单栏内容会把卡片顶出窗口"


def test_mcp_hint_bar_is_gone_and_settings_is_the_only_entry() -> None:
    """首页那条灰色「想让 AI 客户端直接帮你转视频」提示条已经删掉。

    删干净：节点、绑定的两个按钮、偏好里的 mcp_hint_seen 都不该再出现；
    入口只留「设置 → MCP 接入」（服务真挂上时那里还有一颗芯片）。
    """
    assert "mcpHint" not in PAGE, "MCP 提示条又回到首页了"
    assert "mcpHint" not in SCRIPT, "JS 还在操作已经删掉的提示条"
    assert "mcp_hint_seen" not in SCRIPT, "偏好里还留着提示条的存档位"
    assert 'data-settings-tab="mcp"' in PAGE
    assert "function revealMcpAccess(" in SCRIPT


def _builtin_providers() -> dict[str, dict[str, str]]:
    config = SCRIPT.split("const PROVIDER_CONFIG = ", 1)[1]
    found: dict[str, dict[str, str]] = {}
    for provider in ("deepseek", "openai", "glm", "qwen", "moonshot"):
        section = config.split(f"\n    {provider}: {{", 1)[1].split("\n    }},", 1)[0]
        found[provider] = {
            "baseUrl": re.search(r"baseUrl: '([^']*)'", section).group(1),
            "defaultModel": re.search(r"defaultModel: '([^']*)'", section).group(1),
        }
    return found


def test_builtin_provider_defaults_agree_between_front_and_back() -> None:
    """前端下拉的默认档/地址必须与后端 ``PROVIDER_DEFAULTS`` 是同一个值。

    两处各写一份（前端要显示名字，后端要兜住不带 model 的请求，例如 MCP 与 skill），
    换模型时只改一边就会出现"页面上选的是新模型、实际请求打到旧 ID"这种没人看得见
    的错——1.4.2 换 DeepSeek/GLM/Qwen 档位时就是这个形状。
    """
    from backend.llm_summarizer import PROVIDER_DEFAULTS

    for provider, fields in _builtin_providers().items():
        base_url, model = PROVIDER_DEFAULTS[provider]
        assert fields["baseUrl"] == base_url, f"{provider} 接口地址两边不一致"
        assert fields["defaultModel"] == model, (
            f"{provider} 默认模型两边不一致：前端 {fields['defaultModel']} "
            f"≠ 后端 {model}"
        )


def test_link_play_button_previews_in_the_result_slot() -> None:
    """输入框右侧的播放键只在结果区那块位置开预览：停止即销毁播放器，不开第二个。

    1.4.8 之前首页那块「网页预览」常驻在输入区，结果页再出现一个跟随播放，
    同一个视频在页面上出现两次（用户截图指出过）。现在播放器只有结果区这一处，
    想播链接就点这个键；有任务结果时结果区播放器让位，结果落地后预览搬进左栏。
    舞台本身常驻（没视频时是占位），这里钉的是「只有一块视频」的那条链路。
    """
    assert 'id="videoPlayBtn"' in PAGE, "链接输入框里没有播放键"
    assert 'id="previewSection"' in PAGE, "播放键没有对应的预览块"
    assert 'id="previewVideo"' in PAGE
    assert "function openLinkPreview(" in SCRIPT
    assert "function closeLinkPreview(" in SCRIPT
    assert "bindListener('videoPlayBtn', 'click', openLinkPreview);" in SCRIPT
    # 预览块借用结果区的位置：开的时候要把结果区播放器让出来
    body = SCRIPT.split("function openLinkPreview(", 1)[1].split("\n}\n", 1)[0]
    assert "previewMediaWasVisible" in body and "resultMedia.hidden = true" in body
    # 点「开始生成 / 转写」不能把正在播的预览关掉（用户反馈过），结果落地时也让位
    reset_body = SCRIPT.split("function resetTaskView(", 1)[1].split("\n}\n", 1)[0]
    assert "closeLinkPreview" not in reset_body, "开始任务时把正在播的预览关掉了"
    result_body = SCRIPT.split("async function showResult(", 1)[1].split("\n}\n", 1)[0]
    assert "closeLinkPreview" not in result_body, "结果落地时把正在播的预览关掉了"
    apply_body = SCRIPT.split("function applyResultMedia(", 1)[1].split("\n}\n", 1)[0]
    assert "yieldResultMediaToPreview();" in apply_body, "结果播放器没给预览让位"
    # 有结果时预览要挪进左栏：用户要的是「视频在左、字幕在右」，不能把字幕挤到下面
    assert "function mountPreviewIntoResult(" in SCRIPT
    assert "syncPreviewLayout();" in result_body, "结果落地时没把预览搬回左栏"
    assert "syncPreviewLayout();" in reset_body, "开始任务时没把预览退回独立位置"
    # 粘贴链接不再自己解析预览流；输入区的常驻播放器也已经删掉
    assert "scheduleBiliPreview" not in SCRIPT
    assert 'id="biliPreviewPanel"' not in PAGE


def test_history_task_keeps_video_on_the_left_even_before_the_player_loads() -> None:
    """打开历史任务时也要保持「左视频右字幕」，不能先塌成单栏再跳回来。

    用户截图的原话是「点了一个历史任务，布局就变成这样了，我想要它依旧保持左视频
    右字幕」：链接任务打开笔记不偷偷联网，播放器要点「加载并播放」才解析，所以左栏
    先是一块占位。占位也算播放器位置，分栏照旧；只剩音频或用户收起播放器才退回单栏。
    """
    assert 'id="resultMediaEmpty"' in PAGE, "占位播放器没有说明区"
    layout = SCRIPT.split("function setResultLayout(", 1)[1].split("\n}\n", 1)[0]
    assert "is-placeholder" not in layout, "占位播放器又被踢出左栏了，历史任务会塌成单栏"
    assert "is-collapsed" in layout and "is-audio" in layout, "只剩音频 / 收起播放器仍应退回单栏"
    apply_body = SCRIPT.split("function applyResultMedia(", 1)[1].split("\n}\n", 1)[0]
    assert "emptyNote.hidden = false" in apply_body, "占位时没显示「点加载并播放」的说明"
    mount_body = SCRIPT.split("function mountResultBiliPlayer(", 1)[1].split("\n}\n", 1)[0]
    assert "emptyNote.hidden = true" in mount_body, "播放器挂上后说明区没收起"


def test_history_player_placeholder_is_itself_a_play_button() -> None:
    """历史任务左栏的占位要能直接点，并且和头栏按钮是同一个动作：解析 + 从 0 开播。

    占位原来画着播放图标却不是按钮；头栏那个小字按钮则只解析、不替你按播放，文案却说
    「开始播放」。两个入口现在都叫「加载并播放」、都走 loadResultBiliPlayer，不再靠参数
    分叉——只加载不出画面，用户看到的就是点了没反应。
    """
    opening = re.search(r'<button id="resultMediaEmpty"[^>]*>', PAGE)
    assert opening, "结果区占位不是 button，点不动"
    assert "aria-label=" in opening.group(0), "占位播放键没有可读名字"
    assert "加载并播放" in PAGE, "小按钮还叫「加载播放器」，点完却直接开播"
    assert "bindListener('resultMediaLoadBtn', 'click', loadResultBiliPlayer);" in SCRIPT
    assert "bindListener('resultMediaEmpty', 'click', loadResultBiliPlayer);" in SCRIPT, (
        "头栏按钮和占位又各走一套，迟早分叉"
    )
    load = SCRIPT.split("async function loadResultBiliPlayer(", 1)[1].split("\n}\n", 1)[0]
    assert "ensureResultBiliSession()" in load
    assert "seekResultVideo(0)" in load, "加载完不播，用户还得再按一次播放"
    assert "autoplay" not in load, "两个入口又被参数分成了两种行为"
    assert "resultMediaEmpty" in load, "连接中没把占位置灰"
    apply_body = SCRIPT.split("function applyResultMedia(", 1)[1].split("\n}\n", 1)[0]
    assert "emptyNote.disabled = false" in apply_body, "换任务时占位还停在 disabled"
    empty = STYLE.split("\n.result-media-empty {", 1)[1].split("\n}", 1)[0]
    for rule in ("border: 0", "background: transparent", "cursor: pointer"):
        assert rule in empty, f"占位按钮的默认外观没抹干净：缺 {rule}"


def test_preview_playback_follows_the_task_transcript_like_the_result_player() -> None:
    """URL 播放键和任务播放器不能一个跟字幕、一个不跟。

    用户原话：加载历史任务后点播放器上的按钮，字幕会跟着走；点 URL 栏的播放键却不会。
    预览替任务播放器占着左栏时就是同一块位置，timeupdate 必须走同一个 highlightTranscriptAt。
    但输入框里可以换成另一条链接，所以只在 BV 号（分 P 也要对上）一致时才跟，否则
    拿别人的秒数去高亮当前任务的字幕，看着像对的、其实是错的。
    """
    bind = SCRIPT.split("function bindPreviewVideoEvents(", 1)[1].split("\n}\n", 1)[0]
    assert "timeupdate" in bind and "highlightTranscriptAt(" in bind
    assert "previewFollowsTaskTranscript()" in bind, "预览播放没先校验是不是同一条视频"
    assert "bindPreviewVideoEvents();" in SCRIPT, "预览播放器没绑时间轴跟读"
    guard = SCRIPT.split("function previewFollowsTaskTranscript(", 1)[1].split("\n}\n", 1)[0]
    assert "transcriptRows.length" in guard and "previewHasContent()" in guard
    assert "currentSourceUrl || currentTaskSourceUrl" in guard, (
        "任务进行中 currentSourceUrl 还是空的，跟读会一直失效"
    )
    assert "biliVideoId(" in guard and "biliPageNumber(" in guard, "分 P 不同也在跟字幕"
    assert "comparableUrl(" in guard, "短链没有 BV 号时退不回 URL 比较"


def test_live_transcript_streams_segments_while_transcribing() -> None:
    """用户要求「转了多少就展示多少」：轮询到 live_transcript 就增量追加到字幕栏。

    这里钉的是增量合并的三条底线：按 run 号识别新一轮转写（换分 P / 重转要清空）、
    按 i 只追加没见过的段、正文只走 textContent（引擎产出的文本不拼 HTML）。
    """
    assert 'id="previewSubtitleList"' in PAGE, "没有可以流式写入的字幕栏"
    assert ".live-transcript-line" in STYLE, "实时字幕行没有样式"
    for name in (
        "resetLiveTranscript",
        "appendLiveTranscriptRows",
        "renderLiveTranscript",
        "maybeFillTranscriptPanelFromFile",
        "updateLiveTranscript",
    ):
        assert f"function {name}(" in SCRIPT, f"缺少 {name}"

    render = re.search(r"function renderLiveTranscript\(.*?\n\}", SCRIPT, re.S)
    assert render, "没有实时字幕的合并逻辑"
    body = render.group(0)
    assert "live.segments" in body and "nextIndex" in body and "live.run" in body
    assert "resetLiveTranscript()" in body, "换一轮转写没有清空旧字幕"

    append = re.search(r"function appendLiveTranscriptRows\(.*?\n\}", SCRIPT, re.S)
    assert append and "textContent = text" in append.group(0), "字幕正文必须走 textContent"
    assert "innerHTML" not in append.group(0), "引擎产出的字幕不能拼进 HTML"
    assert "transcriptRows.push(" in append.group(0), "实时行没登记进 transcriptRows，播放时无法高亮"
    assert "scrollLiveTranscriptToBottom" in append.group(0)
    assert "previewFollowsTaskTranscript()" in append.group(0), (
        "播放跟随时新字幕仍会滚到底部，正在看的那句会被顶走"
    )
    highlight = re.search(r"function highlightTranscriptAt\(.*?\n\}", SCRIPT, re.S)
    assert highlight and "scrollLiveTranscriptRowIntoView" in highlight.group(0), (
        "高亮行没有滚进视野，字幕不会跟着视频走"
    )

    poll = re.search(r"async function pollTask\(.*?\n\}", SCRIPT, re.S)
    assert poll and "updateLiveTranscript(task)" in poll.group(0), (
        "轮询到转写进度却没有推进实时字幕"
    )


def test_progress_island_labels_the_actual_activity() -> None:
    """用户截图反馈：OCR 正在识别硬字幕，灵动窗却还写「准备音频」。

    第 3 步既可能是准备音频，也可能是识别硬字幕；标题和当前步骤都要读任务里的
    step_name，只有没有实际活动名时才退回流水线固定标签。
    """
    step = re.search(r"function updateStep\(.*?\n\}", SCRIPT, re.S)
    assert step, "找不到 updateStep"
    body = step.group(0)
    assert "rawStepName" in body and "stepName" in body
    assert "stepName || TASK_STEP_LABELS[activeStep - 1]" in body
    assert "TASK_STEP_LABELS[index]" in body, "步骤条里的当前步骤没有跟着实际活动名"
    poll = re.search(r"async function pollTask\(.*?\n\}", SCRIPT, re.S)
    assert poll and "updateStep(task.step, task.step_name)" in poll.group(0), (
        "轮询没有把 step_name 传给灵动窗"
    )
    recent = re.search(r"async function openRecentTask\(.*?\n\}", SCRIPT, re.S)
    assert recent and "updateStep(task.step || 0, task.step_name)" in recent.group(0), (
        "打开历史任务没有把 step_name 传给灵动窗"
    )


def test_manual_hardsub_region_editor_is_wired() -> None:
    """结果页要能框选画面里的字幕区域，并用它重跑一次 OCR。

    这条钉住三件事：按钮和覆盖层真的在页面上、重跑请求带 hardsub_region 且强制
    OCR（不被平台字幕抢走）、默认框与后端字幕带保持一致。
    """
    for element in (
        "adjustHardsubBtn",
        "previewHardsubBtn",
        "hardsubRegionEditor",
        "hardsubRegionBox",
        "hardsubRegionApplyBtn",
        "hardsubRegionCancelBtn",
        "hardsubRegionPlayBtn",
    ):
        assert f'id="{element}"' in PAGE, f"缺少 #{element}"
    for name in (
        "openHardsubRegionEditor",
        "closeHardsubRegionEditor",
        "applyHardsubRegion",
        "reexecuteWithHardsubRegion",
        "videoContentRect",
        "resizeHardsubRegion",
        "updateHardsubRegionButton",
        "hardsubPreviewTargetInfo",
        "hardsubRegionTargetInfo",
        "previewTargetMatchesCurrentTask",
        "hardsubPreviewTaskUrl",
    ):
        assert f"function {name}(" in SCRIPT, f"缺少 {name}"
    assert ".region-box" in STYLE and ".region-handle" in STYLE
    assert "bindListener('adjustHardsubBtn', 'click', openHardsubRegionEditor);" in SCRIPT
    assert "bindListener('previewHardsubBtn', 'click', openHardsubRegionEditor);" in SCRIPT
    preview_section = PAGE.split('id="previewSection"', 1)[1].split("</section>", 1)[0]
    assert 'id="previewHardsubBtn"' in preview_section, (
        "预览头部的选区按钮不能藏在结果区里，还没出结果时也要能看到"
    )
    target_video = re.search(r"function hardsubRegionTargetVideo\(.*?\n\}", SCRIPT, re.S)
    assert target_video and "previewIsInResult()" not in target_video.group(0), (
        "预览阶段也要能把预览画面当成框选目标，不能等结果区接管后才可用"
    )
    assert "videoContentRect(" in SCRIPT and "Math.min(rect.width / viewWidth" in SCRIPT, (
        "object-fit: contain 的黑边没有换算，框选会偏"
    )

    rerun = re.search(r"async function reexecuteWithHardsubRegion\(.*?\n\}", SCRIPT, re.S)
    assert rerun, "没有重跑入口"
    body = rerun.group(0)
    for needle in (
        "previewTargetMatchesCurrentTask(previewTarget)",
        "resumeCurrent: !switchToPreview",
        "retranscribe: true",
        "transcriptOnly: true",
        "ocrHardsub: true",
        "preferSubtitles: false",
        "hardsubRegion: region",
        "biliPages: switchToPreview ? [previewTarget.page] : null",
    ):
        assert needle in body, f"重跑缺少 {needle}"
    assert "resumeCurrent: true" not in body, "换了预览视频仍然恢复旧任务会串稿"
    assert "hardsub_region = overrides.hardsubRegion" in SCRIPT, (
        "请求体没有带上手动框选区域"
    )

    backend = (
        Path(__file__).resolve().parents[1] / "backend" / "hardsub.py"
    ).read_text(encoding="utf-8")
    assert "SUBTITLE_BAND = (0.55, 1.0)" in backend
    assert "y: 0.55" in SCRIPT and "h: 0.45" in SCRIPT, (
        "前端默认框与后端默认字幕带不一致"
    )


def test_link_history_is_rendered_by_the_page_not_the_browser() -> None:
    """浏览器的自动填充气泡不能改宽：Chromium 里封顶 456px 且单行省略，
    长 BV 链接永远只露前三十来个字符。输入框必须有自己的「最近链接」，
    宽度跟输入框对齐、能折行/悬停看全文、逐条可删，同时关掉浏览器那份。
    """
    assert 'id="linkHistoryPanel"' in PAGE, "输入框下面没有自己的历史下拉"
    assert re.search(r'<input type="url" id="videoUrl"[^>]*autocomplete="off"', PAGE), (
        "没关掉浏览器自带的自动填充，会和页面下拉叠成两层"
    )
    for name in (
        "initLinkHistory",
        "renderLinkHistory",
        "handleLinkHistoryKeydown",
        "rememberLink",
        "seedLinkHistoryFromTasks",
    ):
        assert f"function {name}(" in SCRIPT, f"缺少 {name}"
    assert "handleLinkHistoryKeydown(event)" in SCRIPT, "输入框没把 ↑↓ / Esc 交给历史下拉"
    assert "rememberLink(request.videoUrl);" in SCRIPT and "seedLinkHistoryFromTasks(tasks);" in SCRIPT, (
        "提交成功与历史任务都没回填最近链接"
    )
    assert "addEventListener('paste'" in SCRIPT and "rememberLink(text)" in SCRIPT, (
        "粘贴进输入框的链接没记进历史，浏览器自动填充关了之后新用户会看到空列表"
    )
    assert ".url-history" in STYLE and "url-history-delete" in SCRIPT
    assert "data-history-delete" in SCRIPT and "data-history-index" in SCRIPT


def test_link_preview_puts_subtitles_on_the_right_without_resizing_the_video() -> None:
    """预览区是「左边视频、右边字幕栏」，分栏比例固定（默认 62%，可拖），字幕栏默认展开。

    用户的原话是「展开在右边的字幕，视频尺寸也不变」。第一版按视频宽高比算左栏宽度，
    竖屏视频（882×1920）只剩 17%，右栏字幕被撑到 82%，两个视频占比差得太远；
    现在改成固定比例：竖屏在左栏里居中留黑边，开合字幕与换视频都不再改变分栏。
    """
    assert 'id="previewSubtitlePanel"' in PAGE, "预览右侧没有字幕栏"
    assert 'id="previewSubtitleToggle"' in PAGE, "字幕栏没有开合开关"
    assert 'id="previewSplitter"' in PAGE, "视频与字幕之间没有可拖的隔断"
    section = PAGE.split('id="previewSection"', 1)[1].split("</section>", 1)[0]
    assert "link-preview-stage" in section, "预览没有左右两栏的舞台"
    assert "is-subtitles-collapsed" not in section, "字幕栏默认必须是展开的"
    assert 'aria-expanded="true"' in section, "字幕开关的初始状态不是展开"
    for name in ("applyPreviewSplit", "initPreviewSplitter", "setPreviewSubtitlesExpanded"):
        assert f"function {name}(" in SCRIPT, f"缺少 {name}"
    for name in ("PREVIEW_SPLIT_MIN", "PREVIEW_SPLIT_MAX", "PREVIEW_SPLIT_DEFAULT"):
        assert name in SCRIPT, f"缺少常数 {name}"
    # 分栏比例要记住：拖过之后再打开还是那个宽度
    assert "prefs.ui.preview_split" in SCRIPT, "预览分栏比例没存进偏好"
    # 收起字幕时左栏比例不变：视频尺寸不能因为开合字幕跟着跳
    collapsed = STYLE.split(".link-preview.is-subtitles-collapsed .link-preview-stage {", 1)[1].split("}", 1)[0]
    assert "var(--preview-split" in collapsed, "收起字幕时左栏比例被改掉了，视频会跟着变宽"
    # 搬进结果区左栏后，右栏本来就是字幕/笔记：预览自带的字幕栏和隔断一起收起来
    assert ".result-body.is-split > .link-preview .link-preview-splitter" in STYLE
    assert ".result-body.is-split > .link-preview .link-preview-subtitles" in STYLE
    # 没有画面时舞台不消失，只是把视频换成占位；「停止」没东西可停就先不露
    # （解析中能取消、解析失败能收回舞台，这两种要留着）
    assert '.link-preview.is-empty:not(.is-busy):not(.is-error) #previewCloseBtn { display: none; }' in STYLE


def test_link_preview_stage_is_there_before_any_video_is_played() -> None:
    """预览舞台一开始就在：视频没加载时显示用法提示，字幕栏也照常摆着。

    用户的原话是「视频播放器控件和字幕栏控件一开始就展示，即使没有内容」——
    布局不跳，链接解析出来直接把画面填进同一个位置。只有「结果区已经占着屏幕」
    且这里没有视频时才让位（is-idle）；任务进行中照常留着，否则任务一跑就空一屏
    （用户截图反馈过「执行任务中，视频和字幕被隐藏了」）。
    """
    opening = re.search(r'<section id="previewSection"[^>]*>', PAGE)
    assert opening, "页面里没有预览舞台"
    assert "hidden" not in opening.group(0), "预览块初始就是隐藏的，控件没露出来"
    assert "is-empty" in opening.group(0), "初始 HTML 没标出「还没有视频」"
    section = PAGE.split('id="previewSection"', 1)[1].split("</section>", 1)[0]
    assert 'id="previewEmpty"' in section, "没有视频时缺占位提示"
    assert 'id="previewVideo"' in section and "hidden" in section.split('id="previewVideo"', 1)[1].split(">", 1)[0]
    assert 'id="previewSubtitlePanel"' in section, "字幕栏没跟着一起露出来"
    for name in ("previewHasContent", "syncPreviewIdle", "setPreviewStageFlags"):
        assert f"function {name}(" in SCRIPT, f"缺少 {name}"
    close = SCRIPT.split("function closeLinkPreview(", 1)[1].split("\n}\n", 1)[0]
    assert "section.hidden = true" not in close, "点停止把整块舞台藏了，控件应该留着"
    # 空舞台只在「结果区已占屏」时让位；任务进行中不许藏（否则页面空一屏）
    assert ".link-preview.is-idle { display: none; }" in STYLE
    assert "const resultVisible = !byId('resultArea').hidden;" in SCRIPT
    assert "isTaskActive || !byId('resultArea').hidden" not in SCRIPT, "任务在跑又把舞台藏了"
    # Esc / 点时间轴只停正在播的那条，不能把空的舞台也关掉
    assert "if (previewHasContent()) closeLinkPreview" in SCRIPT


def test_empty_preview_stage_is_a_play_button_for_the_url_field() -> None:
    """空舞台里那个大三角要能直接点，效果等于输入框右侧的播放键。

    用户原话是「这个按钮能直接点，播放 url 栏的东西吗？相当于点击原本 url 栏的播放按钮」：
    占位里画着播放三角，不能点就是在逼人去够输入框角落里的小键。两块入口必须走同一个
    openLinkPreview，各写一套播放逻辑迟早分叉；而它一直露着，所以没链接时要先把人
    引回输入框，而不是回一句「只支持 B 站链接」。
    """
    opening = re.search(r'<button id="previewEmpty"[^>]*>', PAGE)
    assert opening, "空舞台的占位不是 button，键盘和鼠标都点不动"
    assert "aria-label=" in opening.group(0), "大播放键没有可读名字"
    assert "bindListener('previewEmpty', 'click', playLinkPreviewFromStage);" in SCRIPT
    stage = SCRIPT.split("function playLinkPreviewFromStage(", 1)[1].split("\n}\n", 1)[0]
    assert "openLinkPreview();" in stage, "大播放键没走输入框播放键那条路"
    assert "videoUrl" in stage and "focus()" in stage, "输入框空着时没把光标送回去"
    assert "sourceType" in stage, "本地文件 / 字幕来源下点它没有引导"
    # button 的默认外观必须抹掉，否则占位会变成一块灰底按钮
    empty = STYLE.split("\n.link-preview-empty {", 1)[1].split("\n}", 1)[0]
    for rule in ("border: 0", "background: transparent", "cursor: pointer"):
        assert rule in empty, f"占位按钮的默认外观没抹干净：缺 {rule}"


def test_every_global_preference_survives_a_reload() -> None:
    """``GLOBAL_PREF_KEYS`` 是 ``mergePrefs`` 的放行名单：漏一个键，界面上勾完刷新就回默认。

    「识别画面硬字幕」就是这么丢的——值确实写进了 localStorage，读回来时被这份名单
    筛掉，于是刷新后既没勾上，启动时那次回写还把存档里的 true 顺手覆盖成 false。
    新增全局偏好时这张名单和 ``defaultPrefs().global`` 必须同时长，用源码结构钉住。
    """
    allowed = set(
        re.findall(
            r"'([a-z_]+)'",
            SCRIPT.split("const GLOBAL_PREF_KEYS = [", 1)[1].split("];", 1)[0],
        )
    )
    defaults = SCRIPT.split("        global: {", 1)[1].split("\n        },", 1)[0]
    declared = set(re.findall(r"\n            ([a-z_]+):", defaults))
    assert declared, "没解析到 defaultPrefs().global"
    assert declared <= allowed, f"这些偏好刷新后会被丢掉：{sorted(declared - allowed)}"


def test_recognition_pipeline_strip_follows_every_switch() -> None:
    """识别设置顶部那条流水线要每一步都有自己的状态。

    用户拿它当「这次到底走哪条路」的说明：第一版只有第 1 步会跟着
    「使用平台原生字幕」变灰，「识别画面硬字幕」勾来勾去那一步纹丝不动，
    看着像没生效。四步各挂一个来源（两个开关 + 兜底 + 输出类型），
    少接一处就又退回同一种误导。
    """
    for element_id in (
        "pipelineSubtitleIndex", "pipelineSubtitleStep",
        "pipelineHardsubIndex", "pipelineHardsubStep",
        "pipelineAsrIndex", "pipelineAsrStep",
        "pipelineNoteIndex", "pipelineNoteStep",
    ):
        assert f'id="{element_id}"' in PAGE, f"流水线没有 {element_id}，这一步不会跟着开关变"
        assert f"'{element_id}'" in SCRIPT, f"{element_id} 没接到状态函数上"
    body = SCRIPT.split("function applyPipelineHints(", 1)[1].split("\n}\n", 1)[0]
    for source in ("preferSubtitles", "ocrHardsub", "isTranscriptMode()"):
        assert source in body, f"applyPipelineHints 没读 {source}"
    # 两种弱化分开：完全不走的那级用 is-off，只是退居兜底的用更轻的 is-standby
    assert ".pipeline-note .is-off" in STYLE and ".pipeline-note .is-standby" in STYLE
