const API_BASE = '/api';
const POLL_DELAY_MS = 2000;
const POLL_TIMEOUT_MS = 12000;
const MAX_POLL_ERRORS = 5;
const CUSTOM_MODEL_ID = '__custom__';
// 档案下拉里自定义档案的取值前缀（内置 Provider 直接用 provider 名）。
const CUSTOM_PROFILE_PREFIX = 'custom:';
// 所有偏好集中在一个命名空间对象里写入，"浏览器存储中没有任何密钥"因此是
// 单个函数（persistPrefs）的性质，而不是 13 个散装键的逐处审查结果。
const PREFS_KEY = 'vtn_prefs';
const PREFS_SCHEMA = 2;
const PREFS_DEBOUNCE_MS = 250;
// 输入框的「最近链接」下拉最多记多少条：提交成功或粘贴进来的链接，由持久化偏好统一落盘。
const LINK_HISTORY_LIMIT = 12;
// 旧版本每个设置一个散装键，仅用于一次性迁移，读取后立即删除。
const LEGACY_PREFERENCE_KEYS = [
    'llm_provider',
    'llm_model_id',
    'llm_model',
    'custom_base_url',
    'custom_model_name',
    'whisper_model',
    'screenshot_interval',
    'include_screenshots',
    'ocr_hardsub',
    'use_gpu',
    'summary_style',
    'processing_mode',
    'reasoning_effort',
    'theme'
];
const LEGACY_WHISPER_CONFIRM_PREFIX = 'whisper_confirm_';
// 字段名命中即拒绝写入浏览器存储（API Key 只允许待在当前页面内存中）。
const SECRET_FIELD_PATTERN = /key|token|secret|sessdata|jct|buvid|authorization|cookie/i;
const LEGACY_SENSITIVE_KEYS = [
    'custom_api_key',
    'bili_sessdata',
    'bili_jct',
    'bili_buvid3',
    'deepseek_api_key',
    'openai_api_key',
    'qwen_api_key',
    'zhipu_api_key',
    'moonshot_api_key',
    'save_api_key',
    'llm_api_key'
];

const PROVIDER_CONFIG = {
    deepseek: {
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
        defaultModel: 'deepseek-flash',
        models: [
            ['deepseek-flash', 'DeepSeek V4.1 Flash'],
            ['deepseek-v4-pro', 'DeepSeek V4 Pro'],
            // 旧名仍可调用（官方已把它并到 V4.1-Flash 并按 Flash 计价），留着是为了
            // 不砸掉已存过这个 ID 的档案：下拉里找不到值会跳去「手动输入」并清空输入框
            ['deepseek-v4-flash', 'DeepSeek V4 Flash（旧名 · 已并入 V4.1）']
        ]
    },
    openai: {
        name: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        defaultModel: 'gpt-5.6-terra',
        models: [
            ['gpt-5.6-sol', 'GPT-5.6 Sol'],
            ['gpt-5.6-terra', 'GPT-5.6 Terra'],
            ['gpt-5.6-luna', 'GPT-5.6 Luna']
        ]
    },
    glm: {
        name: '智谱 GLM',
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        defaultModel: 'glm-4.7-flash',
        models: [
            ['glm-5.3', 'GLM-5.3'],
            ['glm-5.2', 'GLM-5.2'],
            ['glm-4.7-flash', 'GLM-4.7-Flash（免费）'],
            ['glm-4.5-flash', 'GLM-4.5-Flash（已下线 · 自动转 4.7）']
        ]
    },
    qwen: {
        name: '通义千问',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        defaultModel: 'qwen3.7-plus',
        models: [
            ['qwen3.8-max', 'Qwen3.8 Max'],
            ['qwen3.7-plus', 'Qwen3.7 Plus'],
            ['qwen3.8-flash', 'Qwen3.8 Flash'],
            ['qwen3.7-max', 'Qwen3.7 Max（旧版）'],
            ['qwen3.7-flash', 'Qwen3.7 Flash（旧版）']
        ]
    },
    moonshot: {
        name: '月之暗面 Kimi',
        baseUrl: 'https://api.moonshot.cn/v1',
        defaultModel: 'kimi-k3',
        models: [
            ['kimi-k3', 'Kimi K3'],
            ['kimi-k2.6', 'Kimi K2.6'],
            ['kimi-k2.7-code-highspeed', 'Kimi K2.7 Code Highspeed']
        ]
    },
    custom: {
        name: '自定义接口',
        baseUrl: '',
        defaultModel: CUSTOM_MODEL_ID,
        models: []
    }
};

const LEGACY_PROVIDER_MAP = {
    deepseek: 'deepseek',
    openai: 'openai',
    openai_gpt4: 'openai',
    openai_gpt35: 'openai',
    qwen: 'qwen',
    glm: 'glm',
    moonshot: 'moonshot',
    custom: 'custom'
};

let currentTaskId = null;
// 上传上限以本机后端 /api/health 下发为准；后端未就绪时按这个回退（与后端默认值一致）
const DEFAULT_MAX_UPLOAD_MB = 2048;
const DEFAULT_MAX_SUBTITLE_MB = 20;
let maxUploadBytes = DEFAULT_MAX_UPLOAD_MB * 1024 * 1024;
let maxUploadLabel = `${DEFAULT_MAX_UPLOAD_MB / 1024} GB`;
// 字幕导入的上限同样只由 /api/health 下发（跟媒体上限不是一个数）
let maxSubtitleBytes = DEFAULT_MAX_SUBTITLE_MB * 1024 * 1024;
let maxSubtitleLabel = `${DEFAULT_MAX_SUBTITLE_MB} MB`;
const MEDIA_ACCEPT = 'video/*,audio/*';
const SUBTITLE_ACCEPT = '.srt,.vtt';
const SUBTITLE_NAME_RE = /\.(srt|vtt)$/i;
// 结果区分栏比例（左栏占结果区宽度的百分比）：拖到太窄两边都会难读，所以夹在中间一段
const RESULT_SPLIT_MIN = 26;
const RESULT_SPLIT_MAX = 74;
const RESULT_SPLIT_DEFAULT = 52;
// 预览区分栏比例（左边视频占预览宽度的百分比）。这一栏不随视频宽高比变：
// 竖屏就在左边居中留黑边，占比稳定，右栏字幕宽度也稳定。
const PREVIEW_SPLIT_MIN = 34;
const PREVIEW_SPLIT_MAX = 78;
const PREVIEW_SPLIT_DEFAULT = 62;
let currentMarkdown = '';
let currentHtml = '';
// 后端下发的下载名（含视频标题与 B 站分 P 名），空串时回退成时间戳名
let currentDownloadName = '';
let pollTimer = null;
let pollErrorCount = 0;
let isSubmitting = false;
let isTaskActive = false;
let isDownloading = false;
let isCancelling = false;
// 结果区当前展示的是字幕稿还是笔记：标题、按钮文案与进度步数都跟着它走
let isTranscriptTask = false;
let elapsedTimer = null;
let elapsedBaseSeconds = 0;
let elapsedSyncedAt = 0;
let prefs = defaultPrefs();
let persistTimer = null;
let persistJob = null;

document.addEventListener('DOMContentLoaded', () => {
    window.__videoToNoReady = false;
    // 每一步单独容错：即使浏览器里残留旧版缓存的 HTML（元素缺失），
    // 也只影响对应功能，不会让整页按钮全部失效。
    safeStep(removeLegacySecrets, '清理旧数据');
    safeStep(initPreferences, '读取偏好设置');
    safeStep(bindEvents, '绑定页面事件');
    safeStep(toggleSourceType, '初始化来源切换');
    safeStep(applyMcpAccess, '初始化 MCP 接入信息');
    loadAppVersion();
    refreshBiliSavedState();
    loadRecentTasks(true);
    // 启动自检更新：晚几秒再发，别跟首屏请求抢路；失败静默，托盘里有手动入口
    window.setTimeout(runStartupUpdateCheck, 2500);
    window.__videoToNoReady = true;
});

function safeStep(action, label) {
    try {
        action();
    } catch (error) {
        console.error(`[VideoToNo] ${label} 初始化失败：`, error);
    }
}

async function loadAppVersion() {
    try {
        const response = await fetch(`${API_BASE}/health`, { cache: 'no-store' });
        const data = await readResponse(response, '读取版本失败');
        if (data.version) {
            // 端口跟着版本一起露出来：本机同时跑着两个实例、或用户开的是上一个实例
            // 留下的地址时，这是唯一能一眼对上的东西
            const port = window.location.port ? ` · 端口 ${window.location.port}` : '';
            byId('appVersion').textContent = `v${data.version}${port}`;
        }
        applyUploadLimit(data.max_upload_mb, data.max_subtitle_mb);
        applyMcpAccess(data.dependencies?.mcp_sse);
    } catch {
        // 保留 HTML 中的构建版本，服务短暂未就绪不影响页面使用。
        applyUploadLimit(null, null);
    }
}

function mcpSseUrl() {
    return `${location.origin}/mcp/sse`;
}

function mcpJsonConfig() {
    return JSON.stringify(
        { mcpServers: { "video-to-note": { type: "sse", url: mcpSseUrl() } } },
        null,
        2
    );
}

// 只有后端明确说 mcp 没挂上才提示"连不通"；老后端没这个字段时按可用显示。
function applyMcpAccess(mcpSse) {
    const url = byId('mcpSseUrl');
    if (url) url.textContent = mcpSseUrl();
    const unavailable = byId('mcpUnavailable');
    if (unavailable) unavailable.hidden = mcpSse !== false;
    // 芯片要等后端确认 MCP 真挂上了才出现，否则等于承诺一个连不通的地址
    const chip = byId('mcpStatusChip');
    if (chip) chip.hidden = mcpSse !== true;
}

function revealMcpAccess() {
    openSettingsModal('mcp');
    const copyButton = byId('copyMcpUrlBtn');
    if (copyButton) copyButton.focus();
}

async function copyTextToClipboard(text, successLabel) {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
        } else {
            copyTextFallback(text);
        }
        showToast(successLabel, 'success');
    } catch {
        try {
            copyTextFallback(text);
            showToast(successLabel, 'success');
        } catch (error) {
            showToast(`复制失败：${error.message}`, 'error');
        }
    }
}

function applyUploadLimit(maxUploadMb, maxSubtitleMb) {
    const mb = Number(maxUploadMb) > 0 ? Math.floor(Number(maxUploadMb)) : DEFAULT_MAX_UPLOAD_MB;
    maxUploadBytes = mb * 1024 * 1024;
    maxUploadLabel = mb >= 1024 && mb % 1024 === 0 ? `${mb / 1024} GB` : `${mb} MB`;
    const subtitleMb = Number(maxSubtitleMb) > 0
        ? Math.floor(Number(maxSubtitleMb))
        : DEFAULT_MAX_SUBTITLE_MB;
    maxSubtitleBytes = subtitleMb * 1024 * 1024;
    maxSubtitleLabel = `${subtitleMb} MB`;
}

function bindEvents() {
    bindListener('resetConfigBtn', 'click', resetPreferences);
    bindListener('submitBtn', 'click', () => startSummary());
    bindListener('retryBtn', 'click', () => startSummary({ resumeCurrent: true }));
    bindListener('restartBtn', 'click', () => startSummary({ forceRestart: true }));
    // 字幕稿跑完后这个按钮的含义是"改用大模型出笔记"：先把输出类型切回笔记再提交
    bindListener('regenerateBtn', 'click', () => startSummary({
        resumeCurrent: true, outputMode: 'note'
    }));
    document.querySelectorAll('input[name="outputMode"]').forEach((input) => {
        input.addEventListener('change', handleOutputModeChange);
    });
    bindListener('cancelTaskBtn', 'click', cancelCurrentTask);
    bindListener('downloadMdBtn', 'click', downloadSummary);
    bindListener('copyNoteBtn', 'click', copyFullNote);
    bindListener('adjustHardsubBtn', 'click', openHardsubRegionEditor);
    bindListener('previewHardsubBtn', 'click', openHardsubRegionEditor);
    bindListener('hardsubRegionCancelBtn', 'click', closeHardsubRegionEditor);
    bindListener('hardsubRegionApplyBtn', 'click', applyHardsubRegion);
    bindListener('hardsubRegionPlayBtn', 'click', () => {
        if (!activeRegionVideo) return;
        if (activeRegionVideo.paused) {
            activeRegionVideo.play().catch(() => {});
        } else {
            activeRegionVideo.pause();
        }
        updateHardsubRegionPlayLabel();
    });
    const regionBox = byId('hardsubRegionBox');
    if (regionBox) {
        regionBox.addEventListener('pointerdown', onHardsubRegionPointerDown);
    }
    window.addEventListener('pointermove', onHardsubRegionPointerMove);
    window.addEventListener('pointerup', onHardsubRegionPointerUp);
    window.addEventListener('pointercancel', onHardsubRegionPointerUp);
    ['previewVideo', 'resultVideo'].forEach((id) => {
        const video = byId(id);
        if (video) video.addEventListener('loadedmetadata', updateHardsubRegionButton);
    });
    // 时间轴用事件委托：正文每次重渲染都换一批节点，逐个绑监听会漏掉新的那些
    bindListener('markdownContent', 'click', onMarkdownContentClick);
    bindListener('resultMediaToggle', 'click', () => {
        const panel = byId('resultMediaPanel');
        setResultMediaCollapsed(!panel.classList.contains('is-collapsed'));
    });
    // 占位态的两个入口（头栏「加载并播放」与左栏整块占位）是同一个动作：解析 + 从 0 开播
    bindListener('resultMediaLoadBtn', 'click', loadResultBiliPlayer);
    bindListener('resultMediaEmpty', 'click', loadResultBiliPlayer);
    // 链接输入框里的播放键：在结果区那块的预览区里播，不开弹窗
    bindListener('videoPlayBtn', 'click', openLinkPreview);
    // 空舞台整块也是播放键：跟上面那个同一条路，不用去够输入框角落里的小键
    bindListener('previewEmpty', 'click', playLinkPreviewFromStage);
    bindListener('previewCloseBtn', 'click', () => closeLinkPreview());
    // 字幕栏默认展开；收起只是右栏不占位，左边视频那栏的比例不动，尺寸不跳
    bindListener('previewSubtitleToggle', 'click', () => {
        const section = byId('previewSection');
        if (!section) return;
        setPreviewSubtitlesExpanded(section.classList.contains('is-subtitles-collapsed'));
    });
    bindListener('previewLoginBtn', 'click', () => {
        closeLinkPreview();
        openSettingsModal('bili');
        startBiliLogin();
    });
    // 实时字幕默认跟到最新一行；用户往上翻看旧字幕时先别抢滚动位置。
    // 程序自己滚（跟最新 / 跟播放位置）不算用户操作，否则播放跟读会把 follows 关掉。
    const liveSubtitleList = byId('previewSubtitleList');
    if (liveSubtitleList) {
        liveSubtitleList.addEventListener('scroll', () => {
            if (Date.now() - liveTranscriptState.programmaticScrollAt < 150) return;
            const gap = liveSubtitleList.scrollHeight
                - liveSubtitleList.scrollTop
                - liveSubtitleList.clientHeight;
            liveTranscriptState.follows = gap < 48;
            liveTranscriptState.manualScrollUntil = Date.now() + 8000;
        });
    }
    bindListener('previewPage', 'change', () => {
        if (!previewUrl) return;
        resolvePreview(previewUrl, Number(byId('previewPage').value) || 1);
    });
    updateVideoPlayButton();
    initResultSplitter();
    initPreviewSplitter();
    setTaskIslandExpanded(false);
    bindListener('taskIslandToggle', 'click', () => setTaskIslandExpanded(!taskIslandExpanded));
    bindListener('recentTasksToggle', 'click', () => setRecentTasksOpen(!recentTasksOpen));
    bindListener('recentTasksCloseBtn', 'click', () => setRecentTasksOpen(false));
    document.addEventListener('keydown', closeOverlaysOnEscape);
    document.addEventListener('pointerdown', closeRecentTasksOnOutsideClick);
    window.addEventListener('resize', () => {
        if (recentTasksOpen) positionRecentTasksPanel();
    });
    bindResultVideoEvents();
    bindPreviewVideoEvents();
    bindListener('showTranscriptTimeline', 'change', handleTranscriptTimelineChange);
    bindListener('formatSelect', 'change', toggleImageLayout);
    bindListener('refreshRecentTasksBtn', 'click', () => loadRecentTasks());
    const recentTaskList = byId('recentTaskList');
    if (recentTaskList) {
        recentTaskList.addEventListener('click', (event) => {
            const deleteButton = event.target.closest('[data-delete-task-id]');
            if (deleteButton) {
                deleteStoppedTask(deleteButton.dataset.deleteTaskId);
                return;
            }
            const button = event.target.closest('[data-task-id]');
            if (button) {
                setRecentTasksOpen(false);
                openRecentTask(button.dataset.taskId);
            }
        });
    }
    bindListener('llmProfile', 'change', handleProfileChange);
    bindListener('llmProfile', 'change', updateRenameVisibility);
    bindListener('renameProfileBtn', 'click', handleProfileRenameClick);
    bindListener('llmModel', 'change', handleModelChange);
    bindListener('llmTestBtn', 'click', testLlmConnection);
    bindListener('diagBtn', 'click', runDiagnostics);
    bindListener('updateAcceptBtn', 'click', acceptUpdateOffer);
    bindListener('updateIgnoreBtn', 'click', ignoreUpdateOffer);
    bindListener('updateCancelBtn', 'click', dismissUpdateOffer);
    bindListener('asrAdviceParaformerBtn', 'click', () => chooseAsrAdviceModel('paraformer-zh'));
    bindListener('asrAdviceBelleBtn', 'click', () => chooseAsrAdviceModel('belle-turbo-zh'));
    bindListener('asrAdviceContinueBtn', 'click', dismissAsrModelAdvice);
    bindListener('asrAdviceCloseBtn', 'click', closeAsrAdviceAndCancel);
    bindListener('saveKeyBtn', 'click', saveApiKey);
    bindListener('clearKeyBtn', 'click', clearSavedKey);
    bindListener('customProfileAddBtn', 'click', addCustomProfile);
    bindListener('customProfileDeleteBtn', 'click', deleteCustomProfile);
    bindListener('manualModelBtn', 'click', manualImportWhisperModel);
    bindListener('modelManualBtn', 'click', openModelImportFromDialog);
    bindListener('modelManualResumeBtn', 'click', resumeAfterManualImport);
    bindListener('modelAutoBtn', 'click', startAutoModelDownload);
    bindListener('modelCancelBtn', 'click', cancelModelDownloadDialog);
    bindListener('whisperModel', 'change', showUncachedModelHint);
    bindListener('copyMcpUrlBtn', 'click', () => copyTextToClipboard(mcpSseUrl(), 'MCP 地址已复制'));
    bindListener('copyMcpConfigBtn', 'click', () =>
        copyTextToClipboard(mcpJsonConfig(), 'MCP 配置已复制，到客户端粘贴导入即可'));
    bindListener('mcpStatusChip', 'click', revealMcpAccess);
    bindListener('sourceType', 'change', () => {
        toggleSourceType();
        resetSubmitLabel();
        updateVideoPlayButton();
    });
    bindPreferenceAutoSave();
    const videoUrl = byId('videoUrl');
    if (videoUrl) {
        videoUrl.addEventListener('input', () => {
            resetSubmitLabel();
            window.clearTimeout(biliHintDebounce);
            biliHintDebounce = window.setTimeout(() => updateBiliHint(), 300);
            scheduleBiliPagesPreview();
            updateVideoPlayButton();
            refreshLinkHistory();
        });
        videoUrl.addEventListener('keydown', (event) => {
            // ↑↓/Esc 归历史下拉；Enter 只在明确选中某条时填入，其余情况照旧直接提交
            if (handleLinkHistoryKeydown(event)) return;
            if (event.key === 'Enter' && !event.isComposing) {
                closeLinkHistory();
                startSummary();
            }
        });
    }
    initLinkHistory();
    bindListener('biliHintScanBtn', 'click', startBiliLogin);
    bindListener('biliHintManualBtn', 'click', revealBiliCredentials);
    bindListener('douyinLoginBtn', 'click', startDouyinLogin);
    bindListener('biliHintDismissBtn', 'click', dismissBiliHint);
    bindListener('biliPagesAllBtn', 'click', () => setBiliPagesSelection('all'));
    bindListener('biliPagesNoneBtn', 'click', () => setBiliPagesSelection('none'));
    bindListener('biliPagesInvertBtn', 'click', () => setBiliPagesSelection('invert'));
    initBiliLogin();
    bindListener('includeScreenshots', 'change', toggleScreenshotSettings);
    bindListener('localFile', 'change', () => {
        resetSubmitLabel();
    });
    initThemeControl();
    initSettingsModal();
    initBiliLibrary();
    window.addEventListener('beforeunload', () => {
        stopPolling();
        stopElapsedTimer();
        stopDouyinLoginPolling();
        stopManualImportPolling();
    });
}

function bindListener(id, event, handler) {
    const element = byId(id);
    if (element) {
        element.addEventListener(event, handler);
    } else {
        console.warn(`[VideoToNo] 页面缺少元素 #${id}，已跳过对应事件绑定`);
    }
}

function byId(id) {
    return document.getElementById(id);
}

const TASK_STATUS_LABELS = {
    uploaded: '待处理',
    pending: '准备中',
    queued: '排队中',
    processing: '处理中',
    cancelling: '取消中',
    completed: '已完成',
    failed: '失败',
    cancelled: '已取消'
};

// 已结束 + 尚未开始处理的任务可以直接删；运行中的任务（queued/processing）只能先取消
const DELETABLE_TASK_STATUSES = ['failed', 'cancelled', 'uploaded', 'pending'];

// 后端给的 elapsed_seconds 从提交起算（含排队），未结束的任务本地继续按秒推进，
// 不必为此多打一轮 /api/tasks
const LIVE_TASK_STATUSES = ['pending', 'queued', 'processing', 'cancelling'];
// 上传后一直没提交的任务：elapsed 同样从创建起算，显示出来只是个虚构的数字，不如不提
const NO_ELAPSED_TASK_STATUSES = ['uploaded'];
let recentTaskRows = new Map();
let recentTasksSyncedAt = 0;
let recentTasksElapsedTimer = null;

// 转录来源 → 人能读懂的流程名。刻意区分「平台自动字幕」与「B 站 AI 字幕」：
// 前者是平台给的轨道，后者其实是 B 站服务端跑好的语音识别结果。
const TRANSCRIPT_SOURCE_LABELS = {
    platform_subtitle: '平台字幕',
    platform_auto_caption: '平台自动字幕',
    bilibili_ai_subtitle: 'B站AI字幕',
    bilibili_multi_page: 'B站分P合并',
    hardsub_ocr: '画面OCR',
    faster_whisper: '语音转写',
    paraformer: '语音转写',
    subtitle_import: '导入字幕'
};

function transcriptSourceLabel(source) {
    if (!source) return '';
    return TRANSCRIPT_SOURCE_LABELS[source] || '';
}

function recentTaskMetaText(task, nowSeconds) {
    const created = formatTaskDate(task.created_at);
    const source = task.status === 'completed' ? transcriptSourceLabel(task.transcript_source) : '';
    if (NO_ELAPSED_TASK_STATUSES.includes(task.status)) {
        return [created, source].filter(Boolean).join(' · ');
    }
    const live = LIVE_TASK_STATUSES.includes(task.status);
    const base = Number(task.elapsed_seconds) || 0;
    const elapsed = formatElapsedCompact(live ? base + Math.max(0, nowSeconds - recentTasksSyncedAt) : base);
    return [
        created,
        elapsed ? `${live ? '已用时' : '共耗时'} ${elapsed}` : '',
        source
    ].filter(Boolean).join(' · ');
}

function armRecentTasksElapsedTicker() {
    const hasLive = Array.from(recentTaskRows.values()).some(
        (row) => LIVE_TASK_STATUSES.includes(row.task.status)
    );
    if (!hasLive) {
        if (recentTasksElapsedTimer !== null) window.clearInterval(recentTasksElapsedTimer);
        recentTasksElapsedTimer = null;
        return;
    }
    if (recentTasksElapsedTimer !== null) return;
    recentTasksElapsedTimer = window.setInterval(() => {
        const now = Date.now() / 1000;
        recentTaskRows.forEach((row) => {
            row.meta.textContent = recentTaskMetaText(row.task, now);
        });
    }, 1000);
}

async function loadRecentTasks(silent = false) {
    const refreshButton = byId('refreshRecentTasksBtn');
    refreshButton.disabled = true;
    try {
        const response = await fetch(`${API_BASE}/tasks`, { cache: 'no-store' });
        const data = await readResponse(response, '读取最近任务失败');
        renderRecentTasks(Array.isArray(data.tasks) ? data.tasks : []);
    } catch (error) {
        if (!silent) showToast(error.message, 'error');
    } finally {
        refreshButton.disabled = false;
    }
}

// 历史任务面板：页头按钮开合，点空白 / Esc 收起。面板本身固定定位，
// 首页正文不再为那一长列任务让出高度。
let recentTasksOpen = false;

function setRecentTasksOpen(open) {
    recentTasksOpen = Boolean(open);
    const panel = byId('recentTasksPanel');
    const toggle = byId('recentTasksToggle');
    if (panel) panel.hidden = !recentTasksOpen;
    if (toggle) toggle.setAttribute('aria-expanded', String(recentTasksOpen));
    if (recentTasksOpen) {
        positionRecentTasksPanel();
        // 每次打开都重新取一次：后台可能刚跑完一条任务，列表和数量都过时了
        loadRecentTasks(true);
    }
}

// 面板跟着「历史」按钮走：宽度变化、页面变宽（结果区开分栏）后仍然对齐在同一列，
// 不用在 CSS 里猜 1180 / 1560 两个宽度。
function positionRecentTasksPanel() {
    const panel = byId('recentTasksPanel');
    const toggle = byId('recentTasksToggle');
    if (!panel || !toggle) return;
    if (window.innerWidth <= 680) {
        panel.style.top = '';
        panel.style.right = '';
        return;
    }
    const rect = toggle.getBoundingClientRect();
    panel.style.top = `${Math.round(rect.bottom + 8)}px`;
    panel.style.right = `${Math.max(12, Math.round(window.innerWidth - rect.right))}px`;
}

function updateRecentTasksBadge(tasks) {
    const count = tasks.length;
    const badge = byId('recentTasksCount');
    if (badge) {
        badge.textContent = String(count);
        badge.hidden = count === 0;
    }
    const toggle = byId('recentTasksToggle');
    if (toggle) {
        toggle.title = count ? `查看历史任务（${count}）` : '查看历史任务';
        // 按钮只剩一个图标，数量必须进无障碍名字，否则读屏只听到「历史」
        toggle.setAttribute('aria-label', toggle.title);
    }
    const empty = byId('recentTasksEmpty');
    if (empty) empty.hidden = count > 0;
}

function closeRecentTasksOnOutsideClick(event) {
    if (!recentTasksOpen) return;
    const panel = byId('recentTasksPanel');
    const toggle = byId('recentTasksToggle');
    if (panel && panel.contains(event.target)) return;
    if (toggle && toggle.contains(event.target)) return;
    setRecentTasksOpen(false);
}

function closeOverlaysOnEscape(event) {
    if (event.key !== 'Escape') return;
    if (previewHasContent()) {
        closeLinkPreview();
        return;
    }
    if (recentTasksOpen) {
        setRecentTasksOpen(false);
        return;
    }
    if (taskIslandExpanded) setTaskIslandExpanded(false);
}

function renderRecentTasks(tasks) {
    const list = byId('recentTaskList');
    list.replaceChildren();
    updateRecentTasksBadge(tasks);
    // 老用户第一次升级时，用现有任务里的链接回填历史下拉（只回填一次，删掉的不会被重新加回）
    seedLinkHistoryFromTasks(tasks);
    recentTasksSyncedAt = Date.now() / 1000;
    recentTaskRows = new Map();
    tasks.forEach((task) => {
        const row = document.createElement('div');
        row.className = 'recent-task-row';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'recent-task-item';
        button.dataset.taskId = task.task_id;
        const sourceLabel = transcriptSourceLabel(task.transcript_source);
        if (sourceLabel) button.title = `转录来源：${sourceLabel}`;

        const title = document.createElement('strong');
        if (task.output === 'transcript') {
            // 标签放最前：长标题被省略号截断时，仍能看出这是一条字幕稿
            const kind = document.createElement('span');
            kind.className = 'recent-task-kind';
            kind.textContent = '转录';
            title.append(kind);
        }
        title.append(task.title || '未命名任务');
        const meta = document.createElement('span');
        meta.textContent = recentTaskMetaText(task, recentTasksSyncedAt);
        recentTaskRows.set(task.task_id, { meta, task });
        const status = document.createElement('em');
        status.className = `recent-task-status ${task.status || ''}`;
        status.textContent = TASK_STATUS_LABELS[task.status] || task.step_name || '未知';

        const text = document.createElement('span');
        text.className = 'recent-task-text';
        text.append(title, meta);
        button.append(text, status);
        row.append(button);
        // 排队中/处理中只能取消（后端拒绝删除运行中的任务）；未开始的任务可以直接删掉，
        // 否则上传后放弃的孤儿任务会永久占着最近任务列表
        if (DELETABLE_TASK_STATUSES.includes(task.status)) {
            const deleteButton = document.createElement('button');
            deleteButton.type = 'button';
            deleteButton.className = 'recent-task-delete';
            deleteButton.dataset.deleteTaskId = task.task_id;
            const statusLabel = `${TASK_STATUS_LABELS[task.status] || ''}任务`;
            deleteButton.title = `删除${statusLabel}`;
            deleteButton.setAttribute('aria-label', `删除${statusLabel}：${task.title || '未命名任务'}`);
            deleteButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14M10 10v6m4-6v6"/></svg>';
            row.append(deleteButton);
        }
        list.append(row);
    });
    armRecentTasksElapsedTicker();
}

async function deleteStoppedTask(taskId) {
    if (!window.confirm('将删除该任务及其音频、转录和截图，删除后无法继续复用。确定删除吗？')) return;
    try {
        const response = await fetch(`${API_BASE}/task/${encodeURIComponent(taskId)}`, {
            method: 'DELETE'
        });
        await readResponse(response, '删除任务失败');
        if (currentTaskId === taskId) {
            resetTaskView();
            byId('progressArea').hidden = true;
        }
        await loadRecentTasks(true);
        showToast('任务已删除', 'success');
    } catch (error) {
        showToast(`删除失败：${error.message}`, 'error');
        loadRecentTasks(true);
    }
}

function formatTaskDate(value) {
    const date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
    }).format(date);
}

function formatElapsedCompact(value) {
    const total = Math.max(0, Math.floor(Number(value) || 0));
    if (!total) return '';
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours) return `${hours}时${minutes}分`;
    if (minutes) return `${minutes}分${seconds}秒`;
    return `${seconds}秒`;
}

// 每条任务状态都带来源与可能的字幕区域：轮询/打开历史时一起同步，
// 重跑时才知道该用哪个来源、框选编辑器该回填到哪。
function syncTaskContext(task) {
    if (!task || typeof task !== 'object') return;
    currentTaskSourceUrl = typeof task.source_url === 'string' ? task.source_url : '';
    currentTaskBiliPages = task.bilibili_pages?.length ? task.bilibili_pages : null;
    const filename = typeof task.uploaded_filename === 'string' ? task.uploaded_filename : '';
    currentTaskSourceType = filename ? 'local' : (currentTaskSourceUrl ? 'url' : 'local');
    currentHardsubRegion = normalizeHardsubRegion(task.hardsub_region);
}

function normalizeHardsubRegion(value) {
    if (!value || typeof value !== 'object') return null;
    const x = Number(value.x);
    const y = Number(value.y);
    const w = Number(value.w);
    const h = Number(value.h);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
    if (x < 0 || y < 0 || x + w > 1.0001 || y + h > 1.0001) return null;
    return { x, y, w, h };
}

async function openRecentTask(taskId) {
    // 历史任务是另一条视频：输入框里那个链接的预览先收起来，别让它挡住新结果
    closeLinkPreview({ restoreFocus: false });
    try {
        const response = await fetch(`${API_BASE}/task/${encodeURIComponent(taskId)}`, {
            cache: 'no-store'
        });
        const task = await readResponse(response, '读取任务失败');
        resetTaskView();
        currentTaskId = taskId;
        syncTaskContext(task);
        if (task.source_url) {
            byId('sourceType').value = 'url';
            byId('videoUrl').value = task.source_url;
        } else if (SUBTITLE_NAME_RE.test(task.uploaded_filename || '')) {
            // 字幕导入的任务落地时不改名，后缀就是"这条是导入的"唯一凭据
            byId('sourceType').value = 'subtitle';
        } else if (task.uploaded_filename) {
            byId('sourceType').value = 'local';
        }
        toggleSourceType(currentTaskBiliPages);
        updateVideoPlayButton();
        updateProgress(task.progress || 0);
        updateStep(task.step || 0, task.step_name);
        setTranscriptTaskView(task.output === 'transcript');
        renderTaskAdvisory(task.advisory);
        if (Array.isArray(task.logs)) updateLogs(task.logs);
        maybeShowAsrModelAdvice(task);
        updateLiveTranscript(task);

        if (task.status === 'completed') {
            await completeTask(task.result, task.elapsed_seconds, task.download_name, task);
            // 只是回头翻一条做完的任务，不必再弹一次「完成」胶囊
            hideTaskIsland();
        } else if (['queued', 'processing', 'cancelling'].includes(task.status)) {
            setTaskActive(true);
            startElapsedTimer(task.elapsed_seconds);
            setTaskState('processing', TASK_STATUS_LABELS[task.status]);
            byId('networkState').textContent = task.status === 'cancelling'
                ? '等待当前步骤停止'
                : '已连接到运行任务';
            schedulePoll(taskId, 0);
            showTaskIsland();
        } else {
            showStoppedTask(task);
        }
    } catch (error) {
        showToast(error.message, 'error');
        loadRecentTasks(true);
    }
}

function showStoppedTask(task) {
    stopElapsedTimer(task.elapsed_seconds);
    setTaskActive(false);
    const cancelled = task.status === 'cancelled';
    setTaskState(cancelled ? 'cancelled' : 'failed', TASK_STATUS_LABELS[task.status] || '已停止');
    // 历史里的失败/取消任务同样要能一眼看到原因与继续按钮
    showTaskIsland({ expand: true });
    byId('taskError').hidden = false;
    byId('taskErrorMessage').textContent = task.error || (cancelled
        ? '任务已取消；可以复用已有中间文件重新生成。'
        : '任务未完成；可以从已有中间文件继续。');
    byId('retryBtn').disabled = false;
    byId('restartBtn').disabled = false;
    byId('networkState').textContent = '历史任务';
    setSubmitButton(false, '重新提交');
}

function removeLegacySecrets() {
    LEGACY_SENSITIVE_KEYS.forEach((key) => localStorage.removeItem(key));
}

const GLOBAL_PREF_KEYS = [
    'whisper_model',
    'prefer_subtitles',
    'show_transcript_timeline',
    'screenshot_interval',
    'include_screenshots',
    'ocr_hardsub',
    'use_gpu',
    'summary_style',
    'reasoning_effort',
    'processing_mode',
    'output_mode'
];

function defaultProvider() {
    return Object.keys(PROVIDER_CONFIG)[0];
}

function defaultPrefs() {
    return {
        schema: PREFS_SCHEMA,
        provider: defaultProvider(),
        custom_id: '',
        customs: [],
        by_provider: {},
        confirmations: { whisper_download: {} },
        global: {
            whisper_model: 'base',
            prefer_subtitles: true,
            // 字幕稿默认不带时间轴：复制出去就是能直接用的纯文本
            show_transcript_timeline: false,
            screenshot_interval: '10',
            include_screenshots: false,
            ocr_hardsub: false,
            use_gpu: false,
            summary_style: 'detailed',
            reasoning_effort: 'auto',
            processing_mode: 'restart',
            output_mode: 'note'
        },
        ui: { theme: 'system', result_split: 52, preview_split: 62 },
        update: { ignored_version: '' },
        // 最近提交成功 / 粘贴过的链接：浏览器的自动填充气泡宽度封顶（Chromium 456px）且单行省略，
        // 长 BV 链接永远看不全，这里自己存一份，给输入框画一条能看全的历史下拉。
        links: [],
        links_seeded: false
    };
}

function readStoredPrefs() {
    try {
        const raw = localStorage.getItem(PREFS_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (_error) {
        return null;
    }
}

// 递归丢弃敏感字段名的值，并把不可序列化的东西剔掉。
function sanitizeForStorage(value) {
    if (Array.isArray(value)) return value.map(sanitizeForStorage);
    if (value && typeof value === 'object') {
        const clean = {};
        Object.entries(value).forEach(([key, item]) => {
            if (SECRET_FIELD_PATTERN.test(key)) {
                console.warn(`[VideoToNo] 拒绝把敏感字段 ${key} 写入浏览器存储`);
                return;
            }
            const sanitized = sanitizeForStorage(item);
            if (sanitized !== undefined) clean[key] = sanitized;
        });
        return clean;
    }
    if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
        return value;
    }
    return undefined;
}

// 全文件唯一的存储写入入口。
function persistPrefs() {
    try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(sanitizeForStorage(prefs)));
    } catch (error) {
        console.warn('[VideoToNo] 偏好保存失败（浏览器可能禁用了本地存储）：', error);
    }
}

function schedulePersist(job) {
    window.clearTimeout(persistTimer);
    persistJob = job;
    persistTimer = window.setTimeout(() => {
        persistTimer = null;
        const pending = persistJob;
        persistJob = null;
        if (pending) pending();
    }, PREFS_DEBOUNCE_MS);
}

function flushPendingPrefs() {
    if (!persistTimer) return;
    window.clearTimeout(persistTimer);
    persistTimer = null;
    const pending = persistJob;
    persistJob = null;
    if (pending) pending();
}

function isPresetModel(provider, modelId) {
    const config = PROVIDER_CONFIG[provider];
    return Boolean(config && config.models.some(([id]) => id === modelId));
}

function legacyWhisperConfirms() {
    const confirmed = {};
    try {
        Object.keys(localStorage)
            .filter((key) => key.startsWith(LEGACY_WHISPER_CONFIRM_PREFIX))
            .forEach((key) => {
                if (localStorage.getItem(key) === '1') {
                    confirmed[key.slice(LEGACY_WHISPER_CONFIRM_PREFIX.length)] = true;
                }
                localStorage.removeItem(key);
            });
    } catch (error) {
        console.warn('[VideoToNo] 迁移下载确认记录失败：', error);
    }
    return confirmed;
}

function migrateLegacyPrefs() {
    if (readStoredPrefs()) return null;
    const next = defaultPrefs();
    const legacyProvider = localStorage.getItem('llm_provider')
        || LEGACY_PROVIDER_MAP[localStorage.getItem('llm_model')]
        || '';
    next.provider = PROVIDER_CONFIG[legacyProvider] ? legacyProvider : defaultProvider();
    const legacyModelId = localStorage.getItem('llm_model_id') || '';
    const legacyManual = (localStorage.getItem('custom_model_name') || '').trim();
    const legacyBaseUrl = (localStorage.getItem('custom_base_url') || '').trim();
    // custom 的两个键本来就只属于自定义接口，直接搬进那条档案不会串到别的档案；
    // 真正会串味的是被所有 Provider 共用的 llm_model_id，下面按档案逐个甄别。
    const customEntry = {
        id: 'c-1',
        label: '自定义接口',
        base_url: legacyBaseUrl,
        model_id: CUSTOM_MODEL_ID,
        manual_model: legacyManual
    };
    next.customs.push(customEntry);
    if (next.provider === 'custom') {
        next.custom_id = customEntry.id;
    } else if (isPresetModel(next.provider, legacyModelId)) {
        next.by_provider[next.provider] = { model_id: legacyModelId, manual_model: '' };
    } else if (legacyModelId === CUSTOM_MODEL_ID && legacyManual) {
        // 内置 Provider + 手填模型 ID：这两个键本来就成对使用，不属于串味的数据。
        next.by_provider[next.provider] = { model_id: CUSTOM_MODEL_ID, manual_model: legacyManual };
    }
    // 其余情况（llm_model_id 属于别的 Provider，即旧版共用单键造成的串写）直接丢弃：
    // 宁可让用户重选一次，也不会把 A 档案的模型 ID 变成 B 档案输入框里的内容。
    GLOBAL_PREF_KEYS.forEach((key) => {
        const value = localStorage.getItem(key);
        if (value !== null) next.global[key] = value;
    });
    next.global.include_screenshots = next.global.include_screenshots === 'true';
    next.global.ocr_hardsub = next.global.ocr_hardsub === 'true';
    next.global.prefer_subtitles = next.global.prefer_subtitles !== 'false';
    next.global.use_gpu = next.global.use_gpu === 'true';
    // 「最大」这一档已从界面上去掉（实测对笔记任务是净伤害，见后端 generate_summary 那条）；
    // 存过它的旧偏好按「质量」处理，不要静默变成"自动"
    if (next.global.reasoning_effort === 'max') {
        next.global.reasoning_effort = 'high';
    }
    if (!['auto', 'off', 'high'].includes(next.global.reasoning_effort)) {
        next.global.reasoning_effort = 'auto';
    }
    const theme = localStorage.getItem('theme');
    if (theme) next.ui.theme = theme;
    next.confirmations.whisper_download = legacyWhisperConfirms();
    LEGACY_PREFERENCE_KEYS.forEach((key) => localStorage.removeItem(key));
    return next;
}

function mergePrefs(stored) {
    if (!stored) return null;
    const next = defaultPrefs();
    if (typeof stored.provider === 'string') next.provider = stored.provider;
    if (typeof stored.custom_id === 'string') next.custom_id = stored.custom_id;
    if (Array.isArray(stored.customs)) {
        next.customs = stored.customs
            .filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string')
            .map((entry) => ({
                id: entry.id,
                label: String(entry.label || ''),
                base_url: String(entry.base_url || ''),
                model_id: String(entry.model_id || ''),
                manual_model: String(entry.manual_model || '')
            }));
    }
    if (stored.by_provider && typeof stored.by_provider === 'object') {
        Object.entries(stored.by_provider).forEach(([provider, record]) => {
            if (!PROVIDER_CONFIG[provider] || !record || typeof record !== 'object') return;
            next.by_provider[provider] = {
                model_id: String(record.model_id || ''),
                manual_model: String(record.manual_model || '')
            };
        });
    }
    if (stored.global && typeof stored.global === 'object') {
        GLOBAL_PREF_KEYS.forEach((key) => {
            const value = stored.global[key];
            if (value !== undefined && value !== null) next.global[key] = value;
        });
    }
    if (stored.confirmations && typeof stored.confirmations === 'object') {
        const confirmed = stored.confirmations.whisper_download;
        if (confirmed && typeof confirmed === 'object') {
            Object.entries(confirmed).forEach(([model, value]) => {
                if (value === true) next.confirmations.whisper_download[model] = true;
            });
        }
    }
    if (stored.ui && typeof stored.ui.theme === 'string') next.ui.theme = stored.ui.theme;
    // 结果区分栏比例：只在真正拖动过之后才会存，值越界（旧版本或手改）就退回默认
    if (stored.ui && Number.isFinite(Number(stored.ui.result_split))) {
        const ratio = Number(stored.ui.result_split);
        if (ratio >= RESULT_SPLIT_MIN && ratio <= RESULT_SPLIT_MAX) next.ui.result_split = ratio;
    }
    // 预览区分栏比例同理：越界的旧值不能把视频挤成一条缝
    if (stored.ui && Number.isFinite(Number(stored.ui.preview_split))) {
        const ratio = Number(stored.ui.preview_split);
        if (ratio >= PREVIEW_SPLIT_MIN && ratio <= PREVIEW_SPLIT_MAX) next.ui.preview_split = ratio;
    }
    // 最近链接只认字符串：手改坏的值直接丢掉，别让渲染时抛错
    if (Array.isArray(stored.links)) {
        next.links = stored.links
            .filter((value) => typeof value === 'string' && value)
            .slice(0, LINK_HISTORY_LIMIT);
    }
    next.links_seeded = stored.links_seeded === true;
    return next;
}

function initPreferences() {
    let stored = null;
    try {
        stored = migrateLegacyPrefs() || mergePrefs(readStoredPrefs());
    } catch (error) {
        // 隐私模式等禁用本地存储时，只丢"记住上次的选择"，页面必须照常可用。
        console.warn('[VideoToNo] 读取历史偏好失败，改用默认设置：', error);
    }
    prefs = stored || defaultPrefs();
    if (!PROVIDER_CONFIG[prefs.provider]) prefs.provider = defaultProvider();
    applyPreferencesToForm();
    persistPrefs();
}

function providerRecord(provider) {
    if (!prefs.by_provider[provider]) {
        prefs.by_provider[provider] = { model_id: '', manual_model: '' };
    }
    return prefs.by_provider[provider];
}

function newCustomEntry(label) {
    return {
        id: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        label: label || '自定义接口',
        base_url: '',
        model_id: '',
        manual_model: ''
    };
}

function ensureCustoms() {
    if (!prefs.customs.length) prefs.customs.push(newCustomEntry());
    return prefs.customs;
}

function activeCustom() {
    if (prefs.provider !== 'custom') return null;
    const entries = ensureCustoms();
    const entry = entries.find((item) => item.id === prefs.custom_id) || entries[0];
    prefs.custom_id = entry.id;
    return entry;
}

// 当前档案自己的记录：模型选择和手填地址都只属于它，不与其他档案共用字段。
function activeRecord() {
    return prefs.provider === 'custom' ? activeCustom() : providerRecord(prefs.provider);
}

function profileSelectValue() {
    return prefs.provider === 'custom'
        ? `${CUSTOM_PROFILE_PREFIX}${prefs.custom_id}`
        : prefs.provider;
}

function selectProfileByValue(value) {
    if (value.startsWith(CUSTOM_PROFILE_PREFIX)) {
        prefs.provider = 'custom';
        const id = value.slice(CUSTOM_PROFILE_PREFIX.length);
        if (prefs.customs.some((item) => item.id === id)) prefs.custom_id = id;
    } else if (PROVIDER_CONFIG[value]) {
        prefs.provider = value;
    }
}

function renderProfileOptions() {
    const select = byId('llmProfile');
    if (!select) return null;
    ensureCustoms();
    select.replaceChildren();
    Object.entries(PROVIDER_CONFIG).forEach(([provider, config]) => {
        if (provider === 'custom') return;
        select.add(new Option(config.name, provider));
    });
    prefs.customs.forEach((entry) => {
        const option = new Option(entry.label || '自定义接口', `${CUSTOM_PROFILE_PREFIX}${entry.id}`);
        option.title = entry.base_url || '尚未填写接口地址';
        select.add(option);
    });
    const wanted = profileSelectValue();
    const available = Array.from(select.options).map((option) => option.value);
    // 档案被删除或旧版 HTML 缺少选项时退回可用项，但用户选过的档案仍留在偏好里。
    select.value = available.includes(wanted) ? wanted : available[0];
    if (select.value !== wanted) selectProfileByValue(select.value);
    updateRenameVisibility();
    return select;
}

function applyPreferencesToForm() {
    renderProfileOptions();
    renderProfileForm();
    byId('whisperModel').value = prefs.global.whisper_model;
    snapshotWhisperLabels();
    refreshWhisperModelHints();
    byId('screenshotInterval').value = prefs.global.screenshot_interval;
    byId('includeScreenshots').checked = prefs.global.include_screenshots === true;
    byId('ocrHardsub').checked = prefs.global.ocr_hardsub === true;
    // 没存过这一项的旧偏好按「开」处理：默认行为与历史版本一致
    byId('preferSubtitles').checked = prefs.global.prefer_subtitles !== false;
    byId('showTranscriptTimeline').checked = prefs.global.show_transcript_timeline === true;
    byId('useGpu').checked = prefs.global.use_gpu === true;
    byId('summaryStyle').value = prefs.global.summary_style;
    // 存过「最大」的旧偏好落到「质量」而不是被判成非法值退回 auto：
    // 这个 select 的值就是提交给后端的 reasoning_effort，静默变 auto 会改变实际档位
    byId('reasoningEffort').value = prefs.global.reasoning_effort === 'max'
        ? 'high'
        : (['auto', 'off', 'high'].includes(prefs.global.reasoning_effort)
            ? prefs.global.reasoning_effort : 'auto');
    const processingModeInput = document.querySelector(
        `input[name="processingMode"][value="${prefs.global.processing_mode}"]`
    );
    if (processingModeInput) processingModeInput.checked = true;
    // 旧版 HTML 缓存里没有这组单选时，selectedOutputMode() 自然回落到笔记路线
    const outputModeInput = document.querySelector(
        `input[name="outputMode"][value="${prefs.global.output_mode}"]`
    );
    if (outputModeInput) outputModeInput.checked = true;
    applyOutputMode();
    toggleScreenshotSettings();
    applyTheme(prefs.ui.theme);
    refreshKeyStatus();
}

// ---- 设置弹窗 ----
// 配置不再占正文侧栏：入口只有页头「设置」按钮，弹窗中置、按五类分标签。
// Esc / 点遮罩 / 右上角 × 都能关；打开期间正文 inert，Tab 只在弹窗里走。
// 输出类型、处理方式与主题也在这个弹窗里（首页只留一行输入）。
const SETTINGS_TABS = ['model', 'output', 'recognition', 'bili', 'mcp'];

function activeSettingsTab() {
    const active = document.querySelector('#settingsNav [data-settings-tab][aria-selected="true"]');
    return active ? active.dataset.settingsTab : SETTINGS_TABS[0];
}

function selectSettingsTab(tab) {
    const target = SETTINGS_TABS.includes(tab) ? tab : SETTINGS_TABS[0];
    document.querySelectorAll('#settingsNav [data-settings-tab]').forEach((button) => {
        const active = button.dataset.settingsTab === target;
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
    });
    document.querySelectorAll('#settingsPanels [data-settings-panel]').forEach((panel) => {
        panel.hidden = panel.dataset.settingsPanel !== target;
    });
    const panels = byId('settingsPanels');
    if (panels) panels.scrollTop = 0;
}

function settingsModalOpen() {
    const modal = byId('settingsModal');
    return Boolean(modal && !modal.hidden);
}

function openSettingsModal(tab = 'model') {
    const modal = byId('settingsModal');
    if (!modal) return;
    const alreadyOpen = !modal.hidden;
    // 已经开着就只切分类：从首页提示条跳「B 站 / MCP」时不该把焦点抢走
    selectSettingsTab(tab);
    if (alreadyOpen) return;
    modal.hidden = false;
    document.body.classList.add('settings-open');
    setPageInert(true);
    byId('settingsBtn').setAttribute('aria-expanded', 'true');
    const closeButton = byId('settingsCloseBtn');
    if (closeButton) closeButton.focus({ preventScroll: true });
}

// 弹窗开着时正文 inert：Tab 不会跑到遮罩下面那些看不见的控件上（旧浏览器不认识就退化成原样）
function setPageInert(inert) {
    const workspace = document.querySelector('.workspace');
    if (!workspace) return;
    if (inert) workspace.setAttribute('inert', '');
    else workspace.removeAttribute('inert');
}

function closeSettingsModal() {
    const modal = byId('settingsModal');
    if (!modal || modal.hidden) return;
    // 先把正文的 inert 摘掉，焦点才回得去页头按钮
    setPageInert(false);
    byId('settingsBtn').focus({ preventScroll: true });
    modal.hidden = true;
    document.body.classList.remove('settings-open');
    byId('settingsBtn').setAttribute('aria-expanded', 'false');
}

function toggleSettingsModal() {
    if (settingsModalOpen()) closeSettingsModal();
    else openSettingsModal('model');
}

function initSettingsModal() {
    bindListener('settingsBtn', 'click', toggleSettingsModal);
    bindListener('settingsCloseBtn', 'click', closeSettingsModal);
    const modal = byId('settingsModal');
    if (modal) {
        // 只有点到遮罩本身才关；点卡片内部不该被当成"关掉"
        modal.addEventListener('click', (event) => {
            if (event.target === modal) closeSettingsModal();
        });
    }
    const nav = byId('settingsNav');
    if (nav) {
        nav.addEventListener('click', (event) => {
            const button = event.target.closest('[data-settings-tab]');
            if (button) selectSettingsTab(button.dataset.settingsTab);
        });
        // 竖排标签的方向键：↑↓ 走一圈，←→ 同样认，省得键盘用户还要按 Tab 逐个过
        nav.addEventListener('keydown', (event) => {
            const button = event.target.closest('[data-settings-tab]');
            if (!button) return;
            const step = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1
                : (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 0);
            if (!step) return;
            event.preventDefault();
            const index = SETTINGS_TABS.indexOf(button.dataset.settingsTab);
            const next = SETTINGS_TABS[(index + step + SETTINGS_TABS.length) % SETTINGS_TABS.length];
            selectSettingsTab(next);
            const nextButton = nav.querySelector(`[data-settings-tab="${next}"]`);
            if (nextButton) nextButton.focus();
        });
    }
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !settingsModalOpen()) return;
        // 叠在上面的弹窗（更新提示 / 模型下载）还没关时，Esc 先留给它
        if (!document.querySelector('.modal-backdrop:not([hidden]) .modal-card')) closeSettingsModal();
    });
}

function initThemeControl() {
    byId('themeControl').addEventListener('click', (event) => {
        const button = event.target.closest('[data-theme-option]');
        if (!button) return;
        prefs.ui.theme = button.dataset.themeOption;
        persistPrefs();
        applyTheme(prefs.ui.theme);
    });
}

function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    document.querySelectorAll('#themeControl [data-theme-option]').forEach((button) => {
        const isActive = button.dataset.themeOption === theme;
        button.classList.toggle('active', isActive);
        button.setAttribute('aria-pressed', String(isActive));
    });
}

function persistGlobals() {
    normalizeScreenshotInterval();
    const values = prefs.global;
    values.whisper_model = byId('whisperModel').value || values.whisper_model;
    values.screenshot_interval = byId('screenshotInterval').value;
    values.include_screenshots = byId('includeScreenshots').checked;
    values.ocr_hardsub = byId('ocrHardsub').checked;
    values.prefer_subtitles = byId('preferSubtitles').checked;
    values.show_transcript_timeline = byId('showTranscriptTimeline').checked;
    applyPipelineHints();
    values.use_gpu = byId('useGpu').checked;
    values.summary_style = byId('summaryStyle').value;
    values.reasoning_effort = byId('reasoningEffort').value;
    values.processing_mode = document.querySelector('input[name="processingMode"]:checked')?.value
        || values.processing_mode;
    values.output_mode = document.querySelector('input[name="outputMode"]:checked')?.value
        || values.output_mode;
    persistPrefs();
}

function persistProfileForm() {
    const record = activeRecord();
    if (!record) return;
    record.model_id = byId('llmModel').value || '';
    record.manual_model = byId('customModelName').value.trim();
    if (prefs.provider === 'custom') record.base_url = byId('customBaseUrl').value.trim();
    persistPrefs();
}

function handleModelChange() {
    toggleCustomConfig();
    persistProfileForm();
}

// 改动即记住：曾经只有点「保存偏好」才落盘，正常提交不保存，
// 于是重开页面必然弹回默认档案。
function bindPreferenceAutoSave() {
    ['whisperModel', 'summaryStyle', 'reasoningEffort', 'includeScreenshots', 'useGpu', 'ocrHardsub', 'preferSubtitles']
        .forEach((id) => bindListener(id, 'change', persistGlobals));
    document.querySelectorAll('input[name="processingMode"]').forEach((input) => {
        input.addEventListener('change', persistGlobals);
    });
    bindListener('screenshotInterval', 'change', persistGlobals);
    bindListener('screenshotInterval', 'input', () => schedulePersist(persistGlobals));
    ['customBaseUrl', 'customModelName'].forEach((id) => {
        const element = byId(id);
        if (!element) return;
        element.addEventListener('input', () => {
            toggleCustomConfig();
            schedulePersist(persistProfileFormAndKeyStatus);
        });
    });
    bindListener('customProfileLabel', 'input', handleCustomProfileLabelInput);
    bindListener('apiKey', 'input', updateKeyControls);
    window.addEventListener('pagehide', flushPendingPrefs);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushPendingPrefs();
    });
}

function persistProfileFormAndKeyStatus() {
    persistProfileForm();
    refreshKeyStatus();
}

function resetPreferences() {
    const message = '将把模型档案选择、输出类型、识别参数和主题恢复为默认值。\n\n'
        + '只影响当前浏览器的界面偏好，不会清除本机已保存的 API Key。确定继续吗？';
    if (!window.confirm(message)) return;
    try {
        localStorage.removeItem(PREFS_KEY);
    } catch (error) {
        console.warn('[VideoToNo] 清除偏好失败：', error);
    }
    // 恢复默认只管模型档案、识别参数和主题；最近链接是用户自己的数据，顺手清掉很反直觉
    const keptLinks = Array.isArray(prefs.links) ? prefs.links : [];
    const keptLinksSeeded = prefs.links_seeded === true;
    prefs = defaultPrefs();
    prefs.links = keptLinks;
    prefs.links_seeded = keptLinksSeeded;
    applyPreferencesToForm();
    persistPrefs();
    showToast('已恢复默认偏好', 'info');
}

function handleProfileChange() {
    const select = byId('llmProfile');
    if (!select) return;
    selectProfileByValue(select.value);
    // 换档案时清掉输入框里未保存的 Key：贴错档案比多贴一次危险得多。
    clearTypedApiKey();
    keyMatch = null;
    renderProfileForm();
    persistPrefs();
    refreshKeyStatus();
}

function renderProfileForm() {
    const record = activeRecord();
    byId('customBaseUrl').value = (record && record.base_url) || '';
    byId('customProfileLabel').value = (record && record.label) || '';
    populateModelOptions(record);
    updateKeyControls();
}

// 只读取当前档案自己的记录：preferred 不再可能来自另一个档案，
// 识别不了的模型 ID 只会落回本档案的「手动输入」选项，绝不写入任何输入框。
function populateModelOptions(record) {
    const provider = prefs.provider;
    const providerConfig = PROVIDER_CONFIG[provider] || PROVIDER_CONFIG[defaultProvider()];
    const modelSelect = byId('llmModel');
    modelSelect.replaceChildren();

    providerConfig.models.forEach(([modelId, label]) => {
        const option = new Option(label, modelId);
        option.title = modelId;
        modelSelect.add(option);
    });
    modelSelect.add(new Option('手动输入模型 ID…', CUSTOM_MODEL_ID));

    const preferred = (record && record.model_id) || providerConfig.defaultModel;
    const hasPreset = Boolean(preferred)
        && Array.from(modelSelect.options).some((option) => option.value === preferred);
    modelSelect.value = hasPreset ? preferred : CUSTOM_MODEL_ID;
    byId('customModelName').value = (record && record.manual_model) || '';
    toggleCustomConfig();
}

function toggleCustomConfig() {
    const customProvider = prefs.provider === 'custom';
    const customModel = byId('llmModel').value === CUSTOM_MODEL_ID;
    byId('customBaseUrlField').hidden = !customProvider;
    byId('customModelNameField').hidden = !customModel;
    byId('customApiConfig').hidden = !customProvider;
}

// ---- 自定义接口档案（可命名多份） ----

// 档案下拉旁的「重命名」：只对已保存的自定义档案生效（内置 Provider 不可改名）。
function updateRenameVisibility() {
    const button = byId('renameProfileBtn');
    if (!button) return;
    const select = byId('llmProfile');
    button.hidden = !String((select && select.value) || '').startsWith(CUSTOM_PROFILE_PREFIX);
}

function handleProfileRenameClick() {
    const record = activeCustom();
    if (!record) return;
    const next = window.prompt('新的档案名称', record.label || '自定义接口');
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed || trimmed === record.label) return;
    record.label = trimmed;
    byId('customProfileLabel').value = trimmed;
    renderProfileOptions();
    persistPrefs();
    showToast(`已改名为「${trimmed}」`, 'success');
}

function handleCustomProfileLabelInput() {
    const record = activeCustom();
    if (!record) return;
    record.label = byId('customProfileLabel').value.trim();
    schedulePersist(() => {
        persistPrefs();
        renderProfileOptions();
        updateKeyControls();
    });
}

function addCustomProfile() {
    persistProfileForm();
    const current = activeCustom();
    const entry = newCustomEntry('新的自定义接口');
    if (current) entry.base_url = current.base_url;
    prefs.provider = 'custom';
    prefs.customs.push(entry);
    prefs.custom_id = entry.id;
    renderProfileOptions();
    renderProfileForm();
    persistPrefs();
    refreshKeyStatus();
    // 新档案默认叫「新的自定义接口」，聚焦名称框引导第一件事就是改名
    byId('customProfileLabel').focus();
    showToast('已新建自定义接口档案，填好名称和地址即可使用', 'info');
}

function deleteCustomProfile() {
    const entry = activeCustom();
    if (!entry) return;
    if (prefs.customs.length <= 1) {
        showToast('至少保留一个自定义接口档案', 'info');
        return;
    }
    const message = `删除档案「${entry.label}」？\n\n`
        + '只删除本浏览器里的名称、地址和模型选择；本机已保存的 API Key 按接口地址保管，'
        + '不会被清除（别的档案指向同一地址时仍可复用）。';
    if (!window.confirm(message)) return;
    prefs.customs = prefs.customs.filter((item) => item.id !== entry.id);
    prefs.custom_id = prefs.customs[0].id;
    renderProfileOptions();
    renderProfileForm();
    persistPrefs();
    refreshKeyStatus();
    showToast(`已删除档案「${entry.label}」`, 'success');
}

// ---- 本机已保存的 API Key（按接口地址保管，浏览器从不持有） ----

let keyStatus = { storage: null, error: null };
let keyMatch = null;
let keyStatusToken = 0;

function hasReusableKey() {
    return Boolean(keyMatch && keyMatch.key_state === 'saved');
}

// Key 输入框的唯一读取入口：页面元素缺失时退回空串，而不是在启动路径上抛错。
function typedApiKey() {
    const element = byId('apiKey');
    return element ? element.value.trim() : '';
}

function clearTypedApiKey() {
    const element = byId('apiKey');
    if (element) element.value = '';
}

// 让后端按它自己的地址规范化规则回答"这个端点存了 Key 没有"，
// 前端不复制一套规范化逻辑，就不会出现两边判断不一致。
async function refreshKeyStatus() {
    const token = ++keyStatusToken;
    const config = getSelectedModelConfig();
    if (!config || !config.baseUrl) {
        keyMatch = null;
        keyStatus = { storage: null, error: null };
        updateKeyControls();
        return;
    }
    const params = new URLSearchParams({ base_url: config.baseUrl, provider: config.provider });
    try {
        const response = await fetchWithTimeout(
            `${API_BASE}/llm-keys?${params.toString()}`, { cache: 'no-store' }, 8000
        );
        const data = await readResponse(response, '读取本机 Key 状态失败');
        if (token !== keyStatusToken) return;
        keyStatus = { storage: data.storage || null, error: data.error || null };
        keyMatch = data.match || null;
    } catch (error) {
        if (token !== keyStatusToken) return;
        keyStatus = { storage: null, error: null };
        keyMatch = null;
    }
    updateKeyControls();
}

function updateKeyControls() {
    const chip = byId('keyState');
    if (!chip) return;
    const typed = typedApiKey();
    const config = getSelectedModelConfig();
    const insecure = Boolean(keyStatus.storage) && keyStatus.storage.secure === false;
    const suffix = insecure ? '（本机不支持加密，明文存储）' : '';
    let text;
    let state = 'muted';
    if (keyStatus.error === 'corrupt_keys_file') {
        text = '本机密钥档案已损坏，可删除 workspace/llm_keys.json 后重新保存';
        state = 'error';
    } else if (!config || !config.baseUrl) {
        text = '填好接口地址后才能确认本机是否已保存 Key';
    } else if (typed) {
        text = hasReusableKey()
            ? `已填入新 Key（本机现存的仍是 ${keyMatch.api_key_masked || ''}）`
            : '已填入 Key，未保存则只在本次页面会话内有效';
        state = 'warn';
    } else if (keyMatch && keyMatch.key_state === 'undecryptable') {
        text = '本机已存的 Key 无法解密（可能来自其他机器或其他 Windows 账户），请重填后保存';
        state = 'error';
    } else if (hasReusableKey()) {
        text = `本机已保存 ${keyMatch.api_key_masked || ''} · ${keyMatch.label || keyMatch.endpoint || ''}${suffix}`;
        state = 'ok';
    } else if (keyStatus.storage) {
        text = `该接口未保存 Key${suffix}`;
        state = 'muted';
    } else {
        text = '未连接本机服务，暂不确定是否已保存 Key';
        state = 'muted';
    }
    chip.textContent = text;
    chip.className = `key-chip ${state}`;
    const saveButton = byId('saveKeyBtn');
    if (saveButton) saveButton.disabled = !typed;
    const clearButton = byId('clearKeyBtn');
    if (clearButton) clearButton.hidden = !(keyMatch && keyMatch.saved);
}

async function saveApiKey() {
    const config = getSelectedModelConfig();
    const typed = typedApiKey();
    const button = byId('saveKeyBtn');
    if (!config || !typed) return;
    if (!config.baseUrl) {
        showToast('请先填写 API Base URL', 'error');
        return;
    }
    if (button) button.disabled = true;
    try {
        const response = await fetchWithTimeout(
            `${API_BASE}/llm-keys`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    provider: config.provider,
                    base_url: config.baseUrl,
                    label: config.profileLabel,
                    model: config.model || null,
                    api_key: typed
                })
            },
            15000
        );
        await readResponse(response, '保存失败');
        clearTypedApiKey();
        showToast(`Key 已加密保存到本机：${config.profileLabel}`, 'success');
    } catch (error) {
        showToast(`保存失败：${error.message}`, 'error');
    }
    await refreshKeyStatus();
}

async function clearSavedKey() {
    const config = getSelectedModelConfig();
    if (!config || !config.baseUrl) return;
    const message = `将从本机删除接口地址 ${config.baseUrl} 的 API Key，删除后需重新填写。确定吗？`;
    if (!window.confirm(message)) return;
    const params = new URLSearchParams({ base_url: config.baseUrl, provider: config.provider });
    try {
        const response = await fetchWithTimeout(
            `${API_BASE}/llm-keys?${params.toString()}`, { method: 'DELETE' }, 10000
        );
        await readResponse(response, '清除失败');
        showToast('已从本机清除该接口的 Key', 'success');
    } catch (error) {
        showToast(`清除失败：${error.message}`, 'error');
    }
    await refreshKeyStatus();
}

async function testLlmConnection() {
    const button = byId('llmTestBtn');
    const status = byId('llmTestStatus');
    const modelConfig = getSelectedModelConfig();
    if (!modelConfig) return;
    if (!modelConfig.baseUrl) {
        status.textContent = '请先填写 API Base URL';
        status.className = 'llm-test-status error';
        return;
    }
    const apiKey = typedApiKey();
    const body = {
        model_type: modelConfig.provider,
        base_url: modelConfig.baseUrl,
        model: modelConfig.model
    };
    if (apiKey) body.api_key = apiKey;
    button.disabled = true;
    status.textContent = '测试中…';
    status.className = 'llm-test-status testing';
    try {
        const response = await fetchWithTimeout(
            `${API_BASE}/llm-test`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            },
            30_000
        );
        const data = await readResponse(response, '测试请求失败');
        const detail = data.ok ? data.message : (data.message || data.error || '连接失败');
        const source = data.key_source ? ` · Key：${data.key_source}` : '';
        status.textContent = `${detail}${source}`;
        status.className = data.ok ? 'llm-test-status ok' : 'llm-test-status error';
    } catch (error) {
        status.textContent = `测试失败：${error.message}`;
        status.className = 'llm-test-status error';
    } finally {
        button.disabled = false;
        refreshKeyStatus();
    }
}

function getSelectedModelConfig() {
    const provider = prefs.provider;
    const providerConfig = PROVIDER_CONFIG[provider];
    if (!providerConfig) return null;

    const selectedModel = byId('llmModel').value;
    const model = selectedModel === CUSTOM_MODEL_ID
        ? byId('customModelName').value.trim()
        : selectedModel;
    const baseUrl = provider === 'custom'
        ? byId('customBaseUrl').value.trim()
        : providerConfig.baseUrl;
    const profileLabel = provider === 'custom'
        ? ((activeCustom() || {}).label || '自定义接口')
        : providerConfig.name;
    const modelLabel = selectedModel === CUSTOM_MODEL_ID
        ? model
        : byId('llmModel').selectedOptions[0]?.textContent;
    return {
        provider,
        baseUrl,
        model,
        profileLabel,
        name: modelLabel ? `${providerConfig.name} · ${modelLabel}` : providerConfig.name
    };
}

// 「有文件、没链接」的两种来源：本地媒体与导入字幕。多处 !== 'local' 判的其实是这个
function fileSourceSelected() {
    return byId('sourceType').value === 'local' || byId('sourceType').value === 'subtitle';
}

function subtitleSourceSelected() {
    return byId('sourceType').value === 'subtitle';
}

function toggleSourceType(historyPages = null) {
    const isSubtitle = subtitleSourceSelected();
    const hasFile = fileSourceSelected();
    byId('urlField').hidden = hasFile;
    byId('fileField').hidden = !hasFile;
    byId('localFile').accept = isSubtitle ? SUBTITLE_ACCEPT : MEDIA_ACCEPT;
    byId('filePickerLabel').textContent = isSubtitle ? '选择字幕文件' : '选择媒体文件';
    // 字幕导入既没有媒体可抽帧，也没有 Whisper 可用：整类「识别设置」先藏起来。
    // 正停在这一类时退回「总结模型」，免得设置弹窗里点开是一片空白。
    const recognitionTab = byId('settingsTabRecognition');
    if (recognitionTab) recognitionTab.hidden = isSubtitle;
    if (isSubtitle && activeSettingsTab() === 'recognition') selectSettingsTab('model');
    updateBiliHint();
    if (hasFile) {
        hideBiliPagesPanel();
    } else {
        scheduleBiliPagesPreview(historyPages);
    }
}

// ---- 输出类型：生成笔记 / 仅转录字幕 ----
// 仅转录仍提交到 /api/summarize + output=transcript，而不是 /api/transcribe：
// 后者是 agent 取原料的路线，任务不进网页端「最近任务」。
function selectedOutputMode() {
    return document.querySelector('input[name="outputMode"]:checked')?.value || 'note';
}

function isTranscriptMode() {
    return selectedOutputMode() === 'transcript';
}

function handleOutputModeChange() {
    applyOutputMode();
    persistGlobals();
}

// 程序化切换输出类型（例如从字幕稿转去生成笔记），保持界面与偏好和单选一致
function setOutputMode(mode) {
    const input = document.querySelector(`input[name="outputMode"][value="${mode}"]`);
    if (!input || input.checked) return;
    input.checked = true;
    applyOutputMode();
    persistGlobals();
}

function applyOutputMode() {
    const transcript = isTranscriptMode();
    // 笔记专用设置整组藏掉（不是灰掉）：这条路上没有大模型调用，也没有第 5 步截图
    ['summaryStyleField', 'reasoningEffortField', 'includeScreenshotsField', 'screenshotIntervalField']
        .forEach((id) => {
            const element = byId(id);
            if (element) element.hidden = transcript;
        });
    resetSubmitLabel();
    // 输出类型决定第 4 步做不做：只出字幕稿时它整段跳过
    applyPipelineHints();
}

let biliHintDebounce = null;
let biliPromptDismissed = false;
let douyinLoginTimer = null;
let douyinCookies = null;

function isBilibiliUrl(value) {
    return /bilibili\.com|b23\.tv|BV[0-9A-Za-z]{10}/.test(value);
}

function isDouyinUrl(value) {
    return /(^|\.)douyin\.com|iesdouyin\.com/.test(value);
}

function hasBiliCredentials() {
    return Boolean(
        byId('sessdata').value.trim()
        || byId('biliJct').value.trim()
        || byId('buvid3').value.trim()
        // 本机存过也算有：后端在请求没带 cookie 时会自己读那份（load_bili_credentials）
        || biliSavedMask
    );
}

// ---- Whisper 未缓存提示的降噪逻辑 ----
// 1) 明显走平台字幕、用不到 Whisper 的提交不弹；
// 2) 弹窗内可以选手动导入，也可以直接自动下载；两种选择都只影响这一次提交。
function taskWillLikelyUseSubtitles(request) {
    if (!request) return false;
    // 导入的字幕本身就是转录，这条路永远不会碰 Whisper：不能弹"要下载模型吗"
    if (request.sourceType === 'subtitle') return true;
    if (request.sourceType === 'local') return false;
    if (isBilibiliUrl(request.videoUrl) && hasBiliCredentials()) return true;
    if (isDouyinUrl(request.videoUrl) && douyinCookies) return true;
    return false;
}

function updateBiliHint(forceShow = false) {
    const value = byId('videoUrl').value.trim();
    // 切到文件类来源时链接框只是藏起来、值还在，不判这一条会给字幕导入弹 B 站凭据提示
    const hasUrl = !fileSourceSelected();
    const isBili = hasUrl && isBilibiliUrl(value);
    const isDouyin = hasUrl && isDouyinUrl(value);
    const hint = byId('biliHint');
    const actions = byId('biliHintActions');
    const biliScanButton = byId('biliHintScanBtn');
    const biliManualButton = byId('biliHintManualBtn');
    // 兼容旧版缓存的 HTML：提示条元素缺失时静默跳过，不影响其他功能
    if (!hint || !actions || !biliScanButton || !biliManualButton) return;
    const douyinButton = byId('douyinLoginBtn');
    const douyinStatus = byId('douyinLoginStatus');
    if (douyinButton) douyinButton.hidden = true;
    if (douyinStatus) douyinStatus.textContent = '';
    if (forceShow || (isBili && !hasBiliCredentials() && !biliPromptDismissed)) {
        byId('biliHintTitle').textContent = '检测到 B 站链接';
        byId('biliHintDesc').textContent = '填写访问凭据可优先使用 AI 字幕，无需等待本地转写。';
        actions.hidden = false;
        biliScanButton.hidden = false;
        biliManualButton.hidden = false;
        hint.hidden = false;
    } else if (forceShow || (isDouyin && !biliPromptDismissed)) {
        byId('biliHintTitle').textContent = '检测到抖音链接';
        byId('biliHintDesc').textContent = '先尝试直接解析；如果需要验证，可在本机浏览器完成后重试。';
        actions.hidden = false;
        biliScanButton.hidden = true;
        biliManualButton.hidden = true;
        if (douyinButton) douyinButton.hidden = false;
        hint.hidden = false;
    } else {
        hint.hidden = true;
    }
}

function revealBiliCredentials() {
    updateBiliHint(true);
    openSettingsModal('bili');
    byId('sessdata').focus();
}

function dismissBiliHint() {
    biliPromptDismissed = true;
    updateBiliHint();
}

// ---- B 站分 P 勾选面板 ----
// 多分 P 链接在提交前显式决定转写范围：**默认一个都不勾**，要用户主动勾。
// 42 P 的课误点「开始生成」就是几十小时的转写，代价远大于多点几下。
// 只有链接里已经表达过意图时才预勾（?p=N 勾该 P）。勾选结果总是随请求下发
// bilibili_pages（全选也下发），否则「URL 带 ?p=N + 勾了全部」会落回只转该 P。
// 预览是尽力而为：接口失败就藏面板，提交行为退回原来的 URL 规则。
let biliPagesDebounce = null;
let biliPagesToken = 0;
let biliPagesCurrent = null; // { url, payload }
const biliPagesCache = new Map();

function scheduleBiliPagesPreview(historyPages = null) {
    window.clearTimeout(biliPagesDebounce);
    ++biliPagesToken; // 换链接时立即使旧请求失效，不等防抖结束。
    // 打开历史时即便链接相同，也要换回这份转录的实际选集。
    if (historyPages || (biliPagesCurrent && biliPagesCurrent.url !== normalizeVideoInput(byId('videoUrl').value))) {
        hideBiliPagesPanel();
    }
    biliPagesDebounce = window.setTimeout(() => loadBiliPagesPanel(historyPages), 500);
}

async function loadBiliPagesPanel(historyPages = null) {
    const normalized = fileSourceSelected()
        ? null
        : normalizeVideoInput(byId('videoUrl').value);
    if (!normalized || !isBilibiliUrl(normalized)) {
        hideBiliPagesPanel();
        return;
    }
    if (biliPagesCurrent && biliPagesCurrent.url === normalized) return;
    if (!biliPagesCache.has(normalized)) {
        const token = ++biliPagesToken;
        const payload = await fetchBiliPages(normalized);
        if (token !== biliPagesToken) return;
        if (!payload) {
            hideBiliPagesPanel();
            return;
        }
        biliPagesCache.set(normalized, payload);
    }
    renderBiliPagesPanel(normalized, biliPagesCache.get(normalized), historyPages);
}

async function fetchBiliPages(url) {
    const body = { video_url: url };
    const sessdata = byId('sessdata').value.trim();
    if (sessdata) {
        body.bilibili_cookie = {
            sessdata,
            bili_jct: byId('biliJct').value.trim(),
            buvid3: byId('buvid3').value.trim()
        };
    }
    try {
        const response = await fetch(`${API_BASE}/bili-pages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (!response.ok) return null;
        return await response.json();
    } catch {
        return null;
    }
}

function renderBiliPagesPanel(url, payload, historyPages = null) {
    const panel = byId('biliPagesPanel');
    const list = byId('biliPagesList');
    if (!panel || !list) return;
    if (!payload || !Array.isArray(payload.pages) || payload.pages.length <= 1) {
        hideBiliPagesPanel();
        return;
    }
    // 新链接的 ?p=N 优先于上次勾选；打开历史则恢复那条任务自己的选集。
    const pinned = urlPageParam(url);
    const defaults = historyPages || (pinned ? [pinned] : payload.previous_pages);
    const selected = new Set(Array.isArray(defaults) ? defaults.map(Number) : []);
    list.innerHTML = '';
    payload.pages.forEach((page) => {
        const item = document.createElement('label');
        item.className = 'bili-page-item';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = String(page.page);
        checkbox.checked = selected.has(page.page);
        checkbox.addEventListener('change', updateBiliPagesSummary);
        const index = document.createElement('span');
        index.className = 'bili-page-index';
        index.textContent = `P${page.page}`;
        const name = document.createElement('span');
        name.className = 'bili-page-name';
        name.textContent = page.part;
        name.title = page.part;
        item.append(checkbox, index, name);
        const duration = formatPageDuration(page.duration);
        if (duration) {
            const time = document.createElement('span');
            time.className = 'bili-page-duration';
            time.textContent = duration;
            item.append(time);
        }
        list.append(item);
    });
    biliPagesCurrent = { url, payload };
    panel.hidden = false;
    updateBiliPagesSummary();
}

function hideBiliPagesPanel() {
    ++biliPagesToken;
    const panel = byId('biliPagesPanel');
    if (panel) panel.hidden = true;
    biliPagesCurrent = null;
}

// ---- B 站素材库（收藏夹 / 稍后再看） ----
// 面板只做「挑一条」：选中后把链接填进输入框，后面完全复用现有的分 P 面板与结果区
// 播放器（后端 DASH 代理），所以这里不碰任务队列，也不需要在弹窗里再造一个播放器。
// 列表由后端缓存 + 限速；这里只负责画卡片、翻页和"选中即填入"。
const BILI_LIB_CHUNK = 40;
let biliLibState = {
    tab: 'fav',
    folders: [],
    folderId: null,
    page: 0,
    hasMore: false,
    items: [],
    rendered: 0,
    total: 0,
    loading: false,
    token: 0,
};

function biliLibraryOpen() {
    const modal = byId('biliLibModal');
    return Boolean(modal) && !modal.hidden;
}

function initBiliLibrary() {
    bindListener('biliLibraryBtn', 'click', openBiliLibrary);
    bindListener('biliLibCloseBtn', 'click', closeBiliLibrary);
    bindListener('biliLibRefreshBtn', 'click', () => {
        // 刷新要连收藏夹清单一起重取：否则新收藏的夹子不会出现
        biliLibState.folders = [];
        loadBiliLibrary(true, true);
    });
    bindListener('biliLibMoreBtn', 'click', () => {
        if (biliLibState.rendered < biliLibState.items.length) {
            appendBiliLibraryChunk();
            updateBiliLibraryMore();
            return;
        }
        loadBiliLibrary(false);
    });
    bindListener('biliLibLoginBtn', 'click', () => {
        closeBiliLibrary();
        // 扫码二维码就在设置的第一屏，进来就能扫
        openSettingsModal('bili');
        startBiliLogin();
    });
    bindListener('biliLibFolderSelect', 'change', () => {
        biliLibState.folderId = Number(byId('biliLibFolderSelect').value) || null;
        loadBiliLibrary(true);
    });
    const tabs = byId('biliLibTabs');
    if (tabs) {
        tabs.addEventListener('click', (event) => {
            const button = event.target.closest('[data-bili-tab]');
            if (button) switchBiliLibraryTab(button.dataset.biliTab);
        });
    }
    const grid = byId('biliLibGrid');
    if (grid) {
        // 卡片是按钮：点整张卡就是"选中"，不必再放一个播放图标
        grid.addEventListener('click', (event) => {
            const card = event.target.closest('[data-bili-url]');
            if (!card) return;
            if (card.classList.contains('is-missing')) {
                showToast('这条稿件已经失效，换一条吧', 'error');
                return;
            }
            pickBiliLibraryItem(card.dataset.biliUrl, card.dataset.biliTitle);
        });
    }
    const modal = byId('biliLibModal');
    if (modal) {
        modal.addEventListener('click', (event) => {
            if (event.target === modal) closeBiliLibrary();
        });
    }
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !biliLibraryOpen()) return;
        // 叠在上面的弹窗（更新提示 / 模型下载）还没关时，Esc 先留给它
        if (!document.querySelector('.modal-backdrop:not([hidden]) .modal-card')) closeBiliLibrary();
    });
}

function openBiliLibrary() {
    const modal = byId('biliLibModal');
    if (!modal) return;
    // 素材库只产出 B 站链接：先把来源切回「视频链接」，否则提交时会拿本地文件去校验
    if (byId('sourceType').value !== 'url') {
        byId('sourceType').value = 'url';
        toggleSourceType();
    }
    modal.hidden = false;
    document.body.classList.add('settings-open');
    setPageInert(true);
    selectBiliLibraryTab(biliLibState.tab);
    const closeButton = byId('biliLibCloseBtn');
    if (closeButton) closeButton.focus({ preventScroll: true });
    loadBiliLibrary(true);
}

function closeBiliLibrary() {
    const modal = byId('biliLibModal');
    if (!modal || modal.hidden) return;
    biliLibState.token += 1;
    biliLibState.loading = false;
    modal.hidden = true;
    document.body.classList.remove('settings-open');
    setPageInert(false);
}

function selectBiliLibraryTab(tab) {
    biliLibState.tab = tab === 'later' ? 'later' : 'fav';
    const favTab = byId('biliLibTabFav');
    const laterTab = byId('biliLibTabLater');
    if (favTab) favTab.setAttribute('aria-selected', String(biliLibState.tab === 'fav'));
    if (laterTab) laterTab.setAttribute('aria-selected', String(biliLibState.tab === 'later'));
    const select = byId('biliLibFolderSelect');
    if (select) select.hidden = biliLibState.tab !== 'fav';
}

function switchBiliLibraryTab(tab) {
    if (biliLibState.tab === tab) return;
    selectBiliLibraryTab(tab);
    loadBiliLibrary(true);
}

function resetBiliLibraryView() {
    biliLibState.items = [];
    biliLibState.rendered = 0;
    biliLibState.page = 0;
    biliLibState.hasMore = false;
    biliLibState.total = 0;
    const grid = byId('biliLibGrid');
    if (grid) {
        grid.innerHTML = '';
        grid.hidden = true;
    }
    const login = byId('biliLibLogin');
    if (login) login.hidden = true;
    setBiliLibraryStatus('正在读取…');
    updateBiliLibraryMore();
}

async function loadBiliLibrary(reset, refresh = false) {
    if (!biliLibraryOpen() || biliLibState.loading) return;
    const token = ++biliLibState.token;
    biliLibState.loading = true;
    if (reset) resetBiliLibraryView();
    try {
        if (biliLibState.tab === 'fav') {
            if (!(await ensureBiliLibraryFolders(token, refresh))) return;
            const page = reset ? 1 : biliLibState.page + 1;
            await loadBiliLibraryFolderPage(token, page, refresh);
        } else {
            await loadBiliLibraryWatchLater(token, refresh);
        }
    } finally {
        if (token === biliLibState.token) {
            biliLibState.loading = false;
            updateBiliLibraryMore();
        }
    }
}

async function ensureBiliLibraryFolders(token, refresh = false) {
    if (biliLibState.folders.length) return true;
    const payload = await biliLibraryRequest('/bili-library/folders', refresh);
    if (token !== biliLibState.token || !payload) return false;
    biliLibState.folders = Array.isArray(payload.folders) ? payload.folders : [];
    const user = payload.user || {};
    const userLabel = byId('biliLibUser');
    if (userLabel) {
        userLabel.textContent = user.name
            ? `${user.name}（mid ${user.mid}）`
            : '已登录的 B 站账号';
    }
    renderBiliLibraryFolders();
    return true;
}

function renderBiliLibraryFolders() {
    const select = byId('biliLibFolderSelect');
    if (!select) return;
    select.innerHTML = '';
    biliLibState.folders.forEach((folder) => {
        const option = document.createElement('option');
        option.value = String(folder.id);
        option.textContent = `${folder.title}（${folder.count}）`;
        select.append(option);
    });
    const known = biliLibState.folders.some((folder) => folder.id === biliLibState.folderId);
    if (!known) biliLibState.folderId = biliLibState.folders[0]?.id ?? null;
    if (biliLibState.folderId != null) select.value = String(biliLibState.folderId);
}

async function loadBiliLibraryFolderPage(token, page, refresh = false) {
    if (!biliLibState.folderId) {
        setBiliLibraryStatus('这个账号还没有收藏夹。');
        return;
    }
    const folderId = biliLibState.folderId;
    const payload = await biliLibraryRequest(`/bili-library/folder/${folderId}?page=${page}`, refresh);
    if (token !== biliLibState.token || !payload) return;
    const items = Array.isArray(payload.items) ? payload.items : [];
    if (page <= 1) biliLibState.items = [];
    biliLibState.items = biliLibState.items.concat(items);
    biliLibState.page = Number(payload.page) || page;
    biliLibState.hasMore = Boolean(payload.has_more);
    biliLibState.total = Number(payload.folder && payload.folder.total) || biliLibState.items.length;
    if (!biliLibState.items.length) {
        setBiliLibraryStatus('这个收藏夹还是空的。');
        return;
    }
    setBiliLibraryStatus('');
    appendBiliLibraryChunk(items.length);
}

async function loadBiliLibraryWatchLater(token, refresh = false) {
    const payload = await biliLibraryRequest('/bili-library/watch-later', refresh);
    if (token !== biliLibState.token || !payload) return;
    biliLibState.items = Array.isArray(payload.items) ? payload.items : [];
    biliLibState.total = Number(payload.total) || biliLibState.items.length;
    biliLibState.page = 1;
    biliLibState.hasMore = false;
    if (!biliLibState.items.length) {
        setBiliLibraryStatus('稍后再看是空的。');
        return;
    }
    setBiliLibraryStatus('');
    appendBiliLibraryChunk(BILI_LIB_CHUNK);
}

// 一次只往 DOM 里放一批：稍后再看可能有近千条，全量渲染会明显拖慢弹窗
function appendBiliLibraryChunk(limit = BILI_LIB_CHUNK) {
    const grid = byId('biliLibGrid');
    if (!grid) return;
    const start = biliLibState.rendered;
    const end = Math.min(start + Math.max(1, limit), biliLibState.items.length);
    if (end <= start) return;
    const fragment = document.createDocumentFragment();
    for (let index = start; index < end; index += 1) {
        fragment.append(buildBiliLibraryCard(biliLibState.items[index]));
    }
    grid.append(fragment);
    grid.hidden = false;
    biliLibState.rendered = end;
}

function buildBiliLibraryCard(item) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `bili-lib-item${item.available ? '' : ' is-missing'}`;
    card.dataset.biliUrl = item.url;
    card.dataset.biliTitle = item.title;
    card.title = item.available ? item.title : `${item.title}（已失效，无法播放）`;
    const duration = formatPageDuration(item.duration);
    const progress = item.progress > 0 ? formatPageDuration(item.progress) : '';
    const cover = safeImageUrl(item.cover);
    card.innerHTML = `
        <span class="bili-lib-thumb">
            ${cover ? `<img src="${cover}" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
            ${duration ? `<span class="bili-lib-duration">${escapeHtml(duration)}</span>` : ''}
            ${progress ? `<span class="bili-lib-progress">看到 ${escapeHtml(progress)}</span>` : ''}
        </span>
        <span class="bili-lib-info">
            <strong>${escapeHtml(item.title || '（无标题）')}</strong>
            <small>${escapeHtml(item.available ? item.owner || '' : '已失效')}</small>
        </span>`;
    return card;
}

function safeImageUrl(value) {
    const text = String(value || '').trim();
    return /^https?:\/\//i.test(text) ? escapeHtml(text) : '';
}

async function biliLibraryRequest(path, refresh = false) {
    const body = {};
    if (refresh) body.refresh = true;
    // 与分 P 预览同一口径：填了但没保存的凭据也照用，免得"刚扫码没保存"读不到列表
    const sessdata = byId('sessdata').value.trim();
    if (sessdata) {
        body.bilibili_cookie = {
            sessdata,
            bili_jct: byId('biliJct').value.trim(),
            buvid3: byId('buvid3').value.trim()
        };
    }
    let response;
    try {
        response = await fetch(`${API_BASE}${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
    } catch {
        showBiliLibraryError('读取失败：本机后端没有响应');
        return null;
    }
    let payload = null;
    try {
        payload = await response.json();
    } catch {
        payload = null;
    }
    if (!response.ok) {
        const detail = payload && payload.detail ? String(payload.detail) : '读取 B 站列表失败';
        showBiliLibraryError(detail, response.status === 401);
        return null;
    }
    return payload;
}

function showBiliLibraryError(message, needLogin = false) {
    setBiliLibraryStatus(message);
    const login = byId('biliLibLogin');
    if (login) login.hidden = !needLogin;
    // 已经有卡片时不把列表藏掉：风控往往只影响"下一页"
    if (!biliLibState.rendered) {
        const grid = byId('biliLibGrid');
        if (grid) grid.hidden = true;
    }
}

function setBiliLibraryStatus(message) {
    const status = byId('biliLibStatus');
    if (!status) return;
    status.textContent = message || '';
    status.hidden = !message;
}

function updateBiliLibraryMore() {
    const button = byId('biliLibMoreBtn');
    if (button) {
        const localMore = biliLibState.rendered < biliLibState.items.length;
        button.hidden = !(localMore || (biliLibState.tab === 'fav' && biliLibState.hasMore));
    }
    const count = byId('biliLibCount');
    if (!count) return;
    const total = biliLibState.total || biliLibState.items.length;
    if (!total) {
        count.textContent = '';
        return;
    }
    count.textContent = biliLibState.rendered < total
        ? `共 ${total} 个 · 已显示 ${biliLibState.rendered}`
        : `共 ${total} 个`;
}

// 选中即填入：关掉面板 → 写链接 → 重新读分 P
function pickBiliLibraryItem(url, title) {
    if (!url) return;
    closeBiliLibrary();
    if (byId('sourceType').value !== 'url') {
        byId('sourceType').value = 'url';
        toggleSourceType();
    }
    byId('videoUrl').value = url;
    resetSubmitLabel();
    updateBiliHint();
    scheduleBiliPagesPreview();
    updateVideoPlayButton();
    showToast(`已选中：${title || url}`, 'info');
}

function setBiliPagesSelection(mode) {
    const boxes = byId('biliPagesList').querySelectorAll('input[type="checkbox"]');
    boxes.forEach((box) => {
        if (mode === 'invert') {
            box.checked = !box.checked;
        } else {
            box.checked = mode === 'all';
        }
    });
    updateBiliPagesSummary();
}

function updateBiliPagesSummary() {
    const panel = byId('biliPagesPanel');
    if (!panel || panel.hidden || !biliPagesCurrent) return;
    const durations = new Map(
        (biliPagesCurrent.payload.pages || []).map((page) => [
            Number(page.page),
            Number(page.duration) || 0,
        ])
    );
    const rows = Array.from(byId('biliPagesList').querySelectorAll('.bili-page-item'));
    let selected = 0;
    let selectedSeconds = 0;
    let totalSeconds = 0;
    rows.forEach((row) => {
        const box = row.querySelector('input[type="checkbox"]');
        const seconds = durations.get(Number(box.value)) || 0;
        totalSeconds += seconds;
        row.classList.toggle('is-checked', box.checked);
        if (box.checked) {
            selected += 1;
            selectedSeconds += seconds;
        }
    });
    const scope = selected === 0
        ? '未勾选任何分 P'
        : selected === rows.length
            ? `已全选，合计 ${formatPageDuration(totalSeconds) || '未知'}`
            : `已选 ${selected}/${rows.length} 个，合计 ${formatPageDuration(selectedSeconds) || '未知'}`;
    byId('biliPagesSummary').textContent = `共 ${rows.length} 个分 P · ${scope}`;
}

function biliPagesPanelVisible(url) {
    const panel = byId('biliPagesPanel');
    return Boolean(panel && !panel.hidden && biliPagesCurrent?.url === url);
}

function checkedBiliPages() {
    return Array.from(byId('biliPagesList').querySelectorAll('input[type="checkbox"]:checked'))
        .map((box) => parseInt(box.value, 10))
        .filter((value) => Number.isFinite(value));
}

function urlPageParam(url) {
    try {
        const params = new URL(url).searchParams.getAll('p').filter(Boolean);
        const value = Number(params.at(-1));
        return Number.isSafeInteger(value) && value > 0 ? value : 0;
    } catch {
        return 0;
    }
}

function formatPageDuration(seconds) {
    const total = Math.round(Number(seconds) || 0);
    if (total <= 0) return '';
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
        : `${m}:${String(s).padStart(2, '0')}`;
}

let biliLoginTimer = null;
// 本机存过 B 站凭据的掩码（空串 = 没存过）。任务在后端会自己兜住这份，页面不需要一直持有
let biliSavedMask = '';

function initBiliLogin() {
    bindListener('biliLoginBtn', 'click', startBiliLogin);
    bindListener('biliRescanBtn', 'click', () => startBiliLogin({ force: true }));
    bindListener('biliLoginCancelBtn', 'click', cancelBiliLogin);
    bindListener('biliClearSavedBtn', 'click', clearSavedBiliCredentials);
}

async function startBiliLogin(options = {}) {
    if (biliLoginTimer) return;
    // 两个入口共用这个函数：按钮点击会把事件对象传进来，所以只认显式 force。
    const force = Boolean(options.force);
    if (force && !window.confirm(
        '将清除本机已保存的 B 站凭据，并作废当前二维码，重新获取一个新的。继续吗？'
    )) return;
    if (force) {
        try {
            await fetch(`${API_BASE}/bili-credentials`, { method: 'DELETE' });
        } catch {
            // 清除失败也继续：新扫到的 cookie 会在本次页面里优先于本机旧凭据
        }
        await refreshBiliSavedState();
    }
    try {
        const response = await fetch(`${API_BASE}/bili-login/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ force })
        });
        const data = await readResponse(response, '启动扫码登录失败');
        if (!data.ok) {
            showToast(data.error || data.message || '启动失败', 'error');
            return;
        }
        if (data.state === 'ready' && data.cookies) {
            // 该浏览器配置已登录过：直接回填，无需等待弹窗
            fillBiliCredentials(
                data.cookies,
                force
                    ? '已重新导入 B 站凭据'
                    : '已恢复上次登录的 B 站账号；要换账号请点「重新扫码（换账号）」'
            );
            cancelBiliLogin();
            return;
        }
        showBiliQr();
        byId('biliLoginStatus').textContent = data.message || '请用 B 站手机 App 扫码登录';
        byId('biliLoginCancelBtn').hidden = false;
        byId('biliLoginBtn').disabled = true;
        biliLoginTimer = window.setInterval(pollBiliLogin, 2000);
        pollBiliLogin();
    } catch (error) {
        showToast(`启动失败：${error.message}`, 'error');
    }
}

// 二维码由后端本地生成（不启动浏览器），这里只负责挂上带时间戳的地址避免缓存
function showBiliQr() {
    const box = byId('biliQrBox');
    const img = byId('biliQrImg');
    if (!box || !img) return;
    // 二维码画在设置的「B 站账号」分类里：从首页提示条直接发起扫码时，得先把弹窗打开
    openSettingsModal('bili');
    img.src = `${API_BASE}/bili-login/qr?t=${Date.now()}`;
    box.hidden = false;
}

function hideBiliQr() {
    const box = byId('biliQrBox');
    if (!box) return;
    box.hidden = true;
    byId('biliQrImg').removeAttribute('src');
}

function fillBiliCredentials(cookies, notice = 'B 站凭据已导入') {
    hideBiliQr();
    byId('sessdata').value = cookies.sessdata || '';
    byId('biliJct').value = cookies.bili_jct || '';
    byId('buvid3').value = cookies.buvid3 || '';
    // 扫码可能从首页提示条发起：结果落在设置的「B 站账号」分类里，弹窗不打开就看不见回填结果
    openSettingsModal('bili');
    showToast(notice, 'success');
    updateBiliHint();
}

// 后端在扫码成功那一刻就把凭据加密存了本机（见 bili_login._mark_ready）；
// 这里只负责把"存过"显示出来，并让提示条不再劝已经存过的人去扫码
async function refreshBiliSavedState() {
    try {
        const response = await fetch(`${API_BASE}/bili-credentials`, { cache: 'no-store' });
        const data = await readResponse(response, '读取凭据状态失败');
        biliSavedMask = data.saved ? String(data.sessdata_masked || '已保存') : '';
    } catch {
        // 服务短暂不可达：不知道就当没存过，别把扫码这条路堵死
        biliSavedMask = '';
    }
    const line = byId('biliSavedState');
    line.hidden = !biliSavedMask;
    line.textContent = biliSavedMask
        ? `本机已存有凭据（SESSDATA ${biliSavedMask}），任务会自动使用；要换账号请点「重新扫码（换账号）」`
        : '';
    byId('biliClearSavedBtn').hidden = !biliSavedMask;
    updateBiliHint();
}

async function clearSavedBiliCredentials() {
    if (!window.confirm('清除后，本机保存的 B 站凭据会被删除；这次页面里填着的还能继续用。')) return;
    try {
        await fetch(`${API_BASE}/bili-credentials`, { method: 'DELETE' });
        showToast('已清除本机保存的凭据', 'success');
    } catch (error) {
        showToast(`清除失败：${error.message}`, 'error');
    }
    await refreshBiliSavedState();
}

async function pollBiliLogin() {
    try {
        const response = await fetch(`${API_BASE}/bili-login/status`, { cache: 'no-store' });
        const data = await readResponse(response, '读取登录状态失败');
        byId('biliLoginStatus').textContent = data.message || '';
        if (data.state === 'ready' && data.cookies) {
            stopBiliLoginPolling();
            fillBiliCredentials(data.cookies);
            await refreshBiliSavedState();
            if (data.save_error) {
                showToast(`凭据没能存进本机：${data.save_error}。这次页面里照样能用，下次要再扫一次`, 'error');
            }
            cancelBiliLogin();
        } else if (['failed', 'timeout'].includes(data.state)) {
            hideBiliQr();
            stopBiliLoginPolling();
            showToast(data.message || '导入失败', 'error');
        } else if (data.has_qr === false && data.state === 'waiting') {
            // 后端会话已换新（例如另一个标签页重新获取过二维码），跟着刷新
            showBiliQr();
        }
    } catch {
        // 瞬时失败不停止轮询，避免扫码成功后错过回填
        byId('biliLoginStatus').textContent = '状态读取失败，正在重试…';
    }
}

function stopBiliLoginPolling() {
    if (biliLoginTimer !== null) {
        window.clearInterval(biliLoginTimer);
        biliLoginTimer = null;
    }
    byId('biliLoginBtn').disabled = false;
    byId('biliLoginCancelBtn').hidden = true;
    byId('biliLoginStatus').textContent = '';
    hideBiliQr();
}

async function cancelBiliLogin() {
    stopBiliLoginPolling();
    try {
        await fetch(`${API_BASE}/bili-login/cancel`, { method: 'POST' });
    } catch {
        // 后端不可达时忽略，浏览器窗口由用户自行关闭
    }
}

async function startDouyinLogin() {
    if (douyinLoginTimer) return;
    const button = byId('douyinLoginBtn');
    const status = byId('douyinLoginStatus');
    button.disabled = true;
    status.textContent = '正在打开抖音浏览器…';
    try {
        const response = await fetch(`${API_BASE}/douyin-login/start`, { method: 'POST' });
        const data = await readResponse(response, '启动抖音浏览器失败');
        if (!data.ok) {
            status.textContent = data.error || data.message || '启动失败';
            button.disabled = false;
            return;
        }
        status.textContent = data.message || '请在弹出的浏览器中完成登录或验证';
        douyinLoginTimer = window.setInterval(pollDouyinLogin, 2000);
        pollDouyinLogin();
    } catch (error) {
        status.textContent = `启动失败：${error.message}`;
        button.disabled = false;
    }
}

async function pollDouyinLogin() {
    try {
        const response = await fetch(`${API_BASE}/douyin-login/status`, { cache: 'no-store' });
        const data = await readResponse(response, '读取抖音浏览器状态失败');
        byId('douyinLoginStatus').textContent = data.message || '';
        if (data.state === 'ready' && data.cookies) {
            douyinCookies = data.cookies;
            stopDouyinLoginPolling();
            showToast('抖音浏览器验证完成，下一次提交会携带本机登录态', 'success');
        } else if (['failed', 'timeout'].includes(data.state)) {
            stopDouyinLoginPolling();
        }
    } catch {
        byId('douyinLoginStatus').textContent = '状态读取失败，正在重试…';
    }
}

function stopDouyinLoginPolling() {
    if (douyinLoginTimer !== null) {
        window.clearInterval(douyinLoginTimer);
        douyinLoginTimer = null;
    }
    byId('douyinLoginBtn').disabled = false;
}

function toggleScreenshotSettings() {
    const enabled = byId('includeScreenshots').checked;
    byId('screenshotInterval').disabled = !enabled;
    byId('screenshotIntervalField').classList.toggle('is-muted', !enabled);
}

const WHISPER_MODEL_SIZES = {
    tiny: '~75MB',
    base: '~142MB',
    small: '~466MB',
    medium: '~1.5GB',
    'large-v3': '~3.1GB',
    turbo: '~1.6GB',
    'belle-turbo-zh': '~0.8GB',
    'paraformer-zh': '~0.5GB'
};

let whisperFallbackNotified = false;

function snapshotWhisperLabels() {
    Array.from(byId('whisperModel').options).forEach((option) => {
        option.dataset.baseLabel = option.textContent;
    });
}

async function refreshWhisperModelHints() {
    try {
        const response = await fetch(`${API_BASE}/whisper-models`, { cache: 'no-store' });
        const data = await readResponse(response, '读取模型状态失败');
        const byIdMap = {};
        (data.models || []).forEach((model) => { byIdMap[model.id] = model; });
        Array.from(byId('whisperModel').options).forEach((option) => {
            const model = byIdMap[option.value];
            const baseLabel = option.dataset.baseLabel || option.textContent;
            if (!model) return;
            option.dataset.status = model.status || 'missing';
            const size = WHISPER_MODEL_SIZES[option.value] || '';
            if (model.status === 'cached') {
                option.textContent = `${baseLabel}（已缓存）`;
            } else if (model.status === 'incomplete') {
                option.textContent = `${baseLabel}（缓存不完整，将自动补全）`;
            } else {
                option.textContent = `${baseLabel}（未缓存，首次使用需下载 ${size}）`;
            }
        });
    } catch {
        // 后端不可达时保持默认文案
    }
}

function formatBytes(bytes) {
    if (!bytes) return '0 MB';
    return `${(bytes / 1024 / 1024).toFixed(bytes > 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

// ---- Whisper 模型手动导入（大模型下载慢/反复失败时的替代方案）----
// 约定：把该模型的权重文件放入 workspace/_model_cache/manual/{model}/，
// 后端实时扫描该目录，放入后自动识别为「已缓存」。
// 需要哪些文件、去哪个仓库下载由 /api/whisper-models/manual-folder 给出
// （词表文件名各仓库不统一，vocabulary.txt / vocabulary.json 都算数）。
const MANUAL_IMPORT_POLL_MS = 5000;
const MANUAL_IMPORT_POLL_MAX_TICKS = 24; // 约 2 分钟后停止轮询
let manualImportPollTimer = null;
let manualImportPollRemaining = 0;

function stopManualImportPolling() {
    if (manualImportPollTimer) {
        window.clearInterval(manualImportPollTimer);
        manualImportPollTimer = null;
    }
}

function startManualImportPolling(modelId) {
    stopManualImportPolling();
    manualImportPollRemaining = MANUAL_IMPORT_POLL_MAX_TICKS;
    manualImportPollTimer = window.setInterval(async () => {
        manualImportPollRemaining -= 1;
        if (isTaskActive || manualImportPollRemaining <= 0) {
            stopManualImportPolling();
            return;
        }
        await refreshWhisperModelHints();
        const option = byId('whisperModel').selectedOptions[0];
        if (option && option.value === modelId && option.dataset.status === 'cached') {
            stopManualImportPolling();
            showToast(`已识别手动导入的模型文件（${modelId}）`, 'success');
        }
    }, MANUAL_IMPORT_POLL_MS);
}

async function requestManualImportGuide(modelId, openFolder) {
    const response = await fetch(`${API_BASE}/whisper-models/manual-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId, open: openFolder })
    });
    return readResponse(response, '读取模型导入信息失败');
}

async function manualImportWhisperModel() {
    const option = byId('whisperModel').selectedOptions[0];
    if (!option) return;
    const modelId = option.value;
    const modelLabel = (option.dataset.baseLabel || option.textContent).split('（')[0];
    let guide;
    try {
        // 文件清单与仓库地址以后端为准：词表文件名各仓库不统一，turbo 系也不在 Systran 仓
        guide = await requestManualImportGuide(modelId, false);
    } catch (error) {
        showToast(error.message || '读取模型导入信息失败', 'error');
        return;
    }
    const guideSteps = guide.folders
        .map(
            (folder, index) =>
                `${index + 1}. ${folder.label}\n`
                + `    下载这些文件（不要改文件名）：${folder.files.join(' / ')}\n`
                + `    下载页：${folder.download_url}\n`
                + `    放入：${folder.path}`
        )
        .join('\n');
    const confirmed = window.confirm(
        `将为模型「${modelLabel}」打开手动导入文件夹。\n\n`
        + (guide.folders.length > 1 ? '这个模型由几个组件组成，逐个放好：\n' : '步骤：\n')
        + `${guideSteps}\n\n`
        + '文件就位后程序几秒内自动识别，下拉框会显示「已缓存」。\n\n'
        + '现在打开文件夹吗？'
    );
    if (!confirmed) return;
    try {
        const data = await requestManualImportGuide(modelId, true);
        if (data.opened) {
            showToast(`已打开导入文件夹：${data.open_path}`, 'success');
        } else {
            window.prompt('未能自动打开文件夹，请手动前往以下路径放入模型文件：', data.open_path);
        }
        startManualImportPolling(modelId);
    } catch (error) {
        showToast(error.message || '打开模型文件夹失败', 'error');
    }
}

// ---- 未缓存模型的提交弹窗：手动导入优先，也可在弹窗里自动下载 ----
// 以前只是 window.confirm 问一句"是否继续下载"，用户确认后任务在后台静默下载
// 几百 MB 到几 GB，进度条停在 38% 不动，分不清是在下载还是卡死；下载失败还会
// 顺着任务一起失败。现在把这一步提到提交之前，进度和失败都只影响这个弹窗。
let modelDialogModel = '';
let modelDialogStatus = 'missing';
let modelDialogResolve = null;
let modelDialogJobId = '';
let modelDialogPollTimer = null;
let modelDialogPollErrors = 0;

function showUncachedModelHint() {
    const option = byId('whisperModel').selectedOptions[0];
    if (!option || option.dataset.status === 'cached') return;
    const label = (option.dataset.baseLabel || option.textContent).split('（')[0];
    const size = WHISPER_MODEL_SIZES[option.value] || '';
    showToast(
        `「${label}」尚未完整下载${size ? `（约 ${size}）` : ''}；开始生成时可选择手动导入或自动下载`,
        'info'
    );
}

function promptModelDownload(modelId, status) {
    const option = byId('whisperModel').selectedOptions[0];
    if (!option) return Promise.resolve('cancel');
    const label = (option.dataset.baseLabel || option.textContent).split('（')[0];
    const size = WHISPER_MODEL_SIZES[modelId] || '';
    modelDialogModel = modelId;
    modelDialogStatus = status || 'missing';
    modelDialogJobId = '';
    byId('modelDownloadTitle').textContent = status === 'incomplete'
        ? '转写模型缓存不完整'
        : '转写模型尚未下载';
    byId('modelDownloadIntro').textContent = status === 'incomplete'
        ? `所选模型「${label}」的缓存不完整${size ? `（完整模型约 ${size}）` : ''}。`
            + '自动下载会补全缺失文件；也可以按「打开导入文件夹」的清单手动放好完整文件。'
        : `所选模型「${label}」还没有下载${size ? `（约 ${size}）` : ''}。`
            + '建议先手动导入：打开文件夹后按清单放入文件，程序几秒内自动识别。'
            + '也可以让程序自动下载，进度会显示在这里。';
    byId('modelDownloadSteps').hidden = true;
    byId('modelDownloadSteps').textContent = '';
    byId('modelDownloadProgressWrap').hidden = true;
    byId('modelDownloadBar').style.width = '0%';
    byId('modelDownloadProgressText').textContent = '';
    byId('modelDownloadError').hidden = true;
    byId('modelDownloadError').textContent = '';
    byId('modelManualBtn').disabled = false;
    byId('modelManualResumeBtn').hidden = true;
    byId('modelManualResumeBtn').disabled = false;
    byId('modelAutoBtn').disabled = false;
    byId('modelAutoBtn').textContent = '自动下载并继续';
    byId('modelCancelBtn').disabled = false;
    byId('modelCancelBtn').textContent = '取消';
    byId('modelDownloadModal').hidden = false;
    return new Promise((resolve) => {
        modelDialogResolve = resolve;
    });
}

function closeModelDownloadDialog(result) {
    stopModelDialogPolling();
    byId('modelDownloadModal').hidden = true;
    const resolve = modelDialogResolve;
    modelDialogResolve = null;
    if (resolve) resolve(result);
}

function modelDialogError(message) {
    const error = byId('modelDownloadError');
    error.textContent = message;
    error.hidden = false;
}

async function openModelImportFromDialog() {
    const modelId = modelDialogModel;
    if (!modelId) return;
    byId('modelDownloadError').hidden = true;
    const button = byId('modelManualBtn');
    button.disabled = true;
    try {
        const guide = await requestManualImportGuide(modelId, false);
        const steps = guide.folders
            .map(
                (folder, index) =>
                    `${index + 1}. ${folder.label}\n`
                    + `   文件：${folder.files.join(' / ')}\n`
                    + `   下载页：${folder.download_url}\n`
                    + `   放入：${folder.path}`
            )
            .join('\n\n');
        const block = byId('modelDownloadSteps');
        block.textContent = steps;
        block.hidden = false;
        const data = await requestManualImportGuide(modelId, true);
        if (!data.opened) {
            modelDialogError(`未能自动打开文件夹，请手动前往：${data.open_path}`);
        }
        byId('modelManualResumeBtn').hidden = false;
        startManualImportPolling(modelId);
    } catch (error) {
        modelDialogError(error.message || '读取模型导入信息失败');
    } finally {
        button.disabled = false;
    }
}

async function resumeAfterManualImport() {
    const button = byId('modelManualResumeBtn');
    button.disabled = true;
    try {
        await refreshWhisperModelHints();
        const option = byId('whisperModel').selectedOptions[0];
        if (
            option
            && option.value === modelDialogModel
            && option.dataset.status === 'cached'
        ) {
            closeModelDownloadDialog('ready');
            showToast('已识别到模型文件，继续生成', 'success');
            return;
        }
        modelDialogError(
            '还没有识别到完整模型文件。请确认文件名没有改、文件已放进上面列出的目录；'
            + '放好后程序会在几秒内自动刷新，也可以再点一次「已放好，继续生成」。'
        );
    } finally {
        button.disabled = false;
    }
}

async function startAutoModelDownload() {
    const modelId = modelDialogModel;
    if (!modelId || modelDialogJobId) return;
    byId('modelDownloadError').hidden = true;
    byId('modelDownloadSteps').hidden = true;
    byId('modelDownloadProgressWrap').hidden = false;
    byId('modelDownloadProgressText').textContent = '正在创建下载任务…';
    byId('modelDownloadBar').style.width = '0%';
    byId('modelAutoBtn').disabled = true;
    byId('modelAutoBtn').textContent = '正在下载…';
    byId('modelManualBtn').disabled = true;
    byId('modelManualResumeBtn').disabled = true;
    try {
        const response = await fetch(`${API_BASE}/whisper-models/download`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: modelId })
        });
        const job = await readResponse(response, '启动模型下载失败');
        if (job.state === 'completed') {
            await finishAutoModelDownload(job);
            return;
        }
        modelDialogJobId = job.job_id;
        applyModelDownloadProgress(job);
        modelDialogPollErrors = 0;
        modelDialogPollTimer = window.setInterval(pollModelDownloadJob, 800);
    } catch (error) {
        autoDownloadFailed(error.message || '启动模型下载失败');
    }
}

async function pollModelDownloadJob() {
    if (!modelDialogJobId) return;
    try {
        const response = await fetch(
            `${API_BASE}/whisper-models/download/${encodeURIComponent(modelDialogJobId)}`,
            { cache: 'no-store' }
        );
        const job = await readResponse(response, '读取下载进度失败');
        modelDialogPollErrors = 0;
        applyModelDownloadProgress(job);
        if (job.state === 'completed') {
            await finishAutoModelDownload(job);
        } else if (job.state === 'failed') {
            autoDownloadFailed(job.error || '自动下载失败');
        } else if (job.state === 'cancelled') {
            stopModelDialogPolling();
            closeModelDownloadDialog('cancel');
            showToast('模型下载已取消', 'info');
        }
    } catch (error) {
        modelDialogPollErrors += 1;
        if (modelDialogPollErrors >= 3) {
            autoDownloadFailed(error.message || '读取下载进度失败');
        }
    }
}

function applyModelDownloadProgress(job) {
    const total = Number(job.total) || 0;
    const downloaded = Number(job.downloaded) || 0;
    const bar = byId('modelDownloadBar');
    const label = byId('modelDownloadProgressText');
    if (total > 0) {
        bar.classList.remove('is-indeterminate');
        bar.style.width = `${Math.max(1, Math.min(100, Math.round(downloaded / total * 100)))}%`;
    } else if (job.state === 'downloading' || job.state === 'queued') {
        bar.classList.add('is-indeterminate');
    }
    if (job.state === 'queued') {
        label.textContent = '已加入下载队列，前面的下载完成后开始…';
        return;
    }
    if (!job.file) {
        label.textContent = job.message || '正在准备下载…';
        return;
    }
    const count = Number(job.file_count) || 0;
    const index = Number(job.file_index) || 0;
    const prefix = count > 1 ? `第 ${index}/${count} 个文件 · ` : '';
    label.textContent = total > 0
        ? `${prefix}${job.file} · ${formatBytes(downloaded)} / ${formatBytes(total)}`
        : `${prefix}${job.file} · 已下载 ${formatBytes(downloaded)}`;
}

async function finishAutoModelDownload(job) {
    stopModelDialogPolling();
    modelDialogJobId = '';
    byId('modelDownloadBar').classList.remove('is-indeterminate');
    byId('modelDownloadBar').style.width = '100%';
    byId('modelDownloadProgressText').textContent = job.warning
        ? `下载完成（${job.warning}）`
        : '下载完成，正在重新检查模型…';
    await refreshWhisperModelHints();
    const option = byId('whisperModel').selectedOptions[0];
    const status = option ? option.dataset.status : '';
    // paraformer 的标点模型失败只影响标点，asr+vad 齐了就能转写；后端会在 warning 里说明
    const usable = status === 'cached' || Boolean(job.warning && status === 'incomplete');
    if (option && option.value === modelDialogModel && usable) {
        closeModelDownloadDialog('ready');
        showToast(
            job.warning ? `模型已可用（${job.warning}），继续生成` : '模型已下载完成，继续生成笔记',
            'success'
        );
    } else {
        autoDownloadFailed('下载结束但模型状态还不是「已缓存」，请改用手动导入');
    }
}

function autoDownloadFailed(message) {
    stopModelDialogPolling();
    modelDialogJobId = '';
    byId('modelDownloadBar').classList.remove('is-indeterminate');
    modelDialogError(
        `${message}\n可点「手动导入（推荐）」按清单手动放好文件；网络恢复后也可以重试自动下载。`
    );
    byId('modelAutoBtn').disabled = false;
    byId('modelAutoBtn').textContent = '重试自动下载';
    byId('modelManualBtn').disabled = false;
    byId('modelManualResumeBtn').disabled = false;
    byId('modelCancelBtn').disabled = false;
}

function stopModelDialogPolling() {
    if (modelDialogPollTimer) {
        window.clearInterval(modelDialogPollTimer);
        modelDialogPollTimer = null;
    }
}

async function cancelModelDownloadDialog() {
    if (modelDialogJobId) {
        const jobId = modelDialogJobId;
        stopModelDialogPolling();
        modelDialogJobId = '';
        try {
            await fetch(
                `${API_BASE}/whisper-models/download/${encodeURIComponent(jobId)}/cancel`,
                { method: 'POST' }
            );
        } catch {
            // 服务不可达时下载进程也会在下一块检查到取消事件；这里不阻塞关闭弹窗
        }
        closeModelDownloadDialog('cancel');
        showToast('模型下载已取消', 'info');
        return;
    }
    closeModelDownloadDialog('cancel');
}

function normalizeScreenshotInterval() {
    const input = byId('screenshotInterval');
    const value = Math.min(300, Math.max(5, Number.parseInt(input.value, 10) || 30));
    input.value = String(value);
    return value;
}

async function startSummary(options = {}) {
    if (isSubmitting || isTaskActive || modelDialogResolve) {
        showToast('已有任务正在处理中', 'info');
        return;
    }
    flushPendingPrefs();   // 本次提交用的设置必须同步落盘，不能留在防抖里
    if (options.outputMode) setOutputMode(options.outputMode);
    const transcriptOnly = options.transcriptOnly ?? isTranscriptMode();

    const resumeTaskId = options.resumeCurrent ? currentTaskId : null;
    const retranscribe = Boolean(options.retranscribe);
    const selectedMode = document.querySelector('input[name="processingMode"]:checked')?.value || 'restart';
    const forceRestart = Boolean(options.forceRestart || (!resumeTaskId && selectedMode === 'restart'));
    const request = validateAndBuildRequestBase(
        resumeTaskId,
        transcriptOnly,
        options.biliPages || null
    );
    if (!request) return;
    // 所选 Whisper 模型未完整缓存时，先弹窗决定手动导入还是自动下载。
    // 以下情况跳过：有可复用的转录且这次不从头跑（不用 Whisper）、明显走平台字幕的提交
    // （B 站已填凭据、抖音已验证）。没有 resumeTaskId 时哪怕模式选了“复用”也会走转写，
    // 所以不能只按 forceRestart 判断。
    if ((!resumeTaskId || forceRestart) && !taskWillLikelyUseSubtitles(request)) {
        let whisperOption = byId('whisperModel').selectedOptions[0];
        if (whisperOption && !whisperOption.dataset.status) {
            // 页面刚打开时状态还没回来：先刷新一次，别让“没查到状态”变成静默下载
            await refreshWhisperModelHints();
            whisperOption = byId('whisperModel').selectedOptions[0];
        }
        const status = whisperOption ? whisperOption.dataset.status : 'missing';
        const modelId = whisperOption ? whisperOption.value : '';
        if (
            whisperOption
            && status
            && status !== 'cached'
            && modelId
        ) {
            const decision = await promptModelDownload(modelId, status);
            if (decision !== 'ready') {
                showToast('已取消，任务未提交', 'info');
                return;
            }
        }
    }

    // B 站链接且未填写凭据时，询问是否先补充（AI 字幕需要登录态）
    if (
        !options.skipBiliPrompt
        && !biliPromptDismissed
        && request.sourceType !== 'local'
        && isBilibiliUrl(request.videoUrl)
        && !hasBiliCredentials()
    ) {
        updateBiliHint(true);
        if (window.confirm('检测到 B 站链接。填写访问凭据可优先使用 AI 字幕（更快、更准确）。是否现在填写？')) {
            revealBiliCredentials();
            return;
        }
        biliPromptDismissed = true;
        updateBiliHint();
    }

    resetTaskView();
    const isFileSource = request.sourceType === 'local' || request.sourceType === 'subtitle';
    setSubmitting(true, isFileSource ? '正在上传' : '正在提交');

    try {
        const videoUrl = request.videoUrl;
        let uploadTaskId = null;

        if (isFileSource && !resumeTaskId) {
            addLog(request.sourceType === 'subtitle' ? '正在上传字幕文件' : '正在上传本地视频');
            // 仅转录不会走截图阶段，上传时就不必让后端保留视频轨；字幕导入没有媒体可截
            const wantScreenshots = request.sourceType !== 'subtitle'
                && !request.transcriptOnly && byId('includeScreenshots').checked;
            const wantOcr = request.sourceType !== 'subtitle'
                && byId('ocrHardsub').checked;
            const uploadResult = await uploadLocalFile(
                request.file, wantScreenshots, wantOcr
            );
            // 文件位置由 upload_task_id 的任务记录携带；video_url 只放网络链接
            uploadTaskId = uploadResult.task_id;
            addLog(`上传完成：${uploadResult.filename || request.file.name}`, 'success');
        }

        const config = buildSummarizeConfig(
            videoUrl, uploadTaskId, resumeTaskId, forceRestart, transcriptOnly,
            retranscribe, {
                biliPages: request.biliPages,
                ocrHardsub: options.ocrHardsub,
                preferSubtitles: options.preferSubtitles,
                hardsubRegion: options.hardsubRegion,
            }
        );
        addLog(request.transcriptOnly
            ? '正在提交转写任务（只到字幕稿为止，不调用大模型）'
            : `正在提交总结任务 · ${request.modelConfig.name}`);
        const response = await fetch(`${API_BASE}/summarize`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(config)
        });
        const data = await readResponse(response, '提交任务失败');

        if (!data.task_id) throw new Error('后端未返回任务 ID');
        currentTaskId = data.task_id;
        setTranscriptTaskView(request.transcriptOnly);
        loadRecentTasks(true);
        if (data.reused_task_id) addLog(`已复用任务 ${data.reused_task_id} 的中间结果`, 'success');
        addLog(`任务已创建：${currentTaskId}`, 'success');
        // 只记提交成功的链接：失败/取消的提交不该进历史
        rememberLink(request.videoUrl);
        setTaskActive(true);
        startElapsedTimer(0);
        setTaskState('processing', '处理中');
        setSubmitting(false, '处理中');
        schedulePoll(currentTaskId, 0);
    } catch (error) {
        if (resumeTaskId) currentTaskId = resumeTaskId;
        setSubmitting(false);
        failTask(error.message || '提交失败，请确认本地后端已启动');
    }
}

function validateAndBuildRequestBase(
    resumeTaskId = null,
    transcriptOnlyOverride = null,
    biliPagesOverride = null
) {
    const sourceType = byId('sourceType').value;
    const transcriptOnly = transcriptOnlyOverride ?? isTranscriptMode();
    const modelConfig = transcriptOnly ? null : getSelectedModelConfig();
    const apiKey = typedApiKey();

    // 仅转录路线不调用大模型：档案与 Key 都不是这条路的必要条件
    if (!transcriptOnly) {
        if (!modelConfig) return validationError('请选择有效的模型档案');
        if (!modelConfig.model) return validationError('请输入模型 ID');
        if (!modelConfig.baseUrl) return validationError('请输入 API Base URL');
        if (!apiKey && !hasReusableKey()) {
            return validationError(`请输入「${modelConfig.profileLabel}」的 API Key，或点「保存到本机」后复用`);
        }
    }

    if (sourceType === 'local' || sourceType === 'subtitle') {
        const isSubtitle = sourceType === 'subtitle';
        const file = byId('localFile').files[0];
        if (resumeTaskId) return { sourceType, file: null, videoUrl: '', modelConfig, transcriptOnly };
        if (!file) {
            return validationError(isSubtitle ? '请选择字幕文件（.srt / .vtt）' : '请选择本地视频文件');
        }
        if (file.size > (isSubtitle ? maxSubtitleBytes : maxUploadBytes)) {
            return validationError(`文件不能超过 ${isSubtitle ? maxSubtitleLabel : maxUploadLabel}`);
        }
        return { sourceType, file, videoUrl: '', modelConfig, transcriptOnly };
    }

    const videoUrl = normalizeVideoInput(byId('videoUrl').value);
    if (!videoUrl) return validationError('请输入有效链接，或包含 B 站链接 / BV 号的分享文本');
    byId('videoUrl').value = videoUrl;
    // 链接和选集一起取快照，不能等模型确认弹窗关闭后再读取另一个面板。
    let biliPages = resumeTaskId && videoUrl === currentTaskSourceUrl ? currentTaskBiliPages : null;
    if (Array.isArray(biliPagesOverride) && biliPagesOverride.length) {
        // 框选针对的是一条具体的预览画面：即使分 P 面板里勾了别的集，也只按画面对应的那一 P 重跑。
        biliPages = [...new Set(
            biliPagesOverride
                .map((value) => Number(value))
                .filter((value) => Number.isInteger(value) && value > 0)
        )];
    } else if (biliPagesPanelVisible(videoUrl)) {
        biliPages = checkedBiliPages();
        if (!biliPages.length) return validationError('请至少勾选一个分 P');
    }
    return { sourceType, file: null, videoUrl, modelConfig, transcriptOnly, biliPages };
}

// 宽松识别：完整 http(s) 链接原样返回；否则从分享文本提取 B 站/抖音链接（可缺省 scheme），
// 或裸 BV/av 号补全为视频页 URL；无法识别返回 null。与后端 normalize_video_input 同语义。
function normalizeVideoInput(raw) {
    const value = (raw || '').trim();
    if (!value) return null;
    try {
        const parsed = new URL(value);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return value;
    } catch { /* 非完整链接，走下方提取 */ }
    const link = value.match(/(?:https?:\/\/)?(?:www\.|m\.|v\.)?(?:bilibili\.com|b23\.tv|douyin\.com|iesdouyin\.com)\/\S+/i);
    if (link) {
        const cleaned = link[0].replace(/[.,;:!?。，；：！？、）】」』”/]+$/, '');
        return cleaned.startsWith('http') ? cleaned : `https://${cleaned}`;
    }
    const bv = value.match(/BV[0-9A-Za-z]{10}/);
    if (bv) return `https://www.bilibili.com/video/${bv[0]}`;
    const av = value.match(/av(\d+)/i);
    if (av) return `https://www.bilibili.com/video/av${av[1]}`;
    return null;
}

function validationError(message) {
    showToast(message, 'error');
    return null;
}

// 流水线概览跟着开关走：这一级这次不会执行，就压暗它，别让用户以为还在跑。
// 每一步各有自己的状态来源：1=平台字幕开关，2=硬字幕开关，
// 3=兜底（前面还有来源时退成"待命"，但永远不会被跳过），4=输出类型（只出字幕稿时不调用大模型）。
function setPipelineStepState(ids, state) {
    ids.forEach((id) => {
        const element = byId(id);
        if (!element) return;
        element.classList.toggle('is-off', state === 'off');
        element.classList.toggle('is-standby', state === 'standby');
        // 序号颜色也跟着状态走：绿＝这一级会执行，蓝（fallback）＝可选 / 兜底
        if (element.classList.contains('pipeline-index')) {
            element.classList.toggle('is-on', state === 'on');
        }
    });
}

function applyPipelineHints() {
    const subtitleOn = byId('preferSubtitles') ? byId('preferSubtitles').checked : true;
    const hardsubOn = byId('ocrHardsub') ? byId('ocrHardsub').checked : false;
    setPipelineStepState(
        ['pipelineSubtitleIndex', 'pipelineSubtitleStep'],
        subtitleOn ? 'on' : 'off'
    );
    setPipelineStepState(
        ['pipelineHardsubIndex', 'pipelineHardsubStep'],
        hardsubOn ? 'on' : 'off'
    );
    // 音频转写是兜底：前面只要还有一个来源在用，它就退成「待命」；
    // 两个来源都关了它才是这次的主力，绝不能压暗
    setPipelineStepState(
        ['pipelineAsrIndex', 'pipelineAsrStep'],
        (subtitleOn || hardsubOn) ? 'standby' : 'on'
    );
    setPipelineStepState(
        ['pipelineNoteIndex', 'pipelineNoteStep'],
        isTranscriptMode() ? 'off' : 'on'
    );
}

function buildSummarizeConfig(
    videoUrl, uploadTaskId, resumeTaskId = null, forceRestart = false, transcriptOnly = false,
    retranscribe = false, overrides = {}
) {
    const config = {
        video_url: videoUrl,
        prefer_subtitles: overrides.preferSubtitles ?? byId('preferSubtitles').checked,
        whisper_model: byId('whisperModel').value,
        use_gpu: byId('useGpu').checked,
        processing_mode: forceRestart ? 'restart' : 'reuse'
    };
    // 分 P 面板可见时显式下发勾选页码（全选也下发：显式指定优先于 URL ?p=N 规则）
    if (videoUrl && overrides.biliPages?.length) config.bilibili_pages = overrides.biliPages;

    if (transcriptOnly) {
        // 这条路上根本没有大模型调用：llm_config 是后端模型的必填字段，给空对象即可，
        // 笔记风格、推理强度和截图字段都不下发
        config.output = 'transcript';
        config.llm_config = {};
    } else {
        const modelConfig = getSelectedModelConfig();
        const typedKey = typedApiKey();
        const llmConfig = {
            model_type: modelConfig.provider,
            base_url: modelConfig.baseUrl,
            model: modelConfig.model
        };
        if (typedKey) llmConfig.api_key = typedKey;
        config.screenshot_interval = normalizeScreenshotInterval();
        config.include_screenshots = byId('includeScreenshots').checked;
        config.summary_style = byId('summaryStyle').value;
        config.reasoning_effort = byId('reasoningEffort').value;
        config.llm_config = llmConfig;
    }

    // 硬字幕直读与输出模式无关：仅转录模式同样能省掉一次 ASR
    config.ocr_hardsub = overrides.ocrHardsub ?? byId('ocrHardsub').checked;
    // 手动框选的区域只对这次提交生效；后端会随任务落盘，重开任务时前端再回填
    if (overrides.hardsubRegion) config.hardsub_region = overrides.hardsubRegion;

    // 平台字幕（B 站 AI 字幕 / 抖音）两条路都要靠凭据，与是否调用大模型无关
    const sessdata = byId('sessdata').value.trim();
    if (sessdata) {
        config.bilibili_cookie = {
            sessdata,
            bili_jct: byId('biliJct').value.trim(),
            buvid3: byId('buvid3').value.trim()
        };
    }
    if (douyinCookies) {
        config.douyin_cookie = douyinCookies;
    }
    if (uploadTaskId) config.upload_task_id = uploadTaskId;
    if (resumeTaskId && !forceRestart) config.resume_task_id = resumeTaskId;
    if (retranscribe) config.retranscribe = true;
    return config;
}

async function uploadLocalFile(file, includeScreenshots = false, ocrHardsub = false) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('include_screenshots', includeScreenshots ? '1' : '0');
    formData.append('ocr_hardsub', ocrHardsub ? '1' : '0');
    const response = await fetch(`${API_BASE}/upload`, { method: 'POST', body: formData });
    return readResponse(response, '上传失败');
}

function schedulePoll(taskId, delay = POLL_DELAY_MS) {
    stopPolling();
    pollTimer = window.setTimeout(() => pollTask(taskId), delay);
}

async function pollTask(taskId) {
    pollTimer = null;
    try {
        const response = await fetchWithTimeout(
            `${API_BASE}/task/${encodeURIComponent(taskId)}`,
            { cache: 'no-store' },
            POLL_TIMEOUT_MS
        );
        const task = await readResponse(response, '读取任务状态失败');
        if (taskId !== currentTaskId) return; // 切换任务后，丢弃旧轮询的迟到响应
        pollErrorCount = 0;
        syncTaskContext(task);
        syncElapsedTimer(task.elapsed_seconds);
        byId('networkState').textContent = task.step === 6
            ? task.progress_message || '模型正在生成笔记'
            : '连接正常';
        byId('networkState').classList.remove('network-warning');

        updateProgress(task.progress);
        updateStep(task.step, task.step_name);
        renderTaskAdvisory(task.advisory);
        if (Array.isArray(task.logs)) updateLogs(task.logs);
        maybeShowAsrModelAdvice(task);
        updateLiveTranscript(task);

        if (task.status === 'completed') {
            await completeTask(task.result, task.elapsed_seconds, task.download_name, task);
            return;
        }
        if (task.status === 'failed') {
            failTask(task.error || '后端未提供失败原因', task.elapsed_seconds);
            return;
        }
        if (task.status === 'cancelled') {
            markTaskCancelled(
                '任务已取消；已生成的中间文件仍保留在工作目录',
                task.elapsed_seconds
            );
            return;
        }
        schedulePoll(taskId);
    } catch (error) {
        if (taskId !== currentTaskId) return;
        pollErrorCount += 1;
        byId('networkState').textContent = `连接异常，重试 ${pollErrorCount}/${MAX_POLL_ERRORS}`;
        byId('networkState').classList.add('network-warning');
        addLog(`状态连接异常：${error.message}`, 'warning');

        if (pollErrorCount >= MAX_POLL_ERRORS) {
            failTask(`连续 ${MAX_POLL_ERRORS} 次无法读取任务状态。请确认本地后端仍在运行，然后重新提交。`);
            return;
        }
        schedulePoll(taskId, Math.min(POLL_DELAY_MS * pollErrorCount, 8000));
    }
}

function stopPolling() {
    if (pollTimer !== null) window.clearTimeout(pollTimer);
    pollTimer = null;
}

function resetElapsedTimer() {
    stopElapsedTimer(0);
    elapsedBaseSeconds = 0;
    elapsedSyncedAt = Date.now();
    renderElapsedTime(0);
}

function startElapsedTimer(initialSeconds = 0) {
    stopElapsedTimer(initialSeconds);
    elapsedBaseSeconds = Math.max(0, Number(initialSeconds) || 0);
    elapsedSyncedAt = Date.now();
    renderElapsedTime(elapsedBaseSeconds);
    elapsedTimer = window.setInterval(() => {
        const seconds = elapsedBaseSeconds + (Date.now() - elapsedSyncedAt) / 1000;
        renderElapsedTime(seconds);
    }, 500);
}

function syncElapsedTimer(rawSeconds) {
    const seconds = Number(rawSeconds);
    if (!Number.isFinite(seconds) || seconds < 0) return;
    elapsedBaseSeconds = seconds;
    elapsedSyncedAt = Date.now();
    renderElapsedTime(seconds);
}

function stopElapsedTimer(finalSeconds = null) {
    if (elapsedTimer !== null) window.clearInterval(elapsedTimer);
    elapsedTimer = null;
    if (finalSeconds !== null) syncElapsedTimer(finalSeconds);
}

function renderElapsedTime(rawSeconds) {
    const total = Math.max(0, Math.floor(Number(rawSeconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    byId('elapsedTime').textContent = hours
        ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
        : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function resetTaskView() {
    stopPolling();
    resetElapsedTimer();
    setTaskActive(false);
    pollErrorCount = 0;
    whisperFallbackNotified = false;
    currentTaskId = null;
    currentMarkdown = '';
    currentHtml = '';
    currentDownloadName = '';
    currentMedia = null;
    currentSourceUrl = '';
    currentTaskSourceUrl = '';
    currentTaskBiliPages = null;
    currentTaskSourceType = 'url';
    currentHardsubRegion = null;
    closeHardsubRegionEditor();
    resetResultPlayer();
    transcriptRows = [];
    activeTranscriptRow = null;
    liveTranscriptState.finalTaskId = null;
    resetLiveTranscript();
    const mediaPanel = byId('resultMediaPanel');
    if (mediaPanel) mediaPanel.hidden = true;
    setTranscriptTaskView(false);
    setResultLayout();
    showTaskIsland();
    byId('resultArea').hidden = true;
    syncPreviewLayout();
    byId('taskError').hidden = true;
    byId('downloadMdBtn').disabled = true;
    byId('copyNoteBtn').disabled = true;
    byId('regenerateBtn').disabled = true;
    byId('outputNotice').hidden = true;
    byId('outputPath').textContent = '';
    byId('taskDirPath').textContent = '';
    renderTaskAdvisory(null);
    byId('networkState').textContent = '准备提交';
    byId('networkState').classList.remove('network-warning');
    clearLogs();
    updateProgress(0);
    updateStep(0);
    setTaskState('processing', '准备中');
    updateHardsubRegionButton();
}

// 结果区标题、复制按钮文案与进度步数都跟着"这一条是字幕稿还是笔记"变
function setTranscriptTaskView(on) {
    isTranscriptTask = Boolean(on);
    byId('progressArea').classList.toggle('transcript-mode', isTranscriptTask);
    byId('resultTitle').textContent = isTranscriptTask ? '字幕稿（带时间轴）' : '视频笔记';
    byId('copyNoteBtn').textContent = isTranscriptTask ? '复制字幕稿' : '复制笔记';
    const timelineField = byId('transcriptTimelineField');
    if (timelineField) timelineField.hidden = !isTranscriptTask;
    byId('regenerateBtn').textContent = isTranscriptTask ? '基于字幕稿生成笔记' : '基于转录重新生成';
}

async function completeTask(result, elapsedSeconds = null, downloadName = '', taskContext = null) {
    dismissAsrModelAdvice();
    stopPolling();
    currentDownloadName = typeof downloadName === 'string' ? downloadName.trim() : '';
    stopElapsedTimer(elapsedSeconds ?? result?.processing_seconds ?? null);
    if (!await showResult(result, taskContext)) return;
    markLiveTranscriptFinished();
    setTaskActive(false);
    updateProgress(100);
    updateStep(7);
    byId('regenerateBtn').disabled = false;
    setTaskState('completed', isTranscriptTask ? '转录完成' : '已完成');
    // 完成后胶囊留一会再收走：用户能看到收尾的那一刻，又不必为此一直占着窗口
    showTaskIsland({ autoHide: 6000 });
    byId('networkState').textContent = '任务完成';
    addLog(isTranscriptTask ? '带时间轴字幕稿已生成' : '视频笔记已生成', 'success');
    setSubmitButton(false, isTranscriptTask ? '再次转写' : '再次生成');
    showToast(isTranscriptTask ? '字幕稿已生成' : '视频笔记已生成', 'success');
    loadRecentTasks(true);
    // 任务期间可能下载/补全了 Whisper 模型，自动纠正下拉框缓存状态，避免下次提交误弹确认
    refreshWhisperModelHints();
}

function failTask(message, elapsedSeconds = null) {
    dismissAsrModelAdvice();
    stopPolling();
    stopElapsedTimer(elapsedSeconds);
    setTaskActive(false);
    setTaskState('failed', '失败');
    // 失败要动手：直接摊开，别让错误和「从断点继续」藏在胶囊里
    showTaskIsland({ expand: true });
    byId('taskError').hidden = false;
    byId('taskErrorMessage').textContent = message;
    byId('networkState').textContent = '任务已停止';
    addLog(`任务失败：${message}`, 'error');
    setSubmitButton(false, '重新提交');
    showToast(message, 'error');
    loadRecentTasks(true);
    refreshWhisperModelHints();
}

async function cancelCurrentTask() {
    if (!currentTaskId || !isTaskActive || isCancelling) return;
    if (!window.confirm('取消当前任务？已生成的音频和转录文件会保留。')) return;

    isCancelling = true;
    const button = byId('cancelTaskBtn');
    button.disabled = true;
    button.textContent = '正在取消';
    let requestSent = false;
    try {
        const response = await fetch(`${API_BASE}/task/${encodeURIComponent(currentTaskId)}/cancel`, {
            method: 'POST'
        });
        const data = await readResponse(response, '取消任务失败');
        requestSent = true;
        if (data.status === 'cancelled') {
            markTaskCancelled(
                '任务已取消；已生成的中间文件仍保留在工作目录',
                data.elapsed_seconds
            );
        } else {
            setTaskState('processing', '取消中');
            byId('networkState').textContent = '等待当前步骤停止';
            addLog('取消请求已发送；任务已停止，后台的下载 / 转写线程会在当前这一段结束后退出', 'warning');
            showToast('取消请求已发送', 'info');
        }
    } catch (error) {
        showToast(`取消失败：${error.message}`, 'error');
        button.disabled = false;
    } finally {
        isCancelling = false;
        button.textContent = requestSent && isTaskActive ? '取消请求已发送' : '取消任务';
    }
}

function markTaskCancelled(message, elapsedSeconds = null) {
    dismissAsrModelAdvice();
    stopPolling();
    stopElapsedTimer(elapsedSeconds);
    setTaskActive(false);
    setTaskState('cancelled', '已取消');
    showTaskIsland({ autoHide: 6000 });
    byId('taskError').hidden = true;
    byId('networkState').textContent = '任务已取消';
    addLog(message, 'warning');
    setSubmitButton(false, '重新开始');
    showToast('任务已取消', 'info');
    loadRecentTasks(true);
    refreshWhisperModelHints();
}

function setSubmitting(active, label = '开始生成') {
    isSubmitting = active;
    setSubmitButton(active, label);
    byId('retryBtn').disabled = active;
    byId('restartBtn').disabled = active;
    byId('regenerateBtn').disabled = active || !currentMarkdown;
    setSourceControlsDisabled(active || isTaskActive);
}

function setTaskActive(active) {
    isTaskActive = active;
    setSourceControlsDisabled(active || isSubmitting);
    byId('submitBtn').disabled = active || isSubmitting;
    const cancelButton = byId('cancelTaskBtn');
    cancelButton.hidden = !active;
    cancelButton.disabled = !active || isCancelling;
    cancelButton.textContent = '取消任务';
    const island = byId('progressArea');
    if (island) island.classList.toggle('is-live', active);
    // 跑任务时空舞台让位：页面上没有视频可看，别让那块占位跟着挤一屏
    syncPreviewIdle();
}

function setSourceControlsDisabled(disabled) {
    byId('sourceType').disabled = disabled;
    byId('videoUrl').disabled = disabled;
    byId('localFile').disabled = disabled;
    byId('summaryStyle').disabled = disabled;
    byId('reasoningEffort').disabled = disabled;
    document.querySelectorAll('input[name="processingMode"], input[name="outputMode"]').forEach((input) => {
        input.disabled = disabled;
    });
}

function setSubmitButton(loading, label) {
    const button = byId('submitBtn');
    button.disabled = loading || isTaskActive;
    button.classList.toggle('is-loading', loading);
    button.querySelector('.btn-text').textContent = label;
}

// 换来源就是一次全新任务：留着「再次生成 / 重新提交」会让人以为还在接着上一个跑，
// 而它其实会拿新链接从头开始（只是文案不对，行为没错）。
function resetSubmitLabel() {
    if (isSubmitting || isTaskActive) return;
    setSubmitButton(false, isTranscriptMode() ? '开始转写' : '开始生成');
}

function setTaskState(type, text) {
    const state = byId('taskState');
    state.className = `status-badge ${type}`;
    state.textContent = text;
    const island = byId('progressArea');
    if (island) {
        island.dataset.state = type;
        island.classList.toggle('is-live', type === 'processing' && isTaskActive);
    }
}

// ---- 任务进度「灵动窗」：平时是一颗胶囊，点开才铺出步骤与运行记录 ----
const TASK_STEP_LABELS = ['读取信息', '查找字幕', '准备音频', '语音转写', '提取截图', '生成笔记'];
let taskIslandExpanded = false;
let taskIslandHideTimer = null;

function setTaskIslandExpanded(expanded) {
    const logArea = byId('logArea');
    if (taskIslandExpanded && !expanded) rememberLogPosition(logArea);
    taskIslandExpanded = Boolean(expanded);
    const body = byId('taskIslandBody');
    const toggle = byId('taskIslandToggle');
    const island = byId('progressArea');
    if (body) body.hidden = !taskIslandExpanded;
    if (toggle) toggle.setAttribute('aria-expanded', String(taskIslandExpanded));
    if (island) island.classList.toggle('is-expanded', taskIslandExpanded);
    // 折叠时 scrollHeight 为 0，展开后再跟到最新一行。
    if (taskIslandExpanded && followLogTail && logArea) logArea.scrollTop = logArea.scrollHeight;
}

// expand：一出现就摊开（失败/停止这类需要用户动手的情况）；autoHide：毫秒后自动收起。
function showTaskIsland({ expand = false, autoHide = 0 } = {}) {
    if (taskIslandHideTimer !== null) {
        window.clearTimeout(taskIslandHideTimer);
        taskIslandHideTimer = null;
    }
    const island = byId('progressArea');
    if (!island) return;
    island.hidden = false;
    setTaskIslandExpanded(expand);
    if (autoHide > 0) {
        taskIslandHideTimer = window.setTimeout(() => {
            taskIslandHideTimer = null;
            hideTaskIsland();
        }, autoHide);
    }
}

function hideTaskIsland() {
    if (taskIslandHideTimer !== null) {
        window.clearTimeout(taskIslandHideTimer);
        taskIslandHideTimer = null;
    }
    const island = byId('progressArea');
    if (island) island.hidden = true;
    setTaskIslandExpanded(false);
}

function updateProgress(rawProgress) {
    const progress = Math.min(100, Math.max(0, Number(rawProgress) || 0));
    byId('progressFill').style.width = `${progress}%`;
    byId('progressPercent').textContent = `${Math.round(progress)}%`;
    const progressBar = document.querySelector('[role="progressbar"]');
    progressBar.setAttribute('aria-valuenow', String(Math.round(progress)));
}

// stepName 是后端 set_progress 写入的「当前实际在做什么」：例如第 3 步既可能是
// 「准备音频」也可能是「识别硬字幕」，只按 TASK_STEP_LABELS 显示会把 OCR 说成准备音频。
// 有实际活动名时，灵动窗标题与当前步骤标签都跟着它走；没有就退回流水线固定标签。
function updateStep(rawStep, rawStepName = '') {
    const activeStep = Number(rawStep) || 0;
    const stepName = typeof rawStepName === 'string' ? rawStepName.trim() : '';
    document.querySelectorAll('.progress-steps .step').forEach((step, index) => {
        const number = index + 1;
        const active = number === activeStep && activeStep <= 6;
        step.classList.toggle('completed', number < activeStep || activeStep > 6);
        step.classList.toggle('active', active);
        const em = step.querySelector('em');
        if (em) {
            const text = active && stepName ? stepName : (TASK_STEP_LABELS[index] || '');
            if (em.textContent !== text) em.textContent = text;
        }
    });
    byId('progressArea').classList.toggle('llm-active', activeStep === 6 && isTaskActive);
    const label = byId('islandStepLabel');
    if (label) {
        if (activeStep > 6) label.textContent = '已全部完成';
        else if (activeStep >= 1) {
            label.textContent = stepName || TASK_STEP_LABELS[activeStep - 1];
        } else label.textContent = '等待开始';
    }
}

function renderTaskAdvisory(message) {
    const advisory = byId('taskAdvisory');
    advisory.textContent = typeof message === 'string' ? message : '';
    advisory.hidden = !advisory.textContent;
}

let asrAdviceKey = '';

function maybeShowAsrModelAdvice(task) {
    const advice = task && task.model_advice;
    if (!advice || advice.kind !== 'asr_model') return;
    if (!['queued', 'processing', 'cancelling'].includes(task.status)) return;
    const key = `${task.task_id || currentTaskId}:${advice.current_model}:${advice.duration}`;
    if (asrAdviceKey === key) return;
    asrAdviceKey = key;
    byId('asrAdviceBody').textContent = `${advice.message}\n\n`
        + '点下面的按钮会先停止这次 base 转写，并检查目标模型：'
        + '已缓存就直接用它重新转写；未缓存会打开模型弹窗，'
        + '装好后自动继续这次任务。右上角 × 会取消本次任务；'
        + '只想关闭提示请点「继续用 base」。';
    byId('asrAdviceModal').hidden = false;
}

function dismissAsrModelAdvice() {
    byId('asrAdviceModal').hidden = true;
}

function stopTaskForModelSwitch(message, elapsedSeconds = null) {
    stopPolling();
    stopElapsedTimer(elapsedSeconds);
    setTaskActive(false);
    setTaskState('cancelled', '已停止');
    byId('taskError').hidden = true;
    byId('networkState').textContent = message;
    addLog(message, 'warning');
    setSubmitButton(false, '重新开始');
    loadRecentTasks(true);
}

async function cancelActiveTaskAndWait() {
    if (!currentTaskId || !isTaskActive) {
        return { ok: true, status: 'inactive', task: null };
    }
    stopPolling();
    isCancelling = true;
    try {
        await fetch(
            `${API_BASE}/task/${encodeURIComponent(currentTaskId)}/cancel`,
            { method: 'POST' }
        );
        for (let tick = 0; tick < 40; tick += 1) {
            await new Promise((resolve) => window.setTimeout(resolve, 250));
            let task;
            try {
                const response = await fetch(
                    `${API_BASE}/task/${encodeURIComponent(currentTaskId)}`,
                    { cache: 'no-store' }
                );
                task = await readResponse(response, '读取任务状态失败');
            } catch {
                continue;
            }
            if (['cancelled', 'failed', 'completed'].includes(task.status)) {
                return { ok: true, status: task.status, task };
            }
        }
        schedulePoll(currentTaskId, 0);
        return { ok: false, status: 'timeout', task: null };
    } catch (error) {
        schedulePoll(currentTaskId, 0);
        return { ok: false, status: 'error', task: null, error };
    } finally {
        isCancelling = false;
    }
}

function cancelFailureMessage(result) {
    return result.status === 'timeout'
        ? '停止当前任务超时，请稍后再试'
        : `停止当前任务失败：${result.error?.message || '未知错误'}`;
}

async function cancelTaskForModelSwitch(label) {
    const result = await cancelActiveTaskAndWait();
    if (!result.ok) {
        showToast(cancelFailureMessage(result), 'error');
        return false;
    }
    if (result.status === 'inactive') return true;
    stopTaskForModelSwitch(
        result.status === 'cancelled'
            ? `已停止 base 转写，准备改用 ${label}`
            : `原任务已${result.status === 'completed' ? '完成' : '失败'}，准备改用 ${label}`,
        result.task.elapsed_seconds
    );
    return true;
}

async function closeAsrAdviceAndCancel() {
    dismissAsrModelAdvice();
    if (!currentTaskId || !isTaskActive) return;
    const result = await cancelActiveTaskAndWait();
    if (!result.ok) {
        showToast(cancelFailureMessage(result), 'error');
        return;
    }
    if (result.status === 'cancelled') {
        markTaskCancelled('已取消本次任务；可改用 paraformer / Belle 后重新生成');
        return;
    }
    // 取消晚了一步：让正常轮询把已完成/失败的结果渲染出来。
    schedulePoll(currentTaskId, 0);
    showToast(
        result.status === 'completed' ? '任务已在取消前完成' : '任务已失败',
        result.status === 'completed' ? 'info' : 'error'
    );
}

async function chooseAsrAdviceModel(modelId) {
    byId('asrAdviceModal').hidden = true;
    if (modelDialogResolve) {
        showToast('请先完成当前的模型弹窗', 'info');
        return;
    }
    const select = byId('whisperModel');
    select.value = modelId;
    select.dispatchEvent(new Event('change'));
    await refreshWhisperModelHints();
    const option = select.selectedOptions[0];
    const label = (option?.dataset.baseLabel || option?.textContent || modelId).split('（')[0];
    const cached = Boolean(option && option.dataset.status === 'cached');
    // 先停掉这次 base 任务；模型已缓存就直接用新模型重新转写，
    // 未缓存则打开现有模型弹窗，等模型就绪后自动继续。
    if (!await cancelTaskForModelSwitch(label)) return;
    if (!cached) {
        const status = option ? option.dataset.status : 'missing';
        const decision = await promptModelDownload(modelId, status);
        if (decision !== 'ready') {
            showToast(`${label} 未就绪；base 任务已停止，可稍后重新生成`, 'info');
            return;
        }
    }
    showToast(`已改用 ${label}，正在继续任务`, 'success');
    await startSummary({ resumeCurrent: true, retranscribe: true });
}

// 只记录已展示的服务端快照。本地上传、重连等提示不占用服务端日志序号。
let renderedServerLogs = [];
let followLogTail = true;

function clearLogs() {
    renderedServerLogs = [];
    followLogTail = true;
    byId('logArea').replaceChildren(createLogEntry('等待任务开始', 'log-placeholder'));
}

function rememberLogPosition(area) {
    if (area?.clientHeight) {
        followLogTail = area.scrollHeight - area.scrollTop - area.clientHeight <= 8;
    }
}

function appendLogEntries(entries) {
    const area = byId('logArea');
    rememberLogPosition(area);
    if (area.firstElementChild?.classList.contains('log-placeholder')) area.firstElementChild.remove();
    area.append(...entries);
    if (followLogTail && taskIslandExpanded) area.scrollTop = area.scrollHeight;
}

function addLog(message, type = 'info') {
    appendLogEntries([createLogEntry(message, type, true)]);
}

function updateLogs(logs) {
    // 服务重启可能只恢复末尾 200 条；快照缩短或被改写时才重建。
    if (logs.length < renderedServerLogs.length
        || renderedServerLogs.some((line, i) => line !== String(logs[i]))) {
        clearLogs();
    }
    if (logs.length === renderedServerLogs.length) return;
    const added = logs.slice(renderedServerLogs.length).map(String);
    appendLogEntries(added.map(line => createLogEntry(line)));
    renderedServerLogs.push(...added);
    if (!whisperFallbackNotified && added.some(line => line.includes('已自动降级'))) {
        whisperFallbackNotified = true;
        showToast('注意：所选 Whisper 模型未缓存或无法加载，已自动降级为已缓存的模型', 'info');
        // 降级说明本次实际使用了 base，顺手刷新下拉框状态
        refreshWhisperModelHints();
    }
}

function createLogEntry(message, type = 'info', includeTime = false) {
    const entry = document.createElement('div');
    entry.className = `log-entry ${type}`;
    entry.textContent = includeTime ? `[${new Date().toLocaleTimeString()}] ${message}` : message;
    return entry;
}

async function showResult(result, taskContext = null) {
    if (!result || typeof result !== 'object') {
        failTask('任务完成，但后端未返回可用的结果');
        return false;
    }
    const transcript = result.output === 'transcript';
    setTranscriptTaskView(transcript);

    let markdown = result.markdown;
    if (transcript && typeof markdown !== 'string') {
        // 转录正文刻意不放进 result：它会被每 2 秒一次的轮询反复搬运并落盘，
        // 所以完成或从历史打开时现读磁盘上的 transcript.md
        try {
            markdown = await fetchTranscriptText();
        } catch (error) {
            failTask(error.message);
            return false;
        }
    }
    if (typeof markdown !== 'string') {
        failTask('任务完成，但后端未返回可用的 Markdown 内容');
        return false;
    }

    currentMarkdown = markdown;
    // 先定播放器（有没有本地媒体、是不是 B 站链接），再渲染正文：时间轴渲不渲染成
    // 可点击按钮取决于它，顺序反了就会得到一排点了没反应的按钮。
    applyResultMedia(taskContext);
    const content = byId('markdownContent');
    if (transcript) {
        currentHtml = '';
        renderTranscript(content, markdown);
    } else {
        currentHtml = replaceImagePaths(markdown);
        content.innerHTML = renderMarkdown(currentHtml);
        decorateNoteTimestamps(content);
    }
    byId('resultArea').hidden = false;
    syncPreviewLayout();
    byId('downloadMdBtn').disabled = false;
    byId('copyNoteBtn').disabled = false;
    const outputDirectory = typeof result.output_directory === 'string'
        ? result.output_directory.trim()
        : '';
    const archivedPath = typeof result.archived_path === 'string'
        ? result.archived_path.trim()
        : '';
    // 主行放"该拿的那一份"。归档文件名带视频标题，任务目录是一串 UUID 加固定名的中间
    // 产物（notes.md / transcript.md）——把后者摆在主行，用户会以为产物就叫 transcript.md
    // （群测原话），而下载和归档早就按标题命名了。
    const primaryPath = archivedPath || outputDirectory;
    byId('outputPathLabel').textContent = archivedPath ? '已保存到' : '输出文件已保存在';
    byId('outputPath').textContent = primaryPath;
    byId('outputNotice').hidden = !primaryPath;
    byId('taskDirPath').textContent = outputDirectory;
    byId('taskDirNotice').hidden = !(archivedPath && outputDirectory);
    return true;
}

async function fetchTranscriptText() {
    if (!currentTaskId) throw new Error('没有可读取的转录任务');
    const response = await fetch(
        `${API_BASE}/task/${encodeURIComponent(currentTaskId)}/transcript?output_format=markdown`,
        { cache: 'no-store' }
    );
    const data = await readResponse(response, '读取字幕稿失败');
    if (typeof data.text !== 'string') throw new Error('后端未返回转录正文');
    return data.text;
}

// 一行一段字幕渲染成一行 DOM：时间轴单独成列，正文用 textContent 注入（不过 marked，
// 也没有 HTML 拼接），所以不需要再过一遍 DOMPurify。
// 有可播媒体时时间轴渲染成 <button>（点一下跳到对应时间）；没有就保持 <time> 纯文本，
// 不留一个点了没反应的假按钮。
function renderTranscript(content, text) {
    const rows = [];
    const timedRows = [];
    text.split(/\r?\n/).forEach((rawLine) => {
        const line = rawLine.trim();
        if (!line) return;
        const heading = line.match(/^#{1,6}\s+(.*)$/);
        if (heading) {
            const node = document.createElement('p');
            node.className = 'transcript-heading';
            node.textContent = heading[1];
            rows.push(node);
            return;
        }
        const timed = line.match(/^\[([^\]]+)\]\s*(.*)$/);
        if (!timed) {
            const node = document.createElement('p');
            node.className = 'transcript-plain';
            node.textContent = line;
            rows.push(node);
            return;
        }
        const row = document.createElement('div');
        row.className = 'transcript-line';
        const range = parseTimeRange(timed[1]);
        const jumpable = Boolean(range) && canJumpToTime();
        const time = document.createElement(jumpable ? 'button' : 'time');
        if (jumpable) {
            time.type = 'button';
            time.className = 'transcript-time';
            time.dataset.start = String(range.start);
            time.title = `跳到 ${timed[1].trim()}`;
        }
        time.textContent = `[${timed[1]}]`;
        const body = document.createElement('span');
        body.textContent = timed[2];
        row.append(time, body);
        if (range) {
            timedRows.push({
                start: range.start,
                end: range.end === null ? range.start : range.end,
                el: row,
            });
        }
        rows.push(row);
    });
    transcriptRows = timedRows;
    activeTranscriptRow = null;
    content.replaceChildren(...rows);
}

// ---- 结果区播放器：点时间轴跳到对应位置 ----
// 两条来源：本机文件（上传的原始视频 / 跑过 OCR 或截图留下的 preview.mp4 / 只剩音频
// 的 input.m4a）直接喂 <video>；只有链接、没有本地文件的任务走 B 站预览会话（后端
// DASH 代理 + 本机登录态）。链接任务是懒加载的：打开一条历史笔记不该顺手发起网络请求，
// 面板先停在占位态，点「加载并播放」或字幕时间才解析。
let currentMedia = null;
let currentSourceUrl = '';
// 任务进行中 result 还没落地，currentSourceUrl 仍是空的；这里先记下任务自身的来源，
// 让预览播放器在转写过程中也能判断「这是不是同一条视频」，从而跟着字幕走。
let currentTaskSourceUrl = '';
let currentTaskBiliPages = null;
let currentTaskSourceType = 'url';
// 当前任务落盘的手动字幕区域（整帧比例）；「调整字幕区域」打开时用它回填。
let currentHardsubRegion = null;
// 与后端 hardsub.SUBTITLE_BAND = (0.55, 1.0) 保持一致：默认框住画面下方 45%。
const DEFAULT_HARDSUB_REGION = { x: 0, y: 0.55, w: 1, h: 0.45 };
let hardsubRegionState = null;
let activeRegionVideo = null;
let hardsubRegionDrag = null;
let hardsubRegionResizeObserver = null;
let resultVideoPlayer = null; // dash.js 实例（只给 B 站流用）
let resultBiliSession = null; // 已解析的预览会话
let resultBiliResolving = null; // 正在解析的 Promise：连点几行时间轴时只解析一次
let transcriptRows = []; // [{ start, end, el }]，按起点升序
let activeTranscriptRow = null;

const CLOCK_RE = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/;
// 笔记正文里的时间戳：只认方括号包起来的 [MM:SS] / [HH:MM:SS] / [起-终]，
// 免得把 "12:30 开会" 这种正文里的时间也变成跳转按钮。
const NOTE_CLOCK_SOURCE = String.raw`\[(\d{1,3}:\d{2}(?::\d{2})?)(?:\s*[-–—~]\s*(\d{1,3}:\d{2}(?::\d{2})?))?\]`;

function parseClock(value) {
    const match = String(value || '').trim().match(CLOCK_RE);
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (match[3] !== undefined) {
        return hours * 3600 + minutes * 60 + Number(match[3]);
    }
    return hours * 60 + minutes;
}

function parseTimeRange(label) {
    const parts = String(label || '').split(/\s*[-–—~]\s*/);
    const start = parseClock(parts[0]);
    if (start === null) return null;
    const end = parts.length > 1 ? parseClock(parts[1]) : null;
    return { start, end };
}

function normalizeMedia(value) {
    const media = value && typeof value === 'object' ? value : {};
    return {
        available: Boolean(media.available),
        kind: media.kind === 'audio' ? 'audio' : (media.kind === 'video' ? 'video' : null),
        // 后端会嗅一下本地文件有没有音轨：平台预览视频是纯画面，播起来没有声音
        has_audio: media.has_audio !== false,
        bili_multi_page: Boolean(media.bili_multi_page),
    };
}

// 这条任务能不能在页面里解析 B 站流（单 P、有链接）：本地文件没音轨时靠它兜底
function hasBiliPreviewSource() {
    return Boolean(currentSourceUrl)
        && isBilibiliUrl(currentSourceUrl)
        && !(currentMedia && currentMedia.bili_multi_page);
}

// 本地文件能用来「看视频」吗：带音轨，或者虽然没音轨但没有 B 站流可退
function localMediaUsableForPlayback() {
    if (!currentMedia || !currentMedia.available) return false;
    const silentLocal = currentMedia.kind === 'video' && currentMedia.has_audio === false;
    return !(silentLocal && hasBiliPreviewSource());
}

// 现在点时间轴能不能跳：有本地文件必跳；B 站单 P 任务可以按需去解析预览流；
// 多 P 合并的字幕时间戳是跨 P 累计的，单 P 预览对不上，宁可不给按钮。
function canJumpToTime() {
    if (currentMedia && currentMedia.available) return true;
    return Boolean(
        currentSourceUrl
        && isBilibiliUrl(currentSourceUrl)
        && !(currentMedia && currentMedia.bili_multi_page)
    );
}

function setResultMediaStatus(message) {
    const hint = byId('resultMediaHint');
    if (hint) hint.textContent = message || '';
}

function setResultMediaCollapsed(collapsed) {
    const panel = byId('resultMediaPanel');
    if (!panel) return;
    panel.classList.toggle('is-collapsed', Boolean(collapsed));
    const button = byId('resultMediaToggle');
    if (!button) return;
    button.setAttribute('aria-expanded', String(!collapsed));
    button.textContent = collapsed ? '展开' : '收起';
    button.title = collapsed ? '展开播放器' : '收起播放器';
    // 收起播放器就不该再占着左栏：退回单栏，字幕重新吃满宽度
    setResultLayout();
}

// ---- 结果区分栏：左视频 / 右字幕，比例可拖、可键盘调、双击复位 ----
let resultSplitRatio = RESULT_SPLIT_DEFAULT;
let resultSplitDragging = false;

function applyResultSplitRatio(ratio) {
    const clamped = Math.min(
        RESULT_SPLIT_MAX,
        Math.max(RESULT_SPLIT_MIN, Number(ratio) || RESULT_SPLIT_DEFAULT)
    );
    resultSplitRatio = clamped;
    const body = byId('resultBody');
    if (body) body.style.setProperty('--result-split', `${clamped}%`);
    const splitter = byId('resultSplitter');
    if (splitter) splitter.setAttribute('aria-valuenow', String(Math.round(clamped)));
}

// 分栏只在「有播放器位置」时开：只剩音频的任务，播放器就是一条控制栏，
// 让它占半屏反而把字幕挤窄。链接任务还没解析播放器时也算——左栏先占住，
// 打开历史任务就是「左视频右字幕」，不会先塌成单栏、点了加载再跳回来。
function setResultLayout() {
    const body = byId('resultBody');
    const panel = byId('resultMediaPanel');
    const splitter = byId('resultSplitter');
    if (!body) return;
    const previewMounted = previewIsInResult();
    const hasPlayer = previewMounted || (Boolean(panel)
        && !panel.hidden
        && !panel.classList.contains('is-audio')
        && !panel.classList.contains('is-collapsed'));
    body.classList.toggle('is-split', hasPlayer);
    body.classList.toggle('is-single', !hasPlayer);
    if (splitter) splitter.hidden = !hasPlayer;
    document.body.classList.toggle('has-result-split', hasPlayer);
    if (hasPlayer) applyResultSplitRatio(resultSplitRatio);
    updateHardsubRegionButton();
}

// 有结果时预览不能另起一摊：把预览块挪进结果区左栏，右栏仍是字幕/笔记，
// 这样「视频在左、字幕在右」的版式不会因为看预览被打散。
function previewIsInResult() {
    const section = byId('previewSection');
    return Boolean(section && section.classList.contains('is-in-result'));
}

function mountPreviewIntoResult() {
    const section = byId('previewSection');
    const body = byId('resultBody');
    const splitter = byId('resultSplitter');
    if (!section || !body || !splitter || section.classList.contains('is-in-result')) return;
    body.insertBefore(section, splitter);
    section.classList.add('is-in-result');
}

function unmountPreviewFromResult() {
    const section = byId('previewSection');
    const resultArea = byId('resultArea');
    if (!section || !resultArea || !section.classList.contains('is-in-result')) return;
    section.classList.remove('is-in-result');
    // 回它自己的位置：结果区之前（main 里就在 resultArea 前面）
    resultArea.parentNode.insertBefore(section, resultArea);
}

// 预览是否该进左栏只看「结果区在不在 + 这块舞台有没有内容」：
// 任务跑起来时结果区会先隐藏，预览退回独立的一块；等结果落地、而预览也正在播，再搬回左栏。
function syncPreviewLayout() {
    const section = byId('previewSection');
    if (!section) return;
    const resultVisible = !byId('resultArea').hidden;
    if (resultVisible && previewHasContent()) mountPreviewIntoResult();
    else unmountPreviewFromResult();
    syncPreviewIdle();
    setResultLayout();
}

function initResultSplitter() {
    const splitter = byId('resultSplitter');
    const body = byId('resultBody');
    if (!splitter || !body) return;
    resultSplitRatio = Number(prefs.ui.result_split) || RESULT_SPLIT_DEFAULT;
    applyResultSplitRatio(resultSplitRatio);

    const ratioFromPointer = (clientX) => {
        const rect = body.getBoundingClientRect();
        if (!rect.width) return resultSplitRatio;
        return ((clientX - rect.left) / rect.width) * 100;
    };
    const rememberSplit = () => {
        prefs.ui.result_split = Math.round(resultSplitRatio);
        persistPrefs();
    };

    splitter.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        resultSplitDragging = true;
        body.classList.add('is-resizing');
        try {
            splitter.setPointerCapture(event.pointerId);
        } catch {
            // 某些合成事件没有 pointerId，拖拽照样能用
        }
        applyResultSplitRatio(ratioFromPointer(event.clientX));
        event.preventDefault();
    });
    splitter.addEventListener('pointermove', (event) => {
        if (!resultSplitDragging) return;
        applyResultSplitRatio(ratioFromPointer(event.clientX));
    });
    const endDrag = () => {
        if (!resultSplitDragging) return;
        resultSplitDragging = false;
        body.classList.remove('is-resizing');
        rememberSplit();
    };
    splitter.addEventListener('pointerup', endDrag);
    splitter.addEventListener('pointercancel', endDrag);
    splitter.addEventListener('dblclick', () => {
        applyResultSplitRatio(RESULT_SPLIT_DEFAULT);
        rememberSplit();
    });
    splitter.addEventListener('keydown', (event) => {
        const step = event.shiftKey ? 8 : 2;
        let next = resultSplitRatio;
        if (event.key === 'ArrowLeft') next -= step;
        else if (event.key === 'ArrowRight') next += step;
        else if (event.key === 'Home') next = RESULT_SPLIT_MIN;
        else if (event.key === 'End') next = RESULT_SPLIT_MAX;
        else return;
        event.preventDefault();
        applyResultSplitRatio(next);
        rememberSplit();
    });
}

function resetResultPlayer() {
    if (resultVideoPlayer) {
        try {
            resultVideoPlayer.reset();
        } catch {
            // 已经销毁过就算了，这里只是清理
        }
        resultVideoPlayer = null;
    }
    resultBiliSession = null;
    resultBiliResolving = null;
    const video = byId('resultVideo');
    if (video) {
        try {
            video.pause();
        } catch {
            // 还没开始播
        }
        video.removeAttribute('src');
        video.load();
        video.hidden = false;
    }
    setResultMediaStatus('');
}

// 切换任务时先把这个任务的媒体状态换掉，再渲染正文——时间轴要不要渲染成按钮
// 取决于它，顺序反了就会得到一排点了没反应的按钮。
function applyResultMedia(taskContext) {
    const context = taskContext && typeof taskContext === 'object' ? taskContext : {};
    currentMedia = normalizeMedia(context.media);
    currentSourceUrl = typeof context.source_url === 'string' ? context.source_url : '';
    transcriptRows = [];
    activeTranscriptRow = null;
    resetResultPlayer();
    setResultMediaCollapsed(false);
    const panel = byId('resultMediaPanel');
    if (!panel) return;
    panel.classList.remove('is-audio', 'is-placeholder');
    const emptyNote = byId('resultMediaEmpty');
    if (emptyNote) {
        emptyNote.hidden = true;
        // 上一个任务可能停在「连接中」：换任务时占位要重新可点
        emptyNote.disabled = false;
    }
    const loadButton = byId('resultMediaLoadBtn');
    if (loadButton) {
        loadButton.hidden = true;
        loadButton.disabled = false;
        loadButton.textContent = '加载并播放';
    }
    const playableLink = hasBiliPreviewSource();
    // 本地这份是纯画面（平台预览视频）时，直接交给 B 站流：点时间轴要有声音
    const silentLocal = currentMedia.available
        && currentMedia.kind === 'video'
        && currentMedia.has_audio === false;
    if (!currentMedia.available || (silentLocal && playableLink)) {
        if (!playableLink) {
            panel.hidden = true;
            setResultLayout();
            return;
        }
        // 只有链接（或本地没音轨）的任务：打开笔记不偷偷联网，但把播放器的位置
        // 留下来，点「加载并播放」或字幕时间才去解析带声音的 B 站流。
        panel.hidden = false;
        panel.classList.add('is-placeholder');
        byId('resultVideo').hidden = true;
        if (emptyNote) emptyNote.hidden = false;
        if (loadButton) loadButton.hidden = false;
        setResultMediaStatus(silentLocal
            ? '本地预览没有音轨：点「加载并播放」或字幕时间用 B 站流播放'
            : '点「加载并播放」或字幕时间开始播放');
        yieldResultMediaToPreview();
        setResultLayout();
        return;
    }
    if (!currentTaskId) {
        panel.hidden = true;
        setResultLayout();
        return;
    }
    panel.hidden = false;
    panel.classList.toggle('is-audio', currentMedia.kind === 'audio');
    const video = byId('resultVideo');
    video.hidden = false;
    video.src = `${API_BASE}/task/${encodeURIComponent(currentTaskId)}/media`;
    setResultMediaStatus(silentLocal
        ? '这份本地文件没有音轨，只能看画面'
        : '点字幕行或笔记里的时间可跳转');
    yieldResultMediaToPreview();
    setResultLayout();
}

// 预览正占着屏幕时，结果区播放器先不露面：页面上只留一块视频。
// 点「停止」时 closeLinkPreview 会按这个标记把它恢复出来。
function yieldResultMediaToPreview() {
    const preview = byId('previewSection');
    const panel = byId('resultMediaPanel');
    if (!preview || !previewHasContent() || !panel || panel.hidden) return;
    panel.hidden = true;
    previewMediaWasVisible = true;
}

function jumpToTime(seconds) {
    if (!Number.isFinite(seconds)) return;
    // 预览和任务视频不是同一条：点时间轴说明要看任务那条，先停掉预览
    if (previewHasContent()) closeLinkPreview({ restoreFocus: false });
    if (localMediaUsableForPlayback()) {
        seekResultVideo(seconds);
        return;
    }
    if (hasBiliPreviewSource()) {
        openBiliResultPlayer(seconds).catch((error) => {
            setResultMediaStatus(error.message);
            showToast(error.message, 'error');
        });
        return;
    }
    if (currentMedia && currentMedia.available) {
        // 非 B 站、本地又只有纯画面：只能静音看，跳还是要能跳
        seekResultVideo(seconds);
        return;
    }
    showToast('这条任务没有可播放的视频，无法跳转', 'error');
}

function seekResultVideo(seconds) {
    const video = byId('resultVideo');
    if (!video) return;
    seekMediaElement(video, seconds);
    highlightTranscriptAt(seconds);
}

// 元数据没到就写 currentTime 会被浏览器忽略：等 loadedmetadata / canplay 再来一次，
// 再加一个兜底超时，避免那次事件因为缓存或格式问题一直不来。
// MSE（B 站 DASH）还有第二种失败：duration 已经有了，但 SourceBuffer 没初始化完，
// 这次的赋值会被静默丢掉——所以事后核对一遍，没跳过去就重试。
function seekMediaElement(video, seconds) {
    const target = Math.max(0, seconds);
    let attempts = 0;
    const apply = () => {
        attempts += 1;
        try {
            video.currentTime = target;
        } catch {
            return;
        }
        const playing = video.play();
        if (playing && typeof playing.catch === 'function') playing.catch(() => {});
        window.setTimeout(() => {
            if (attempts >= 3 || video.seeking) return;
            if (!Number.isFinite(video.duration)) return;
            if (Math.abs(video.currentTime - target) <= 2) return;
            apply();
        }, 700);
    };
    if (Number.isFinite(video.duration) && video.duration > 0) {
        apply();
        return;
    }
    let timer = 0;
    const start = () => {
        window.clearTimeout(timer);
        video.removeEventListener('loadedmetadata', start);
        video.removeEventListener('canplay', start);
        apply();
    };
    timer = window.setTimeout(start, 8000);
    video.addEventListener('loadedmetadata', start);
    video.addEventListener('canplay', start);
}

async function ensureResultBiliSession() {
    if (resultBiliSession) return;
    if (!resultBiliResolving) resultBiliResolving = resolveResultBiliSession();
    setResultMediaStatus('正在连接 B 站视频…');
    await resultBiliResolving;
}

async function openBiliResultPlayer(seconds) {
    await ensureResultBiliSession();
    seekResultVideo(seconds);
}

// 结果区占位态上的「加载并播放」，还有占位整块：和点时间轴走同一条解析路径，
// 取到流就从 0 开播。两个入口、一个动作——只加载不出画面，看着就像点了没反应。
async function loadResultBiliPlayer() {
    const button = byId('resultMediaLoadBtn');
    const stage = byId('resultMediaEmpty');
    if (button) {
        button.disabled = true;
        button.textContent = '连接中…';
    }
    if (stage) stage.disabled = true;
    try {
        await ensureResultBiliSession();
        if (resultBiliSession) seekResultVideo(0);
    } catch (error) {
        setResultMediaStatus(error.message);
        showToast(error.message, 'error');
    } finally {
        if (button && !resultBiliSession) {
            button.disabled = false;
            button.textContent = '加载并播放';
        }
        if (stage && !resultBiliSession) stage.disabled = false;
    }
}

async function resolveResultBiliSession() {
    const panel = byId('resultMediaPanel');
    if (panel) panel.hidden = false;
    const video = byId('resultVideo');
    resetResultPlayer();
    if (video) video.hidden = true;
    try {
        const response = await fetch(`${API_BASE}/bili-preview/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // 不传 cookie：后端会退回本机加密保存的那份登录态
            body: JSON.stringify({ video_url: currentSourceUrl }),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) {
            throw new Error(
                (payload && payload.detail) || 'B 站没有返回可播放的地址（可能需要在设置里扫码登录）'
            );
        }
        if (!payload || !payload.manifest_url) throw new Error('B 站没有返回可播放的流');
        mountResultBiliPlayer(payload);
    } catch (error) {
        if (panel) panel.hidden = false;
        throw error instanceof Error ? error : new Error(String(error));
    } finally {
        resultBiliResolving = null;
    }
}

function mountResultBiliPlayer(payload) {
    const video = byId('resultVideo');
    if (!video) throw new Error('播放器元素不存在，刷新页面后重试');
    video.hidden = false;
    const panel = byId('resultMediaPanel');
    panel.classList.remove('is-audio', 'is-placeholder');
    const emptyNote = byId('resultMediaEmpty');
    if (emptyNote) emptyNote.hidden = true;
    const loadButton = byId('resultMediaLoadBtn');
    if (loadButton) loadButton.hidden = true;
    setResultMediaCollapsed(false);
    if (!window.dashjs || !window.dashjs.MediaPlayer) {
        if (payload.fallback_url) {
            video.src = payload.fallback_url;
            video.load();
            resultBiliSession = payload;
            setResultMediaStatus('兼容播放（点时间轴跳转）');
            return;
        }
        throw new Error('播放器脚本没有加载，刷新页面后重试');
    }
    let player = null;
    try {
        player = window.dashjs.MediaPlayer().create();
        if (player.updateSettings) {
            try {
                player.updateSettings({ debug: { logLevel: 2 } });
            } catch {
                // 新版 dash.js 没有这些字段时跳过，不影响播放
            }
        }
        player.on(window.dashjs.MediaPlayer.events.ERROR, () => {
            if (resultVideoPlayer !== player) return;
            setResultMediaStatus('B 站流中断了，可刷新页面后重试');
        });
        player.initialize(video, payload.manifest_url, false);
    } catch {
        throw new Error('B 站播放器初始化失败，刷新页面后重试');
    }
    resultVideoPlayer = player;
    // 挂上了才算这次会话可用：初始化失败时要留机会让下一次点击重新解析
    resultBiliSession = payload;
    setResultMediaStatus('B 站预览（点时间轴跳转）');
}

// ---- 链接预览：一块常驻的「播放器 + 字幕」舞台 ----
// 和结果区播放器同一条后端链路（DASH 代理 + 本机登录态），但只活在这块舞台里：
// 不点播放键不发请求；没有视频时显示占位，点「停止」只 reset，舞台本身不消失。
let previewToken = 0;
let previewPlayer = null;
let previewSession = null;
let previewUrl = '';
// 正在解析/初始化：这期间舞台要占着（显示「正在解析」），别被当成「没有内容」藏起来
let previewPending = false;
// 解析失败后舞台也要留着：错误信息就写在头部状态里，藏起来等于没提示
let previewFailed = false;
// 预览借用了结果区播放器的位置：打开预览时先把已经显示的结果区播放器让出来，
// 关掉时按这个标记恢复，避免屏幕上同时出现两块视频。
let previewMediaWasVisible = false;

// 这块舞台有没有内容：已解析出流，或正在解析（后者是为了别在请求途中闪一下空态）
function previewHasContent() {
    return Boolean(previewSession) || previewPending;
}

// 只有「结果区已经占着屏幕、这里又没视频可播」时才整块让位：任务进行中照常留着，
// 有视频就继续播，没视频也先把播放器与字幕栏摆好——否则任务一跑，页面就空一屏。
function syncPreviewIdle() {
    const section = byId('previewSection');
    if (!section) return;
    const resultVisible = !byId('resultArea').hidden;
    section.classList.toggle('is-idle', resultVisible && !previewHasContent() && !previewFailed);
}

// 播放键只在这个链接确实能播时才露出来：来源必须是链接，且是 B 站。
function updateVideoPlayButton() {
    const button = byId('videoPlayBtn');
    if (!button) return;
    const sourceType = byId('sourceType');
    const url = sourceType && sourceType.value === 'url'
        ? normalizeVideoInput(byId('videoUrl').value)
        : null;
    button.hidden = !(url && isBilibiliUrl(url));
}

// ---- 链接输入框的「最近链接」下拉 ----
// 浏览器自带的自动填充气泡宽度封顶（Chromium 里是 456px）且单行省略，长 BV 链接
// 永远只能看到前 30 来个字符；这里自己画一条：宽度跟输入框对齐、可折行、可逐条删。
let linkHistoryOpen = false;
let linkHistoryActive = -1;
let linkHistoryItems = [];
// 选中条目后代码里会把焦点挪回输入框，别让这次 focus 又把下拉重新打开
let linkHistoryFocusGuard = false;

function linkHistorySource() {
    return Array.isArray(prefs.links) ? prefs.links : [];
}

function filteredLinkHistory() {
    const input = byId('videoUrl');
    if (!input) return [];
    const raw = input.value.trim();
    // 粘贴的是分享文本时，按里面抽出来的链接过滤，否则永远匹配不到刚记下的那条
    const query = (normalizeVideoInput(raw) || raw).toLowerCase();
    const matches = query
        ? linkHistorySource().filter((url) => url.toLowerCase().includes(query))
        : linkHistorySource();
    return matches.slice(0, LINK_HISTORY_LIMIT);
}

// 提交成功或粘贴链接时调用：去重后放到最前面，超过上限的丢掉；没识别出链接返回 false
function rememberLink(rawUrl) {
    const url = normalizeVideoInput(rawUrl);
    if (!url) return false;
    prefs.links = [url, ...linkHistorySource().filter((item) => item !== url)]
        .slice(0, LINK_HISTORY_LIMIT);
    persistPrefs();
    if (linkHistoryOpen) renderLinkHistory();
    return true;
}

function forgetLink(url) {
    if (!url) return;
    prefs.links = linkHistorySource().filter((item) => item !== url);
    persistPrefs();
    if (linkHistoryOpen) renderLinkHistory();
}

// 升级回填：只做一次，用户删掉的条目不会因为下次拉任务列表又冒出来
function seedLinkHistoryFromTasks(tasks) {
    if (prefs.links_seeded || !Array.isArray(tasks)) return;
    const links = linkHistorySource().slice();
    const known = new Set(links);
    tasks.forEach((task) => {
        const url = normalizeVideoInput(task && task.source_url);
        if (!url || known.has(url)) return;
        known.add(url);
        links.push(url);
    });
    prefs.links = links.slice(0, LINK_HISTORY_LIMIT);
    prefs.links_seeded = true;
    persistPrefs();
    if (linkHistoryOpen) renderLinkHistory();
}

function renderLinkHistory() {
    const panel = byId('linkHistoryPanel');
    const input = byId('videoUrl');
    if (!panel || !input) return;
    linkHistoryItems = filteredLinkHistory();
    if (linkHistoryActive >= linkHistoryItems.length) linkHistoryActive = -1;
    panel.replaceChildren();
    linkHistoryItems.forEach((url, index) => {
        const row = document.createElement('div');
        row.className = 'url-history-item';
        row.id = `linkHistoryOption${index}`;
        row.dataset.historyIndex = String(index);
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(index === linkHistoryActive));
        row.title = url;
        if (index === linkHistoryActive) row.classList.add('is-active');

        const text = document.createElement('span');
        text.className = 'url-history-text';
        text.textContent = url;

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'url-history-delete';
        remove.dataset.historyDelete = String(index);
        remove.title = '删除这条记录';
        remove.setAttribute('aria-label', `删除最近链接 ${url}`);
        remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

        row.append(text, remove);
        panel.append(row);
    });
    if (!linkHistoryItems.length) {
        closeLinkHistory();
        return;
    }
    if (linkHistoryActive >= 0) {
        input.setAttribute('aria-activedescendant', `linkHistoryOption${linkHistoryActive}`);
    } else {
        input.removeAttribute('aria-activedescendant');
    }
    panel.hidden = false;
    input.setAttribute('aria-expanded', 'true');
}

function openLinkHistory() {
    const input = byId('videoUrl');
    const panel = byId('linkHistoryPanel');
    const sourceType = byId('sourceType');
    if (!input || !panel || input.disabled || linkHistoryFocusGuard) return;
    if (sourceType && sourceType.value !== 'url') return;
    if (!linkHistorySource().length) return;
    linkHistoryOpen = true;
    linkHistoryActive = -1;
    renderLinkHistory();
}

function closeLinkHistory() {
    linkHistoryOpen = false;
    linkHistoryActive = -1;
    const panel = byId('linkHistoryPanel');
    if (panel) panel.hidden = true;
    const input = byId('videoUrl');
    if (input) {
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
    }
}

// 边输入边过滤；过滤后清掉 ↑↓ 的选中态，避免回车填到看不见的条目
function refreshLinkHistory() {
    if (!linkHistoryOpen) return;
    linkHistoryActive = -1;
    renderLinkHistory();
}

function setLinkHistoryActive(index) {
    linkHistoryActive = index;
    linkHistoryItems.forEach((_url, itemIndex) => {
        const row = byId(`linkHistoryOption${itemIndex}`);
        if (!row) return;
        const isActive = itemIndex === index;
        row.classList.toggle('is-active', isActive);
        row.setAttribute('aria-selected', String(isActive));
        if (isActive) row.scrollIntoView({ block: 'nearest' });
    });
    const input = byId('videoUrl');
    if (!input) return;
    if (index >= 0) input.setAttribute('aria-activedescendant', `linkHistoryOption${index}`);
    else input.removeAttribute('aria-activedescendant');
}

function chooseLinkHistoryItem(index) {
    const input = byId('videoUrl');
    const url = linkHistoryItems[index];
    if (!input || !url) return;
    const hadFocus = document.activeElement === input;
    closeLinkHistory();
    input.value = url;
    if (!hadFocus) {
        linkHistoryFocusGuard = true;
        input.focus();
        linkHistoryFocusGuard = false;
    }
    // 走一遍真实的 input 事件，播放键、分 P 预览和 B 站提示才会跟着更新
    input.dispatchEvent(new Event('input', { bubbles: true }));
    rememberLink(url);
}

function handleLinkHistoryKeydown(event) {
    if (event.isComposing || !linkHistoryOpen) return false;
    if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeLinkHistory();
        return true;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!linkHistoryItems.length) return false;
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = linkHistoryActive < 0
            ? (step > 0 ? 0 : linkHistoryItems.length - 1)
            : (linkHistoryActive + step + linkHistoryItems.length) % linkHistoryItems.length;
        setLinkHistoryActive(next);
        return true;
    }
    // 已经用 ↑↓ 选中条目时回车是「填入」；没选中时保持原来的「回车直接提交」
    if (event.key === 'Enter' && linkHistoryActive >= 0) {
        event.preventDefault();
        chooseLinkHistoryItem(linkHistoryActive);
        return true;
    }
    return false;
}

function initLinkHistory() {
    const input = byId('videoUrl');
    const panel = byId('linkHistoryPanel');
    if (!input || !panel) return;
    input.addEventListener('focus', openLinkHistory);
    input.addEventListener('click', () => {
        if (!linkHistoryOpen) openLinkHistory();
    });
    input.addEventListener('blur', closeLinkHistory);
    // 粘贴进来就记一条：不必等提交成功（浏览器那份自动填充已经关了，这里要马上有东西可选）
    input.addEventListener('paste', (event) => {
        const text = event.clipboardData ? event.clipboardData.getData('text') : '';
        if (!rememberLink(text)) return;
        // 等浏览器把剪贴板内容写进输入框再展开：过滤条件就是刚粘贴的这条，而不是旧的输入
        window.setTimeout(() => {
            if (document.activeElement === input) openLinkHistory();
        }, 0);
    });
    panel.addEventListener('mousedown', (event) => {
        // 点条目 / 删除按钮时别让输入框失焦：失焦会先关面板，click 就落空了
        event.preventDefault();
    });
    panel.addEventListener('click', (event) => {
        const removeButton = event.target.closest('[data-history-delete]');
        if (removeButton) {
            event.stopPropagation();
            forgetLink(linkHistoryItems[Number(removeButton.dataset.historyDelete)]);
            byId('videoUrl').focus();
            return;
        }
        const row = event.target.closest('[data-history-index]');
        if (row) chooseLinkHistoryItem(Number(row.dataset.historyIndex));
    });
    document.addEventListener('pointerdown', (event) => {
        if (!linkHistoryOpen) return;
        const field = byId('urlField');
        if ((field && field.contains(event.target)) || panel.contains(event.target)) return;
        closeLinkHistory();
    });
}

// 空舞台上的大播放键：跟输入框右侧那个播放键是同一条路，都在预览块里播、不弹窗。
// 区别只有一点——它一直露着，所以没链接 / 来源不是链接时先把人引回输入框，
// 而不是回一句「只支持 B 站链接」让人猜哪里出了问题。
function playLinkPreviewFromStage() {
    const sourceType = byId('sourceType');
    if (sourceType && sourceType.value !== 'url') {
        showToast('先在来源里选「视频链接」，再点这里播放', 'info');
        return;
    }
    const input = byId('videoUrl');
    const url = normalizeVideoInput(input.value);
    if (!url) {
        input.focus();
        showToast('先在输入框里粘贴 B 站视频链接', 'info');
        return;
    }
    openLinkPreview();
}

function openLinkPreview() {
    const url = normalizeVideoInput(byId('videoUrl').value);
    if (!url || !isBilibiliUrl(url)) {
        showToast('页面内播放只支持 B 站链接', 'error');
        return;
    }
    const section = byId('previewSection');
    if (!section) return;
    // 结果区播放器先让位：页面上只留这一块视频
    const resultMedia = byId('resultMediaPanel');
    if (resultMedia && !resultMedia.hidden) {
        previewMediaWasVisible = true;
        try {
            byId('resultVideo').pause();
        } catch {
            // 还没开始播
        }
        resultMedia.hidden = true;
        setResultLayout();
    }
    previewUrl = url;
    // 每次播放都回到「字幕栏展开」：收起只是临时让出宽度，别把上一次的状态记住
    setPreviewSubtitlesExpanded(true);
    resolvePreview(url, 0);
    // 解析中就算「有内容」：有结果时把舞台搬进左栏，别先藏一下再冒出来
    syncPreviewLayout();
    syncPreviewIdle();
    section.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// 预览区分栏比例：默认 62%，中间那条隔断可拖，拖完记住。比例只是一个百分比，
// 和视频宽高比无关——竖屏视频就在左栏里居中留黑边，右栏字幕宽度不跟着变。
let previewSplitRatio = PREVIEW_SPLIT_DEFAULT;
let previewSplitDragging = false;

function applyPreviewSplit(ratio) {
    const clamped = Math.min(
        PREVIEW_SPLIT_MAX,
        Math.max(PREVIEW_SPLIT_MIN, Number(ratio) || PREVIEW_SPLIT_DEFAULT)
    );
    previewSplitRatio = clamped;
    const section = byId('previewSection');
    if (section) section.style.setProperty('--preview-split', `${clamped}%`);
    const splitter = byId('previewSplitter');
    if (splitter) {
        splitter.setAttribute('aria-valuenow', String(Math.round(clamped)));
        splitter.setAttribute('aria-valuemin', String(PREVIEW_SPLIT_MIN));
        splitter.setAttribute('aria-valuemax', String(PREVIEW_SPLIT_MAX));
    }
}

function initPreviewSplitter() {
    previewSplitRatio = Number(prefs.ui.preview_split) || PREVIEW_SPLIT_DEFAULT;
    applyPreviewSplit(previewSplitRatio);
    const splitter = byId('previewSplitter');
    const section = byId('previewSection');
    if (!splitter || !section) return;
    const ratioFromPointer = (clientX) => {
        const stage = section.querySelector('.link-preview-stage');
        const rect = stage ? stage.getBoundingClientRect() : null;
        if (!rect || !rect.width) return previewSplitRatio;
        return ((clientX - rect.left) / rect.width) * 100;
    };
    const rememberSplit = () => {
        prefs.ui.preview_split = Math.round(previewSplitRatio);
        persistPrefs();
    };

    splitter.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        previewSplitDragging = true;
        section.classList.add('is-resizing');
        try {
            splitter.setPointerCapture(event.pointerId);
        } catch {
            // 某些合成事件没有 pointerId，拖拽照样能用
        }
        applyPreviewSplit(ratioFromPointer(event.clientX));
        event.preventDefault();
    });
    splitter.addEventListener('pointermove', (event) => {
        if (!previewSplitDragging) return;
        applyPreviewSplit(ratioFromPointer(event.clientX));
    });
    const endDrag = () => {
        if (!previewSplitDragging) return;
        previewSplitDragging = false;
        section.classList.remove('is-resizing');
        rememberSplit();
    };
    splitter.addEventListener('pointerup', endDrag);
    splitter.addEventListener('pointercancel', endDrag);
    splitter.addEventListener('dblclick', () => {
        applyPreviewSplit(PREVIEW_SPLIT_DEFAULT);
        rememberSplit();
    });
    splitter.addEventListener('keydown', (event) => {
        const step = event.shiftKey ? 8 : 2;
        let next = previewSplitRatio;
        if (event.key === 'ArrowLeft') next -= step;
        else if (event.key === 'ArrowRight') next += step;
        else if (event.key === 'Home') next = PREVIEW_SPLIT_MIN;
        else if (event.key === 'End') next = PREVIEW_SPLIT_MAX;
        else return;
        event.preventDefault();
        applyPreviewSplit(next);
        rememberSplit();
    });
}

function setPreviewSubtitlesExpanded(expanded) {
    const section = byId('previewSection');
    const toggle = byId('previewSubtitleToggle');
    if (!section) return;
    section.classList.toggle('is-subtitles-collapsed', !expanded);
    if (!toggle) return;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.classList.toggle('is-on', expanded);
    toggle.title = expanded ? '收起字幕栏（视频尺寸不变）' : '展开字幕栏（视频尺寸不变）';
}

// ---- 实时字幕：引擎每转完一段就推进预览右侧的字幕栏 ----
// 后端 task.live_transcript 只带最近 200 段（轮询不搬运整篇），用 run 号区分转写轮次
// （换分 P、paraformer 重转都会换号），用每段的 i 做增量合并。已经渲染过的行留在页面上，
// 窗口滑走也不影响阅读。
const LIVE_SUBTITLE_EMPTY = '还没有字幕。开始转写后，这里会逐段显示带时间轴的字幕。';
let liveTranscriptState = {
    run: null,
    nextIndex: 0,
    rows: 0,
    follows: true,
    finalTaskId: null,
    // 多分 P 时当前实时列表属于哪一页（"分 P 2"），播放跟读要先对页码
    pageLabel: '',
    // 程序滚动和用户滚动要分开：否则播放跟随时滚上去会被当成「用户想翻旧字幕」，
    // 之后新字幕就再也不跟到底了。
    programmaticScrollAt: 0,
    manualScrollUntil: 0,
};

function liveTranscriptClock(seconds) {
    // 与后端 transcript.md 的 [MM:SS] / [HH:MM:SS] 同一种口径，成稿前后看着是同一套时间
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    return hours
        ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
        : `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function setLiveTranscriptScrollTop(value) {
    const list = byId('previewSubtitleList');
    if (!list) return;
    liveTranscriptState.programmaticScrollAt = Date.now();
    list.scrollTop = Math.max(0, Number(value) || 0);
}

function scrollLiveTranscriptToBottom() {
    const list = byId('previewSubtitleList');
    if (!list) return;
    setLiveTranscriptScrollTop(list.scrollHeight);
}

// 播放跟读：只动字幕栏自己的 scrollTop，不用 scrollIntoView——那会把整页也带着滚。
function scrollLiveTranscriptRowIntoView(row) {
    if (!row || !row.el) return;
    const list = byId('previewSubtitleList');
    if (!list || !list.contains(row.el)) return;
    // 用户刚手动翻过：先让他看几秒，别立刻被播放位置拽回去
    if (Date.now() < liveTranscriptState.manualScrollUntil) return;
    const listRect = list.getBoundingClientRect();
    const rowRect = row.el.getBoundingClientRect();
    if (rowRect.top >= listRect.top && rowRect.bottom <= listRect.bottom) return;
    setLiveTranscriptScrollTop(list.scrollTop + (rowRect.top - listRect.top) - 8);
}

function resetLiveTranscript(hint = '等待转写开始') {
    liveTranscriptState.run = null;
    liveTranscriptState.nextIndex = 0;
    liveTranscriptState.rows = 0;
    liveTranscriptState.follows = true;
    liveTranscriptState.pageLabel = '';
    liveTranscriptState.programmaticScrollAt = 0;
    liveTranscriptState.manualScrollUntil = 0;
    // 实时行也登记在 transcriptRows 里（高亮/跟读共用一份），换轮次时一起摘掉
    if (activeTranscriptRow && activeTranscriptRow.el.classList.contains('live-transcript-line')) {
        activeTranscriptRow.el.classList.remove('is-active');
        activeTranscriptRow = null;
    }
    transcriptRows = transcriptRows.filter(
        (row) => !row.el.classList.contains('live-transcript-line')
    );
    const hintNode = byId('previewSubtitleHint');
    if (hintNode) hintNode.textContent = hint;
    const list = byId('previewSubtitleList');
    if (!list) return;
    const empty = document.createElement('p');
    empty.className = 'preview-subtitle-empty';
    empty.textContent = LIVE_SUBTITLE_EMPTY;
    list.replaceChildren(empty);
}

function appendLiveTranscriptRows(segments) {
    const list = byId('previewSubtitleList');
    if (!list || !segments.length) return;
    const fragment = document.createDocumentFragment();
    for (const segment of segments) {
        const text = String(segment.text || '').trim();
        if (!text) continue;
        const row = document.createElement('div');
        row.className = 'transcript-line live-transcript-line';
        const time = document.createElement('time');
        time.textContent = `[${liveTranscriptClock(segment.start)}]`;
        const body = document.createElement('span');
        body.textContent = text;
        row.append(time, body);
        fragment.append(row);
        // 播放器跟读靠 transcriptRows：实时行不登记进去，timeupdate 就找不到可高亮的行
        transcriptRows.push({
            start: Math.max(0, Number(segment.start) || 0),
            end: Math.max(0, Number(segment.end) || Number(segment.start) || 0),
            el: row,
        });
        liveTranscriptState.rows += 1;
    }
    if (!fragment.childNodes.length) return;
    const empty = list.querySelector('.preview-subtitle-empty');
    if (empty) empty.remove();
    list.append(fragment);
    // 预览正播着同一条视频时，滚动位置交给播放进度（highlightTranscriptAt），
    // 否则新字幕一直抢占到底部，正在看的那一句会被顶走；没有播放器时才跟最新一行。
    const followsPlayback = previewFollowsTaskTranscript();
    if (liveTranscriptState.follows && !followsPlayback) {
        scrollLiveTranscriptToBottom();
    } else if (followsPlayback) {
        // 暂停在某一秒时新字幕也可能到达：立刻按当前播放位置补一次高亮，不必等下一次 timeupdate
        const previewVideo = byId('previewVideo');
        if (previewVideo && Number.isFinite(previewVideo.currentTime)) {
            highlightTranscriptAt(previewVideo.currentTime);
        }
    }
}

// 转写中的增量推送：按 run / i 合并，返回 true 表示这次有实时字幕可用。
// 转写结束、进入截图或生成笔记后只把提示改成「转写完成」，不再追加；
// 完成后也把最后一批字幕留在栏里，旁边有播放器时还能对着看。
function renderLiveTranscript(task) {
    const live = task && task.live_transcript;
    if (!task || task.status !== 'processing') return false;
    if (!live || !Array.isArray(live.segments)) return false;
    const run = Number(live.run) || 0;
    const total = Number(live.total) || live.segments.length;
    const first = live.segments.length
        ? Number(live.segments[0].i) || 0
        : liveTranscriptState.nextIndex;
    if (liveTranscriptState.run !== run || first > liveTranscriptState.nextIndex) {
        // 新一轮转写，或打开页面时已经错过窗口：清空重来，别把不同轮次的字幕拼在一起
        resetLiveTranscript();
        liveTranscriptState.run = run;
        liveTranscriptState.nextIndex = 0;
    }
    appendLiveTranscriptRows(
        live.segments.filter((segment) => Number(segment.i) >= liveTranscriptState.nextIndex)
    );
    liveTranscriptState.nextIndex = Math.max(liveTranscriptState.nextIndex, total);
    const hint = byId('previewSubtitleHint');
    if (hint) {
        const page = String(live.page_label || '').trim();
        liveTranscriptState.pageLabel = page;
        const clock = Number(live.position) > 0 ? liveTranscriptClock(live.position) : '';
        // 硬字幕是逐帧 OCR，说「识别中」；转写完进入截图 / 大模型阶段就改口「转写完成」
        const recognizing = page === '硬字幕';
        const state = Number(task.step) >= 5 ? '转写完成' : (recognizing ? '识别中' : '转写中');
        hint.textContent = [
            page,
            state,
            total > 0 ? `${total} 段` : '',
            state !== '转写完成' && clock ? `到 ${clock}` : '',
        ].filter(Boolean).join(' · ');
    }
    return true;
}

// 平台字幕 / 复用转录这类没有逐段事件的路线：等 transcript.json 落盘后（第 5 步
// 之前已经写好）一次性把成稿填进同一块字幕栏，别让它一直空着。
function maybeFillTranscriptPanelFromFile(task) {
    if (!task || task.status !== 'processing' || Number(task.step) < 5) return;
    if (!currentTaskId || liveTranscriptState.finalTaskId === currentTaskId) return;
    if (liveTranscriptState.rows > 0) return;
    const taskId = currentTaskId;
    liveTranscriptState.finalTaskId = taskId;
    fetch(`${API_BASE}/task/${encodeURIComponent(taskId)}/transcript?output_format=json`, {
        cache: 'no-store'
    })
        .then((response) => readResponse(response, '读取转录失败'))
        .then((data) => {
            if (currentTaskId !== taskId || liveTranscriptState.rows > 0) return;
            const segments = Array.isArray(data.segments) ? data.segments : [];
            appendLiveTranscriptRows(segments);
            liveTranscriptState.nextIndex = segments.length;
            const hint = byId('previewSubtitleHint');
            if (hint) hint.textContent = `转写完成 · ${segments.length} 段`;
        })
        .catch(() => {
            // 失败不打扰用户：只是字幕栏空着，任务本身的日志里有真正的原因
            if (liveTranscriptState.finalTaskId === taskId) {
                liveTranscriptState.finalTaskId = null;
            }
        });
}

function updateLiveTranscript(task) {
    if (renderLiveTranscript(task)) return;
    maybeFillTranscriptPanelFromFile(task);
}

// 结果已落地时最后一个轮询可能已经是 completed，renderLiveTranscript 不再跑；
// 这里补一句收尾，别让字幕栏标题停在「识别中 · 到 03:20」。
function markLiveTranscriptFinished() {
    if (liveTranscriptState.rows <= 0) return;
    const hint = byId('previewSubtitleHint');
    if (hint) hint.textContent = `转写完成 · ${liveTranscriptState.rows} 段`;
}

// ---- 手动字幕区域：在结果区视频上框选 OCR 只读的区域，并用它重跑 ----
// 区域用整帧比例保存（x/y/w/h），和后端 crop_frame_region 同一套坐标；
// 视频有黑边时按 object-fit: contain 后的实际内容区换算，框选不会偏。
function hardsubRegionTargetVideo() {
    const preview = byId('previewSection');
    const previewVideo = byId('previewVideo');
    // 预览不必等结果落地才可框选：只要画面已经解析出来并可见，它就是最新的目标。
    if (
        preview && !preview.classList.contains('is-empty')
        && !preview.classList.contains('is-idle')
        && previewVideo && !previewVideo.hidden && previewVideo.videoWidth > 0
    ) {
        return previewVideo;
    }
    const panel = byId('resultMediaPanel');
    const video = byId('resultVideo');
    if (
        panel && !panel.hidden && !panel.classList.contains('is-audio')
        && !panel.classList.contains('is-collapsed')
        && video && !video.hidden && video.videoWidth > 0
    ) {
        return video;
    }
    return null;
}

function hardsubPreviewTargetInfo() {
    if (!previewUrl) return null;
    const session = previewSession || {};
    const page = Number(session.page)
        || Number(byId('previewPage')?.value)
        || biliPageNumber(previewUrl)
        || 1;
    return {
        kind: 'preview',
        url: previewUrl,
        bvid: session.bvid || biliVideoId(previewUrl),
        page,
        pageCount: Array.isArray(session.pages) ? session.pages.length : 0,
    };
}

function hardsubRegionTargetInfo(video = hardsubRegionTargetVideo()) {
    if (!video) return null;
    if (video !== byId('previewVideo')) return { kind: 'result' };
    return hardsubPreviewTargetInfo();
}

// 预览和当前任务是不是同一条视频、同一个分 P。只有对得上才恢复旧任务；
// 换了视频还 resume 旧任务，OCR 会读旧视频，字幕也会串成上一条。
function previewTargetMatchesCurrentTask(target) {
    if (!target || target.kind !== 'preview') return true;
    if (!currentTaskId || currentTaskSourceType !== 'url' || !currentTaskSourceUrl) return false;
    const previewId = target.bvid || biliVideoId(target.url);
    const taskId = biliVideoId(currentTaskSourceUrl);
    if (previewId && taskId) {
        if (previewId !== taskId) return false;
    } else {
        const previewKey = comparableUrl(target.url);
        if (!previewKey || previewKey !== comparableUrl(currentTaskSourceUrl)) return false;
    }
    const page = Number(target.page) || 1;
    const scoped = Array.isArray(currentTaskBiliPages)
        ? currentTaskBiliPages
            .map((value) => Number(value))
            .filter((value) => Number.isInteger(value) && value > 0)
        : [];
    if (scoped.length) return scoped.length === 1 && scoped[0] === page;
    const taskUrlPage = urlPageParam(currentTaskSourceUrl);
    if (taskUrlPage > 0) return taskUrlPage === page;
    // 链接没写页码：单 P 视频的默认范围就是这一页；多 P 未显式指定时任务覆盖整条视频。
    return target.pageCount <= 1 && page === 1;
}

function hardsubPreviewTaskUrl(target) {
    if (target && target.bvid) return `https://www.bilibili.com/video/${target.bvid}`;
    return normalizeVideoInput(target && target.url) || (target && target.url) || '';
}

function updateHardsubRegionButton() {
    const resultButton = byId('adjustHardsubBtn');
    const previewButton = byId('previewHardsubBtn');
    const target = hardsubRegionTargetInfo();
    const isPreview = Boolean(target && target.kind === 'preview');
    if (resultButton) {
        // 预览占着画面时，框选按钮就在预览头部；结果区这枚先让位，避免两个同名按钮。
        resultButton.hidden = isPreview;
        resultButton.disabled = !target || isPreview;
        if (isPreview) {
            resultButton.title = '在预览画面上方的「调整字幕区域」里框选';
        } else if (!target) {
            resultButton.title = '这个任务没有可预览的画面，无法框选字幕区域';
        } else if (!previewTargetMatchesCurrentTask(target)) {
            resultButton.title = '在当前预览画面上框选 OCR 只读的字幕区域，并按这个视频重新生成字幕稿';
        } else {
            resultButton.title = '在画面上框选 OCR 只读的字幕区域，并用它重新生成字幕稿';
        }
    }
    if (previewButton) {
        previewButton.disabled = !isPreview;
        if (!isPreview) {
            previewButton.title = '解析出视频后，可在画面上框选 OCR 只读的字幕区域';
        } else if (!previewTargetMatchesCurrentTask(target)) {
            previewButton.title = '在当前预览画面上框选 OCR 只读的字幕区域，并按这个视频开始转写';
        } else {
            previewButton.title = '在画面上框选 OCR 只读的字幕区域，并用它重新识别';
        }
    }
}

function videoContentRect(video) {
    if (!video) return null;
    const rect = video.getBoundingClientRect();
    const viewWidth = Number(video.videoWidth) || 0;
    const viewHeight = Number(video.videoHeight) || 0;
    if (!rect.width || !rect.height || !viewWidth || !viewHeight) return null;
    // object-fit: contain：元素框里真正显示画面的区域，黑边不算
    const scale = Math.min(rect.width / viewWidth, rect.height / viewHeight);
    const width = viewWidth * scale;
    const height = viewHeight * scale;
    return {
        left: rect.left + (rect.width - width) / 2,
        top: rect.top + (rect.height - height) / 2,
        width,
        height,
    };
}

function hardsubRegionContentRect() {
    return videoContentRect(activeRegionVideo);
}

function clampRegionValue(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function resizeHardsubRegion(base, mode, dx, dy) {
    const MIN = 0.04;
    let { x, y, w, h } = base;
    if (mode === 'move') {
        x = clampRegionValue(x + dx, 0, 1 - w);
        y = clampRegionValue(y + dy, 0, 1 - h);
        return { x, y, w, h };
    }
    if (mode.includes('w')) {
        const right = x + w;
        x = clampRegionValue(x + dx, 0, right - MIN);
        w = right - x;
    }
    if (mode.includes('e')) {
        w = clampRegionValue(w + dx, MIN, 1 - x);
    }
    if (mode.includes('n')) {
        const bottom = y + h;
        y = clampRegionValue(y + dy, 0, bottom - MIN);
        h = bottom - y;
    }
    if (mode.includes('s')) {
        h = clampRegionValue(h + dy, MIN, 1 - y);
    }
    return { x, y, w, h };
}

function formatRegionPercent(value) {
    return `${Math.round(value * 100)}%`;
}

function renderHardsubRegionOverlay() {
    const editor = byId('hardsubRegionEditor');
    if (!editor || editor.hidden || !hardsubRegionState) return;
    const content = hardsubRegionContentRect();
    if (!content) {
        closeHardsubRegionEditor();
        return;
    }
    const box = byId('hardsubRegionBox');
    if (!box) return;
    const region = hardsubRegionState;
    box.style.left = `${content.left + region.x * content.width}px`;
    box.style.top = `${content.top + region.y * content.height}px`;
    box.style.width = `${Math.max(8, region.w * content.width)}px`;
    box.style.height = `${Math.max(8, region.h * content.height)}px`;
    const hint = byId('hardsubRegionHint');
    if (hint) {
        hint.textContent = '拖动 / 拉伸框住字幕：横向 '
            + `${formatRegionPercent(region.x)}–${formatRegionPercent(region.x + region.w)}`
            + '，纵向 '
            + `${formatRegionPercent(region.y)}–${formatRegionPercent(region.y + region.h)}`;
    }
}

function updateHardsubRegionPlayLabel() {
    const button = byId('hardsubRegionPlayBtn');
    if (!button) return;
    button.textContent = activeRegionVideo && activeRegionVideo.paused ? '播放' : '暂停';
}

function openHardsubRegionEditor() {
    const editor = byId('hardsubRegionEditor');
    if (!editor || !editor.hidden) return;
    const video = hardsubRegionTargetVideo();
    if (!video) {
        showToast('这个任务没有可预览的画面，无法框选字幕区域', 'info');
        return;
    }
    activeRegionVideo = video;
    // 预览的是另一条视频时，旧任务的选区不属于它，从默认字幕带开始框。
    const target = hardsubRegionTargetInfo(video);
    hardsubRegionState = previewTargetMatchesCurrentTask(target) && currentHardsubRegion
        ? { ...currentHardsubRegion }
        : { ...DEFAULT_HARDSUB_REGION };
    const applyButton = byId('hardsubRegionApplyBtn');
    if (applyButton) {
        // 预览阶段还没有旧任务可“重新识别”，按钮文案直接说明会开始转写。
        applyButton.textContent = target && target.kind === 'preview'
            && !previewTargetMatchesCurrentTask(target)
            ? '用这个区域开始转写'
            : '用这个区域重新识别';
    }
    editor.hidden = false;
    video.pause();
    updateHardsubRegionPlayLabel();
    video.addEventListener('play', updateHardsubRegionPlayLabel);
    video.addEventListener('pause', updateHardsubRegionPlayLabel);
    if (typeof ResizeObserver === 'function') {
        hardsubRegionResizeObserver = new ResizeObserver(() => renderHardsubRegionOverlay());
        hardsubRegionResizeObserver.observe(video);
    }
    // 捕获阶段监听滚动：结果区内部的滚动容器也能触发重算
    window.addEventListener('scroll', renderHardsubRegionOverlay, true);
    window.addEventListener('resize', renderHardsubRegionOverlay);
    document.addEventListener('keydown', onHardsubRegionKeydown);
    video.scrollIntoView({ block: 'center', behavior: 'auto' });
    window.requestAnimationFrame(renderHardsubRegionOverlay);
    const box = byId('hardsubRegionBox');
    if (box) box.focus({ preventScroll: true });
}

function closeHardsubRegionEditor() {
    const editor = byId('hardsubRegionEditor');
    if (editor) editor.hidden = true;
    hardsubRegionDrag = null;
    if (hardsubRegionResizeObserver) {
        hardsubRegionResizeObserver.disconnect();
        hardsubRegionResizeObserver = null;
    }
    window.removeEventListener('scroll', renderHardsubRegionOverlay, true);
    window.removeEventListener('resize', renderHardsubRegionOverlay);
    document.removeEventListener('keydown', onHardsubRegionKeydown);
    if (activeRegionVideo) {
        activeRegionVideo.removeEventListener('play', updateHardsubRegionPlayLabel);
        activeRegionVideo.removeEventListener('pause', updateHardsubRegionPlayLabel);
    }
    activeRegionVideo = null;
    hardsubRegionState = null;
    const box = byId('hardsubRegionBox');
    if (box) box.classList.remove('is-dragging');
}

function onHardsubRegionPointerDown(event) {
    if (event.button !== 0 || !hardsubRegionState) return;
    const content = hardsubRegionContentRect();
    if (!content) return;
    const handle = event.target.closest('[data-region-handle]');
    hardsubRegionDrag = {
        mode: handle ? handle.dataset.regionHandle : 'move',
        startX: event.clientX,
        startY: event.clientY,
        region: { ...hardsubRegionState },
        content,
    };
    const box = byId('hardsubRegionBox');
    if (box) box.classList.add('is-dragging');
    event.preventDefault();
    event.stopPropagation();
}

function onHardsubRegionPointerMove(event) {
    const drag = hardsubRegionDrag;
    if (!drag) return;
    const dx = (event.clientX - drag.startX) / drag.content.width;
    const dy = (event.clientY - drag.startY) / drag.content.height;
    hardsubRegionState = resizeHardsubRegion(drag.region, drag.mode, dx, dy);
    renderHardsubRegionOverlay();
    event.preventDefault();
}

function onHardsubRegionPointerUp() {
    if (!hardsubRegionDrag) return;
    hardsubRegionDrag = null;
    const box = byId('hardsubRegionBox');
    if (box) box.classList.remove('is-dragging');
}

function onHardsubRegionKeydown(event) {
    if (!hardsubRegionState) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        closeHardsubRegionEditor();
    } else if (event.key === 'Enter') {
        const tag = event.target && event.target.tagName;
        if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA') return;
        event.preventDefault();
        applyHardsubRegion();
    }
}

function roundHardsubRegion(region) {
    const round = (value) => Math.round(value * 1000) / 1000;
    return {
        x: round(region.x),
        y: round(region.y),
        w: round(region.w),
        h: round(region.h),
    };
}

function applyHardsubRegion() {
    if (!hardsubRegionState) return;
    const region = roundHardsubRegion(hardsubRegionState);
    const target = hardsubRegionTargetInfo(activeRegionVideo);
    if (previewTargetMatchesCurrentTask(target)) currentHardsubRegion = region;
    closeHardsubRegionEditor();
    reexecuteWithHardsubRegion(region, target);
}

async function reexecuteWithHardsubRegion(region, target = null) {
    if (isSubmitting || isTaskActive) {
        showToast('已有任务正在处理中', 'info');
        return;
    }
    const previewTarget = target && target.kind === 'preview' ? target : null;
    const switchToPreview = Boolean(previewTarget)
        && !previewTargetMatchesCurrentTask(previewTarget);
    if (!currentTaskId && !switchToPreview) {
        showToast('没有可重新识别的任务', 'info');
        return;
    }
    if (switchToPreview) {
        const targetUrl = hardsubPreviewTaskUrl(previewTarget);
        if (!targetUrl) {
            showToast('当前预览没有可用的视频链接', 'info');
            return;
        }
        // 框选的是预览里的另一条视频：按它自己提交一条新任务，不能恢复旧任务。
        byId('sourceType').value = 'url';
        byId('videoUrl').value = targetUrl;
    } else if (previewTarget) {
        // 预览就是当前任务这条视频/这一 P：仍回到任务自己的来源链接恢复它。
        byId('sourceType').value = 'url';
        byId('videoUrl').value = currentTaskSourceUrl || hardsubPreviewTaskUrl(previewTarget);
    } else {
        // 重跑必须回到这条任务的实际来源：输入框里可能已经换成别的链接/文件
        byId('sourceType').value = currentTaskSourceType === 'url' ? 'url' : 'local';
        if (currentTaskSourceType === 'url' && currentTaskSourceUrl) {
            byId('videoUrl').value = currentTaskSourceUrl;
        }
    }
    toggleSourceType();
    updateVideoPlayButton();
    const pageNote = switchToPreview && previewTarget.page > 1 ? `（P${previewTarget.page}）` : '';
    showToast(
        switchToPreview
            ? `正在按当前预览视频${pageNote}开始识别，先生成字幕稿`
            : '正在用新区域重新识别，先生成字幕稿',
        'info'
    );
    await startSummary({
        resumeCurrent: !switchToPreview,
        retranscribe: true,
        transcriptOnly: true,
        ocrHardsub: true,
        preferSubtitles: false,
        hardsubRegion: region,
        biliPages: switchToPreview ? [previewTarget.page] : null,
        skipBiliPrompt: true,
    });
}

// restoreFocus：用户自己点「停止」/ Esc 时把焦点还给播放键；任务换了结果时静默停止。
// 舞台本身不消失：清空后回到「还没有视频」的样子，播放器与字幕栏继续摆在那里。
function closeLinkPreview({ restoreFocus = true } = {}) {
    previewToken += 1;
    previewPending = false;
    previewFailed = false;
    setPreviewStageFlags();
    resetPreviewPlayer();
    previewSession = null;
    unmountPreviewFromResult();
    const section = byId('previewSection');
    if (section) section.classList.remove('is-idle');
    byId('previewStatus').textContent = '';
    byId('previewVideo').hidden = true;
    byId('previewLoginRow').hidden = true;
    byId('previewPageField').hidden = true;
    byId('previewTitle').textContent = '';
    byId('previewMeta').textContent = '';
    setPreviewStageVisible(false);
    if (previewMediaWasVisible) {
        previewMediaWasVisible = false;
        const resultMedia = byId('resultMediaPanel');
        if (resultMedia) {
            resultMedia.hidden = false;
            setResultLayout();
        }
    }
    syncPreviewIdle();
    if (restoreFocus) {
        const button = byId('videoPlayBtn');
        if (button && !button.hidden) button.focus();
    }
}

async function resolvePreview(url, page) {
    const token = ++previewToken;
    previewPending = true;
    previewFailed = false;
    previewSession = null;
    setPreviewStageFlags({ busy: true });
    resetPreviewPlayer();
    byId('previewVideo').hidden = true;
    byId('previewLoginRow').hidden = true;
    byId('previewPageField').hidden = true;
    byId('previewTitle').textContent = 'B 站视频';
    byId('previewMeta').textContent = '';
    setPreviewStageVisible(false);
    syncPreviewIdle();
    setPreviewStatus('正在解析视频…');
    const body = { video_url: url };
    if (page) body.page = page;
    try {
        const response = await fetch(`${API_BASE}/bili-preview/resolve`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (token !== previewToken) return;
        const payload = await response.json().catch(() => null);
        if (token !== previewToken) return;
        if (!response.ok) {
            renderPreviewError(
                (payload && payload.detail) || '这个链接暂时播不了',
                response.status === 401
            );
            return;
        }
        mountPreview(payload);
    } catch (error) {
        if (token !== previewToken) return;
        renderPreviewError(`播放失败：${error.message || '本机后端没有响应'}`);
    }
}

function mountPreview(payload) {
    if (!payload || !payload.manifest_url) {
        renderPreviewError('后端没有返回可播放的流');
        return;
    }
    previewPending = false;
    previewFailed = false;
    previewSession = payload;
    setPreviewStageFlags();
    byId('previewTitle').textContent = payload.title || 'B 站视频';
    byId('previewMeta').textContent = previewMetaText(payload);
    renderPreviewPages(payload);
    byId('previewVideo').hidden = false;
    setPreviewStageVisible(true);
    syncPreviewIdle();
    setPreviewStatus('');
    startPreviewPlayback(payload);
}

function previewMetaText(payload) {
    const parts = [];
    if (Array.isArray(payload.pages) && payload.pages.length > 1) {
        parts.push(`P${payload.page} ${payload.part || ''}`.trim());
    }
    const duration = formatPageDuration(payload.duration);
    if (duration) parts.push(duration);
    if (payload.height) parts.push(`${payload.height}P`);
    return parts.join(' · ');
}

function renderPreviewPages(payload) {
    const field = byId('previewPageField');
    const select = byId('previewPage');
    if (!field || !select) return;
    const pages = Array.isArray(payload.pages) ? payload.pages : [];
    if (pages.length <= 1) {
        field.hidden = true;
        return;
    }
    select.innerHTML = '';
    pages.forEach((pageItem) => {
        const option = document.createElement('option');
        option.value = String(pageItem.page);
        option.textContent = `P${pageItem.page} ${pageItem.part || ''}`.trim();
        select.append(option);
    });
    select.value = String(payload.page);
    field.hidden = false;
}

function startPreviewPlayback(payload) {
    resetPreviewPlayer();
    const video = byId('previewVideo');
    if (!window.dashjs || !window.dashjs.MediaPlayer) {
        usePreviewFallback(payload, '播放器脚本没有加载，已切换到兼容播放');
        return;
    }
    let player = null;
    try {
        player = window.dashjs.MediaPlayer().create();
        if (player.updateSettings) {
            try {
                const qualities = Array.isArray(payload.qualities) ? payload.qualities : [];
                const topBitrate = qualities.reduce(
                    (best, item) => Math.max(best, Number(item.bandwidth) || 0),
                    0
                );
                player.updateSettings({
                    debug: { logLevel: 2 },
                    // 本机播放带宽通常充足：起始就按最高档估，避免先放 480P 再慢慢爬
                    streaming: topBitrate > 0
                        ? { abr: { initialBitrate: { video: topBitrate } } }
                        : {}
                });
            } catch {
                // 新版 dash.js 没有这些字段时跳过，不影响播放
            }
        }
        player.on(window.dashjs.MediaPlayer.events.ERROR, () => {
            if (previewPlayer !== player) return;
            usePreviewFallback(payload, 'DASH 播放失败，已切换到兼容播放');
        });
        // 用户是点播放键进来的：直接开播，弹窗里才有画面（MSE 不播时不吐首帧）
        player.initialize(video, payload.manifest_url, true);
    } catch {
        usePreviewFallback(payload, '播放器初始化失败，已切换到兼容播放');
        return;
    }
    previewPlayer = player;
    const started = video.play();
    if (started && typeof started.catch === 'function') started.catch(() => {});
}

function usePreviewFallback(payload, message) {
    resetPreviewPlayer();
    const video = byId('previewVideo');
    if (!payload || !payload.fallback_url) {
        renderPreviewError(message || '播放器加载失败');
        return;
    }
    video.hidden = false;
    video.src = payload.fallback_url;
    video.load();
    const started = video.play();
    if (started && typeof started.catch === 'function') started.catch(() => {});
    setPreviewStatus(message || '已切换到兼容播放');
}

function resetPreviewPlayer() {
    const player = previewPlayer;
    previewPlayer = null;
    if (player) {
        try {
            player.reset();
        } catch {
            // 已经销毁过就算了，这里只是清理
        }
    }
    const video = byId('previewVideo');
    if (!video) return;
    try {
        video.pause();
    } catch {
        // 还没开始播放
    }
    video.removeAttribute('src');
    video.load();
}

function setPreviewStatus(message, isError = false) {
    const status = byId('previewStatus');
    if (!status) return;
    status.textContent = message || '';
    status.classList.toggle('error', Boolean(isError) && Boolean(message));
}

function renderPreviewError(message, needLogin = false) {
    previewPending = false;
    previewFailed = true;
    setPreviewStageFlags({ failed: true });
    resetPreviewPlayer();
    byId('previewVideo').hidden = true;
    byId('previewLoginRow').hidden = !needLogin;
    setPreviewStageVisible(false);
    syncPreviewIdle();
    setPreviewStatus(message || '这个链接暂时播不了', true);
}

// 有画面就显示 video、收起占位；没画面反过来。舞台本身始终在（除非 is-idle 让位）
function setPreviewStageVisible(visible) {
    const section = byId('previewSection');
    if (section) section.classList.toggle('is-empty', !visible);
    updateHardsubRegionButton();
}

// 解析中 / 解析失败时「停止」也要留着：卡住的请求能取消，失败后也能收回舞台
function setPreviewStageFlags({ busy = false, failed = false } = {}) {
    const section = byId('previewSection');
    if (!section) return;
    section.classList.toggle('is-busy', Boolean(busy));
    section.classList.toggle('is-error', Boolean(failed));
}

// 正在播到哪一行就高亮哪一行：读字幕稿时不用自己找位置。
// 实时字幕栏还要把这一行滚进视野——转写速度通常快于播放，不滚的话看到的永远是最新一句，
// 跟正在播的画面完全对不上。
function highlightTranscriptAt(seconds) {
    if (!transcriptRows.length) return;
    let low = 0;
    let high = transcriptRows.length - 1;
    let found = null;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (transcriptRows[mid].start <= seconds) {
            found = transcriptRows[mid];
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    if (found === activeTranscriptRow) return;
    if (activeTranscriptRow) activeTranscriptRow.el.classList.remove('is-active');
    activeTranscriptRow = found;
    if (activeTranscriptRow) {
        activeTranscriptRow.el.classList.add('is-active');
        scrollLiveTranscriptRowIntoView(activeTranscriptRow);
    }
}

// 笔记正文里的 [MM:SS] / [起-终] 也做成可点击：它们才是"看到某个观点想回去听"的入口。
// 只改文本节点、跳过 <a>/<code>/<pre>，所以不会碰到链接、代码块和已生成的按钮。
function decorateNoteTimestamps(root) {
    if (!root || !canJumpToTime()) return;
    const pattern = new RegExp(NOTE_CLOCK_SOURCE, 'g');
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) {
        const parent = node.parentElement;
        if (!parent || parent.closest('pre, code, a, button')) continue;
        const text = node.nodeValue || '';
        if (!new RegExp(NOTE_CLOCK_SOURCE).test(text)) continue;
        const fragment = document.createDocumentFragment();
        let cursor = 0;
        for (const match of text.matchAll(pattern)) {
            const start = parseClock(match[1]);
            if (start === null) continue;
            fragment.append(document.createTextNode(text.slice(cursor, match.index)));
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'note-timestamp';
            button.dataset.start = String(start);
            button.title = `跳到 ${match[0].slice(1, -1)}`;
            button.textContent = match[0];
            fragment.append(button);
            cursor = match.index + match[0].length;
        }
        if (!cursor) continue;
        fragment.append(document.createTextNode(text.slice(cursor)));
        parent.replaceChild(fragment, node);
    }
}

function onMarkdownContentClick(event) {
    const target = event.target.closest('[data-start]');
    if (!target) return;
    event.preventDefault();
    const seconds = Number(target.dataset.start);
    if (Number.isFinite(seconds)) jumpToTime(seconds);
}

function bindResultVideoEvents() {
    const video = byId('resultVideo');
    if (!video) return;
    video.addEventListener('timeupdate', () => {
        if (!Number.isFinite(video.currentTime)) return;
        highlightTranscriptAt(video.currentTime);
    });
}

// 预览替任务播放器占着左栏时，字幕也要跟着它走：同一块位置，点任务播放器的播放键
// 会跟读，点 URL 栏的播放键却不跟，看起来就是两套播放。只在「确实是同一条视频、
// 同一个分 P」时才跟——输入框里可以换成另一条链接，拿别人的秒数去高亮当前任务的
// 字幕是错的。
function biliVideoId(value) {
    const match = String(value || '').match(/BV[0-9A-Za-z]{10}/);
    return match ? match[0] : '';
}

// 分 P 的秒数各算各的：P2 的时间不能拿去高亮 P1 的字幕，所以页码也要对上。
function biliPageNumber(value) {
    const match = String(value || '').match(/[?&]p=(\d+)/);
    return match ? Number(match[1]) : 1;
}

// 短链（b23.tv）里没有 BV 号：退回规范化 URL 比较（忽略大小写、协议、结尾斜杠）。
function comparableUrl(value) {
    const url = normalizeVideoInput(value);
    if (!url) return '';
    try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase().replace(/^(www|m|v)\./, '');
        return `${host}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch {
        return url.toLowerCase();
    }
}

function previewFollowsTaskTranscript() {
    // 任务进行中 currentSourceUrl 还是空的（result 没落地），退到任务自身的来源做比较：
    // 只要预览播的确实是这条任务的视频，转写过程中也要跟读，而不是等结果出来才跟。
    const taskUrl = currentSourceUrl || currentTaskSourceUrl;
    if (!transcriptRows.length || !previewHasContent() || !taskUrl) return false;
    const previewId = (previewSession && previewSession.bvid) || biliVideoId(previewUrl);
    const taskId = biliVideoId(taskUrl);
    if (previewId && taskId) {
        if (previewId !== taskId) return false;
    } else {
        const previewUrlKey = comparableUrl(previewUrl);
        if (!previewUrlKey || previewUrlKey !== comparableUrl(taskUrl)) return false;
    }
    const previewPage = Number(previewSession && previewSession.page) || 0;
    if (!previewIsInResult()) {
        // 多分 P 任务进行中时字幕栏只装当前这一页：预览停在别的 P 上就别拿这一页的
        // 秒数去高亮那一页的画面（合成稿的结果页仍按原来的整条时间轴处理）。
        const livePage = Number((liveTranscriptState.pageLabel.match(/分 P (\d+)/) || [])[1]);
        if (livePage && previewPage && previewPage !== livePage) return false;
    }
    return !previewPage || previewPage === biliPageNumber(taskUrl);
}

function bindPreviewVideoEvents() {
    const video = byId('previewVideo');
    if (!video) return;
    video.addEventListener('timeupdate', () => {
        if (!Number.isFinite(video.currentTime)) return;
        if (!previewFollowsTaskTranscript()) return;
        highlightTranscriptAt(video.currentTime);
    });
}

// 1.4.1 之前笔记里写的是 ./images/，磁盘上一直是 frames/；两种都要认，
// 否则历史任务重新打开时截图照样显示不出来。
const NOTE_IMAGE_RE = /!\[([^\]]*)\]\(\.\/(?:frames|images)\/([^)]+)\)/g;
const SERVED_IMAGE_RE = new RegExp(
    `!\\[([^\\]]*)\\]\\((${API_BASE}/image/[^)]+)\\)`,
    'g'
);

function replaceImagePaths(markdown) {
    if (!currentTaskId) return markdown;
    return markdown.replace(
        NOTE_IMAGE_RE,
        `![$1](${API_BASE}/image/${encodeURIComponent(currentTaskId)}/$2)`
    );
}

// 数学片段（$...$ / $$...$$）先摘成纯字母数字占位符，marked + DOMPurify 之后再
// 回填 KaTeX 本地渲染结果：KaTeX 产物依赖 inline style 与 <math> 标签，过不了
// 下面的 sanitize 白名单，也不该过——它是本机从数学源码生成的可信输出。
// 行内公式的内容不允许以空白开头/结尾且不跨行，避免把两个独立的 $ 符号误认成一对。
const MATH_SEGMENT_RE = /\$\$([\s\S]+?)\$\$|\$([^\s$](?:[^$\n]*[^\s$])?)\$/g;
const MATH_PLACEHOLDER_RE = /MATHSEGZ(\d+)ZEND/g;

function extractMathSegments(markdown) {
    const segments = [];
    // 代码块（``` 围栏）内是字面文本：与后端公式归一化同一套约定，只处理偶数段
    const parts = markdown.split('```').map((part, index) => {
        if (index % 2 === 1) return part;
        return part.replace(MATH_SEGMENT_RE, (match, display, inline) => {
            segments.push({
                source: (display ?? inline ?? '').trim(),
                displayMode: display !== undefined,
            });
            return `MATHSEGZ${segments.length - 1}ZEND`;
        });
    });
    return { markdown: parts.join('```'), segments };
}

function restoreMathSegments(html, segments) {
    if (!segments.length) return html;
    return html.replace(MATH_PLACEHOLDER_RE, (match, indexText) => {
        const segment = segments[Number(indexText)];
        if (!segment) return match;
        const fallback = escapeHtml(
            segment.displayMode ? `$$${segment.source}$$` : `$${segment.source}$`
        );
        if (typeof katex === 'undefined') return fallback;
        try {
            return katex.renderToString(segment.source, {
                displayMode: segment.displayMode,
                throwOnError: false,
            });
        } catch {
            return fallback;
        }
    });
}

function renderMarkdownBase(markdown) {
    if (typeof marked === 'undefined' || typeof DOMPurify === 'undefined') {
        return `<pre>${escapeHtml(markdown)}</pre>`;
    }
    return DOMPurify.sanitize(marked.parse(markdown), {
        USE_PROFILES: { html: true },
        FORBID_TAGS: [
            'button', 'embed', 'form', 'iframe', 'input', 'math', 'object',
            'option', 'select', 'style', 'svg', 'textarea'
        ],
        FORBID_ATTR: ['style']
    });
}

function renderMarkdown(markdown) {
    const { markdown: protectedMarkdown, segments } = extractMathSegments(markdown);
    return restoreMathSegments(renderMarkdownBase(protectedMarkdown), segments);
}

async function downloadSummary() {
    if (isDownloading || !currentMarkdown) return;
    const format = byId('formatSelect').value;
    if (format === 'png') {
        await exportSummaryImage();
        return;
    }
    if (format === 'markdown') {
        await downloadMarkdownFile();
        return;
    }
    if (format === 'docx') {
        await downloadDocxFile();
        return;
    }
    if (format === 'srt') {
        await downloadSrtFile();
        return;
    }

    let htmlSource = currentHtml || currentMarkdown;
    if (format === 'html' && htmlSource.includes(`${API_BASE}/image/`)) {
        setDownloading(true);
        showToast('正在把截图嵌入 HTML，请稍候', 'info');
        try {
            htmlSource = await inlineServedImages(htmlSource);
        } finally {
            setDownloading(false);
        }
    }

    const formats = {
        html: { content: convertToHtml(htmlSource), extension: '.html', mime: 'text/html' },
        json: { content: convertToJson(currentMarkdown), extension: '.json', mime: 'application/json' },
        txt: { content: stripMarkdown(currentMarkdown), extension: '.txt', mime: 'text/plain' }
    };
    const selected = formats[format] || { content: currentMarkdown, extension: '.md', mime: 'text/markdown' };
    triggerBlobDownload(
        new Blob([selected.content], { type: selected.mime }),
        selected.extension,
        noteFileName(selected.extension)
    );
    showToast('下载已开始', 'success');
}

function toggleImageLayout() {
    byId('imageLayoutSelect').hidden = byId('formatSelect').value !== 'png';
}

// 收起时间轴时复制出去的是纯文本：去掉行首 [00:02-00:04] 与那句标题
function stripTranscriptTimestamps(text) {
    return String(text)
        .replace(/^# 带时间戳转录\s*$/m, '# 转录正文')
        .replace(/^\[[^\]]+\]\s*/gm, '');
}

function transcriptTimelineVisible() {
    const box = byId('showTranscriptTimeline');
    return Boolean(box && box.checked);
}

function handleTranscriptTimelineChange() {
    // 时间轴一直在屏幕上；这个开关只决定复制时带不带它
    prefs.global.show_transcript_timeline = transcriptTimelineVisible();
    persistPrefs();
}

async function copyFullNote() {
    if (!currentMarkdown) return validationError('没有可复制的笔记');
    const clean = isTranscriptTask && !transcriptTimelineVisible();
    await copyTextToClipboard(
        clean ? stripTranscriptTimestamps(currentMarkdown) : currentMarkdown,
        clean ? '字幕稿已复制（不含时间轴）' : (isTranscriptTask ? '字幕稿已复制' : '完整笔记已复制')
    );
}

function copyTextFallback(value) {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.className = 'clipboard-fallback';
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();
    if (!copied) throw new Error('浏览器未授予剪贴板权限');
}

async function exportSummaryImage() {
    if (typeof html2canvas === 'undefined') {
        showToast('图片导出组件未加载，请刷新页面后重试', 'error');
        return;
    }
    setDownloading(true);
    const stage = document.createElement('div');
    stage.className = 'image-export-stage';
    const sheet = document.createElement('article');
    sheet.className = 'image-export-sheet';
    sheet.innerHTML = renderMarkdown(currentHtml || currentMarkdown);
    stage.append(sheet);
    document.body.append(stage);
    try {
        if (document.fonts?.ready) await document.fonts.ready;
        await waitForExportImages(sheet);
        const width = sheet.scrollWidth;
        const height = sheet.scrollHeight;
        const areaScale = Math.sqrt(40_000_000 / Math.max(1, width * height));
        const heightScale = 30_000 / Math.max(1, height);
        const scale = Math.min(2, areaScale, heightScale);
        if (scale < 0.75) {
            throw new Error('笔记内容过长，暂时无法稳定导出图片，请改用 HTML 或 Markdown');
        }
        const canvas = await html2canvas(sheet, {
            backgroundColor: '#ffffff',
            scale,
            useCORS: true,
            logging: false,
            width,
            height,
            windowWidth: width
        });
        const requestedLayout = byId('imageLayoutSelect').value;
        const paginate = requestedLayout === 'portrait' || canvas.height > 16_000;
        if (paginate) {
            if (requestedLayout === 'long') {
                showToast('笔记较长，已自动改为 3:4 分页图片', 'info');
            }
            await downloadCanvasPages(canvas);
        } else {
            triggerBlobDownload(await canvasToBlob(canvas), '.png', noteFileName('.png'));
        }
        showToast('图片导出已完成', 'success');
    } catch (error) {
        showToast(`图片导出失败：${error.message}`, 'error');
    } finally {
        stage.remove();
        setDownloading(false);
    }
}

async function waitForExportImages(root) {
    const images = Array.from(root.querySelectorAll('img'));
    await Promise.all(images.map((img) => {
        if (img.complete) return Promise.resolve();
        return new Promise((resolve) => {
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
            window.setTimeout(resolve, 5000);
        });
    }));
}

async function downloadCanvasPages(source) {
    const pageHeight = Math.round(source.width * 4 / 3);
    const pagePadding = Math.max(32, Math.round(source.width * 0.055));
    const contentHeight = pageHeight - pagePadding * 2;
    const overlap = Math.max(24, Math.round(source.width * 0.025));
    const pageAdvance = contentHeight - overlap;
    const pages = source.height <= contentHeight
        ? 1
        : 1 + Math.ceil((source.height - contentHeight) / pageAdvance);
    for (let index = 0; index < pages; index += 1) {
        const page = document.createElement('canvas');
        page.width = source.width;
        page.height = pageHeight;
        const context = page.getContext('2d');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, page.width, page.height);
        const sourceY = index * pageAdvance;
        const sliceHeight = Math.min(contentHeight, source.height - sourceY);
        context.drawImage(
            source,
            0,
            sourceY,
            source.width,
            sliceHeight,
            0,
            pagePadding,
            source.width,
            sliceHeight
        );
        const suffix = `-page-${String(index + 1).padStart(3, '0')}.png`;
        triggerBlobDownload(await canvasToBlob(page), suffix, noteFileName(suffix));
    }
}

function canvasToBlob(canvas) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(
            (blob) => blob ? resolve(blob) : reject(new Error('无法生成 PNG 文件')),
            'image/png'
        );
    });
}

async function downloadMarkdownFile() {
    if (!currentTaskId) return validationError('没有可下载的任务');
    setDownloading(true);
    try {
        const response = await fetch(`${API_BASE}/download/${encodeURIComponent(currentTaskId)}`);
        if (!response.ok) throw new Error(await extractErrorMessage(response, '下载失败'));
        const filename = serverFilename(response);
        triggerBlobDownload(await response.blob(), '.md', filename || noteFileName('.md'));
        showToast(
            /\.zip$/i.test(filename) ? '笔记与截图已打包下载，解压后 .md 里才显示截图' : '下载已开始',
            'success'
        );
    } catch (error) {
        showToast(`下载失败：${error.message}`, 'error');
    } finally {
        setDownloading(false);
    }
}

// Word 由后端生成：.docx 是 zip 包，截图要嵌进包内；浏览器端没有现成的
// Markdown→docx 组件，前端只负责把后端给的文件落盘。
async function downloadDocxFile() {
    if (!currentTaskId) return validationError('没有可下载的任务');
    setDownloading(true);
    try {
        const response = await fetch(
            `${API_BASE}/download/${encodeURIComponent(currentTaskId)}?format=docx`,
            { cache: 'no-store' }
        );
        if (!response.ok) throw new Error(await extractErrorMessage(response, '生成 Word 文档失败'));
        const filename = serverFilename(response);
        triggerBlobDownload(await response.blob(), '.docx', filename || noteFileName('.docx'));
        showToast('Word 文档已生成，下载已开始', 'success');
    } catch (error) {
        showToast(`下载失败：${error.message}`, 'error');
    } finally {
        setDownloading(false);
    }
}

// SRT 的时间轴只有后端那份分段里才有毫秒精度（transcript.md 的时间戳是整秒），
// 所以和 Markdown 一样走服务端给正文，前端只落成文件。
async function downloadSrtFile() {    if (!currentTaskId) return validationError('没有可下载的任务');
    setDownloading(true);
    try {
        const response = await fetch(
            `${API_BASE}/task/${encodeURIComponent(currentTaskId)}/transcript?output_format=srt`,
            { cache: 'no-store' }
        );
        const data = await readResponse(response, '导出字幕失败');
        if (typeof data.text !== 'string') throw new Error('后端未返回字幕正文');
        triggerBlobDownload(
            new Blob([data.text], { type: 'application/x-subrip;charset=utf-8' }),
            '.srt',
            noteFileName('.srt')
        );
        showToast('下载已开始', 'success');
    } catch (error) {
        showToast(`下载失败：${error.message}`, 'error');
    } finally {
        setDownloading(false);
    }
}

// 单文件 HTML 里的 /api/image 引用只在服务运行时解析得到，离开本机就是坏图，
// 所以导出前把截图逐张取回成 data URI。取不到的（任务已删）保留原引用，不整单失败。
async function inlineServedImages(markdown) {
    const urls = [...new Set(Array.from(markdown.matchAll(SERVED_IMAGE_RE), (match) => match[2]))];
    if (!urls.length) return markdown;
    const inlined = await Promise.all(urls.map(imageDataUri));
    const byUrl = new Map(urls.map((url, index) => [url, inlined[index]]));
    return markdown.replace(
        SERVED_IMAGE_RE,
        (match, alt, url) => (byUrl.get(url) ? `![${alt}](${byUrl.get(url)})` : match)
    );
}

async function imageDataUri(url) {
    try {
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) return '';
        const blob = await response.blob();
        return await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => resolve('');
            reader.readAsDataURL(blob);
        });
    } catch {
        return '';
    }
}

function serverFilename(response) {
    const header = response.headers.get('content-disposition') || '';
    const raw = header.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
        ?? header.match(/filename="?([^";]+)"?/i)?.[1];
    if (!raw) return '';
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
}

function setDownloading(active) {
    isDownloading = active;
    const button = byId('downloadMdBtn');
    button.disabled = active;
    button.classList.toggle('is-loading', active);
    button.querySelector('.btn-text').textContent = active ? '准备下载' : '下载';
}

// 网页端自己拼的文件名（txt / html / json / png / docx）。后端清洗过分 P 与非法字符，
// 这里只负责拼上扩展名；没有下载名时返回空串，让 triggerBlobDownload 兜时间戳。
function noteFileName(extension) {
    return currentDownloadName ? `${currentDownloadName}${extension}` : '';
}

function triggerBlobDownload(blob, extension, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename || `video_summary_${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}${extension}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function convertToHtml(markdown) {
    // 导出的单文件 html 不带 KaTeX 样式，公式保持 $ 原文（Typora/Obsidian 等可渲染）
    const body = renderMarkdownBase(markdown);
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>视频笔记</title></head><body><main>${body}</main></body></html>`;
}

function convertToJson(markdown) {
    return JSON.stringify({ summary: markdown, generated_at: new Date().toISOString(), format: 'markdown' }, null, 2);
}

function stripMarkdown(markdown) {
    return markdown.replace(/!\[[^\]]*\]\([^)]+\)/g, '').replace(/[#*`>|]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\n{3,}/g, '\n\n');
}

function escapeHtml(value) {
    const element = document.createElement('div');
    element.textContent = value;
    return element.innerHTML;
}

async function readResponse(response, fallbackMessage) {
    if (!response.ok) {
        const message = await extractErrorMessage(response, fallbackMessage);
        // 裸 5xx（连 detail 都取不到）是 1.4.2 那批悬案的同款症状：应答的可能根本
        // 不是本程序。自动补一次本机探测，把"端口被占/服务没答话"当场说清。
        if (response.status >= 500 && message.endsWith(`（HTTP ${response.status}）`)) {
            throw new Error(await probeLocalService(message));
        }
        throw new Error(message);
    }
    try {
        return await response.json();
    } catch {
        throw new Error('后端返回了无法解析的数据');
    }
}

async function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } catch (error) {
        if (error.name === 'AbortError') throw new Error('请求超时');
        throw error;
    } finally {
        window.clearTimeout(timeout);
    }
}

async function extractErrorMessage(response, fallbackMessage) {
    try {
        const data = await response.json();
        return data.detail || data.error || data.message || `${fallbackMessage}（HTTP ${response.status}）`;
    } catch {
        return `${fallbackMessage}（HTTP ${response.status}）`;
    }
}

let lastLocalProbeAt = 0;

async function probeLocalService(baseMessage) {
    const now = Date.now();
    if (now - lastLocalProbeAt < 8000) return baseMessage; // 轮询类调用别反复体检
    lastLocalProbeAt = now;
    const verdict = await probeHealth();
    return `${baseMessage}。自检：${verdict}`;
}

async function probeHealth() {
    try {
        const response = await fetchWithTimeout(`${API_BASE}/health`, {}, 2500);
        const data = await response.json().catch(() => null);
        if (data && data.service === 'VideoToNo') {
            return '本机服务在答话，但刚才那个 5xx 的响应体不是它发的 JSON，多半是后端内部崩了'
                + '（详情在 workspace\\_app.log；可点「本机自检」看完整报告）';
        }
        if (data) {
            return `这个端口的应答不是 VideoToNo（${JSON.stringify(data).slice(0, 80)}）`
                + '——端口被别的程序占着，托盘退出重开试试';
        }
        return '应答不是 JSON——端口八成被别的程序占了，托盘退出重开试试';
    } catch {
        return '本机服务没在答话——托盘可能已退出：右键托盘退出后重开，无效再重启电脑';
    }
}

async function runDiagnostics() {
    const button = byId('diagBtn');
    const report = byId('diagReport');
    button.disabled = true;
    button.textContent = '自检中…';
    report.hidden = false;
    report.textContent = '正在自检（本机端口 / 系统代理 / DNS / 直连对比，约几秒）…';
    try {
        const [healthVerdict, payload] = await Promise.all([
            probeHealth(),
            fetchWithTimeout(`${API_BASE}/diagnostics`, {}, 20000)
                .then((response) => readResponse(response, '自检请求失败'))
                .catch((error) => ({ ok: false, error: error.message })),
        ]);
        renderDiagnostics(report, payload, healthVerdict);
    } finally {
        button.disabled = false;
        button.textContent = '本机自检';
    }
}

function formatDiagnosticsText(payload, healthVerdict) {
    const lines = [];
    if (payload && payload.ok) {
        const checks = payload.checks || {};
        const service = checks.service || {};
        lines.push(`服务：VideoToNo v${service.version}（PID ${service.pid}，端口 ${service.port}，已运行 ${service.uptime_s} 秒）`);
        const loopback = checks.loopback_http || {};
        lines.push(`本机应答：${loopback.ok
            ? `HTTP ${loopback.status}，${loopback.is_ours ? '是本程序' : '不是本程序！'}`
            : `无应答（${loopback.error || '未知'}）`}`);
        const winsock = checks.winsock || {};
        lines.push(`Winsock：${winsock.ok ? `正常（试绑端口 ${winsock.port}）` : `异常（${winsock.error}）`}`);
        const proxy = checks.system_proxy || {};
        const registry = proxy.registry || {};
        lines.push(`系统代理：环境变量 ${proxy.env || '无'}；Windows 注册表 ${registry.available
            ? (registry.enabled
                ? `已启用 ${registry.server}${registry.listening === false ? '（那个端口上没有进程在听！）' : ''}`
                : '未启用')
            : '读不到'}`);
        Object.entries(checks.dns || {}).forEach(([host, entry]) => {
            lines.push(`DNS ${host}：${entry.ok ? entry.addresses.join(' / ') : `失败（${entry.error}）`}`);
        });
        const describe = (probe) => (probe && probe.ok ? `通（HTTP ${probe.status}）` : `不通（${(probe && probe.error) || '未知'}）`);
        const outbound = checks.outbound || {};
        lines.push(`直连 api.deepseek.com：${describe(outbound.direct)}`);
        lines.push(`走系统代理：${describe(outbound.with_system_proxy)}`);
        lines.push(`扫码登录可用调试端口：${checks.cdp_ports_free} 个`);
        (payload.hints || []).forEach((hint) => lines.push(`→ ${hint}`));
    } else {
        lines.push(`自检请求失败：${(payload && payload.error) || '未知原因'}`);
        lines.push(`本机探测：${healthVerdict}`);
    }
    return lines.join('\n');
}

function renderDiagnostics(report, payload, healthVerdict) {
    report.textContent = formatDiagnosticsText(payload, healthVerdict);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'button ghost compact-button';
    copy.textContent = '复制报告';
    copy.addEventListener('click', () => {
        copyTextToClipboard(report.textContent, '自检报告已复制');
    });
    report.appendChild(document.createElement('br'));
    report.appendChild(copy);
}

let updateOffer = null;

async function runStartupUpdateCheck() {
    try {
        const response = await fetchWithTimeout(`${API_BASE}/update/check`, {}, 10000);
        const data = await readResponse(response, '检查更新失败');
        if (!data.ok || !data.update_available) return;
        const ignored = (prefs.update && prefs.update.ignored_version) || '';
        if (ignored && ignored === data.latest_version) return;
        updateOffer = data;
        const notes = data.notes ? data.notes.trim().slice(0, 300) : '';
        byId('updateBody').textContent = `发现新版本 ${data.latest_version}（当前 v${data.current_version}）。`
            + (notes ? `\n\n更新内容（节选）：\n${notes}` : '')
            + '\n\n确定更新会打开 GitHub 发布页，下载后替换本程序即可。';
        byId('updateModal').hidden = false;
    } catch {
        // 启动自检失败不打扰：网络常态问题，托盘菜单里随时可以手动检查
    }
}

function acceptUpdateOffer() {
    byId('updateModal').hidden = true;
    if (updateOffer && updateOffer.release_url) {
        window.open(updateOffer.release_url, '_blank', 'noopener');
    }
}

function ignoreUpdateOffer() {
    if (updateOffer && updateOffer.latest_version) {
        prefs.update = prefs.update || {};
        prefs.update.ignored_version = updateOffer.latest_version;
        schedulePersist(persistPrefs);
    }
    byId('updateModal').hidden = true;
}

function dismissUpdateOffer() {
    byId('updateModal').hidden = true;
}

function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    byId('toastRegion').appendChild(toast);
    window.setTimeout(() => toast.remove(), 4200);
}
