// node --test tests/hardsub_region_target.test.js
// 直接加载前端脚本，钉住「选区重跑必须跟着画面走」：预览的是另一条视频/另一 P 时，
// 不能把输入框改回旧任务链接、也不能带 resumeCurrent 恢复旧任务。
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, '../frontend/script.js'), 'utf8');
const OLD_URL = 'https://www.bilibili.com/video/BV1Ljxw6hEuL';
const NEW_URL = 'https://www.bilibili.com/video/BV1xx411c7mD';
const REGION = { x: 0, y: 0.75, w: 1, h: 0.25 };

function setup() {
    const fields = {
        videoUrl: { value: '' },
        sourceType: { value: 'url' },
        previewPage: { value: '1' },
        adjustHardsubBtn: { disabled: false, hidden: false, title: '' },
        previewHardsubBtn: { disabled: true, hidden: false, title: '' },
        apiKey: { value: '' },
    };
    const calls = [];
    const document = {
        addEventListener() {},
        getElementById(id) { return fields[id] || {}; },
        createElement() { return { addEventListener() {}, append() {} }; },
    };
    const context = vm.createContext({
        document,
        URL,
        console,
        window: {
            setTimeout() { return 0; },
            clearTimeout() {},
            addEventListener() {},
            removeEventListener() {},
        },
        setTimeout() { return 0; },
        clearTimeout() {},
    });
    vm.runInContext(script, context);
    context.toggleSourceType = () => {};
    context.updateVideoPlayButton = () => {};
    context.showToast = (message, type) => calls.push({ kind: 'toast', message, type });
    context.startSummary = async (options) => {
        calls.push({ kind: 'summary', options });
    };
    return { context, fields, calls };
}

function setState(context, state) {
    const lines = Object.entries(state).map(
        ([key, value]) => `${key} = ${JSON.stringify(value)};`
    );
    vm.runInContext(lines.join('\n'), context);
}

function summaryCall(calls) {
    const call = calls.find((item) => item.kind === 'summary');
    assert.ok(call, '没有提交重跑请求');
    return call.options;
}

test('预览另一条视频后框选重跑：按预览视频新建任务，不恢复旧任务', async () => {
    const { context, fields, calls } = setup();
    setState(context, {
        currentTaskId: 'old-task',
        currentTaskSourceUrl: OLD_URL,
        currentTaskSourceType: 'url',
        currentTaskBiliPages: null,
        previewUrl: NEW_URL,
        previewSession: {
            bvid: 'BV1xx411c7mD',
            page: 1,
            pages: [{ page: 1, part: 'P1', duration: 80 }],
        },
    });
    fields.videoUrl.value = NEW_URL;
    fields.sourceType.value = 'url';

    assert.equal(
        vm.runInContext(
            'previewTargetMatchesCurrentTask(hardsubPreviewTargetInfo())',
            context
        ),
        false,
        '不同视频不能算同一个任务'
    );
    await vm.runInContext(
        `reexecuteWithHardsubRegion(${JSON.stringify(REGION)}, hardsubPreviewTargetInfo())`,
        context
    );

    assert.equal(fields.videoUrl.value, NEW_URL, '输入框不能被改回旧视频链接');
    assert.equal(fields.sourceType.value, 'url');
    const options = summaryCall(calls);
    assert.equal(options.resumeCurrent, false, '新视频不能 resumeCurrent');
    assert.deepEqual([...options.biliPages], [1]);
    assert.deepEqual({ ...options.hardsubRegion }, REGION);
    assert.equal(options.retranscribe, true);
    assert.equal(options.ocrHardsub, true);
    assert.equal(options.preferSubtitles, false);
    assert.equal(options.transcriptOnly, true);
});

test('预览就是当前任务这条视频：仍恢复旧任务并回到任务来源链接', async () => {
    const { context, fields, calls } = setup();
    setState(context, {
        currentTaskId: 'old-task',
        currentTaskSourceUrl: OLD_URL,
        currentTaskSourceType: 'url',
        currentTaskBiliPages: null,
        previewUrl: OLD_URL,
        previewSession: {
            bvid: 'BV1Ljxw6hEuL',
            page: 1,
            pages: [{ page: 1, part: 'P1', duration: 80 }],
        },
    });
    // 输入框里还留着别的链接也不影响：恢复的是当前任务自己的来源。
    fields.videoUrl.value = NEW_URL;

    assert.equal(
        vm.runInContext(
            'previewTargetMatchesCurrentTask(hardsubPreviewTargetInfo())',
            context
        ),
        true
    );
    await vm.runInContext(
        `reexecuteWithHardsubRegion(${JSON.stringify(REGION)}, hardsubPreviewTargetInfo())`,
        context
    );

    assert.equal(fields.videoUrl.value, OLD_URL);
    const options = summaryCall(calls);
    assert.equal(options.resumeCurrent, true);
    assert.equal(options.biliPages, null);
});

test('同一条多 P 视频预览了另一 P：只按预览的那一 P 新建任务', async () => {
    const { context, calls } = setup();
    setState(context, {
        currentTaskId: 'old-task',
        currentTaskSourceUrl: OLD_URL,
        currentTaskSourceType: 'url',
        currentTaskBiliPages: [1],
        previewUrl: OLD_URL,
        previewSession: {
            bvid: 'BV1Ljxw6hEuL',
            page: 2,
            pages: [
                { page: 1, part: 'P1', duration: 80 },
                { page: 2, part: 'P2', duration: 90 },
            ],
        },
    });

    assert.equal(
        vm.runInContext(
            'previewTargetMatchesCurrentTask(hardsubPreviewTargetInfo())',
            context
        ),
        false,
        '不同分 P 不能拿旧任务的转录恢复'
    );
    await vm.runInContext(
        `reexecuteWithHardsubRegion(${JSON.stringify(REGION)}, hardsubPreviewTargetInfo())`,
        context
    );

    const options = summaryCall(calls);
    assert.equal(options.resumeCurrent, false);
    assert.deepEqual([...options.biliPages], [2], '必须显式指定预览的那一 P');
});

test('多 P 任务未显式指定范围时覆盖整条视频，预览单 P 不能当同一条任务', () => {
    const { context } = setup();
    setState(context, {
        currentTaskId: 'old-task',
        currentTaskSourceUrl: OLD_URL,
        currentTaskSourceType: 'url',
        currentTaskBiliPages: null,
        previewUrl: OLD_URL,
        previewSession: {
            bvid: 'BV1Ljxw6hEuL',
            page: 1,
            pages: [{ page: 1 }, { page: 2 }],
        },
    });
    assert.equal(
        vm.runInContext(
            'previewTargetMatchesCurrentTask(hardsubPreviewTargetInfo())',
            context
        ),
        false
    );
});

test('预览目标给出的分 P 覆盖分 P 面板勾选，不会被带偏', () => {
    const { context, fields } = setup();
    fields.videoUrl.value = NEW_URL;
    fields.sourceType.value = 'url';
    context.biliPagesPanelVisible = () => true;
    context.checkedBiliPages = () => [1];
    const request = vm.runInContext(
        'validateAndBuildRequestBase(null, true, [2])',
        context
    );
    assert.ok(request);
    assert.deepEqual([...request.biliPages], [2]);
    assert.equal(request.videoUrl, NEW_URL);
});

test('预览还没出结果时：预览画面就是框选目标，预览头部按钮常驻可用', () => {
    const { context, fields } = setup();
    const classList = (...present) => ({ contains: (name) => present.includes(name) });
    fields.previewSection = { classList: classList() };
    fields.previewVideo = { hidden: false, videoWidth: 1280, videoHeight: 720 };
    fields.resultMediaPanel = { hidden: true, classList: classList() };
    fields.resultVideo = { hidden: true, videoWidth: 0, videoHeight: 0 };
    fields.previewHardsubBtn.disabled = true;
    fields.adjustHardsubBtn.hidden = false;
    setState(context, {
        currentTaskId: null,
        currentTaskSourceUrl: '',
        currentTaskSourceType: 'url',
        currentTaskBiliPages: null,
        previewUrl: NEW_URL,
        previewSession: {
            bvid: 'BV1xx411c7mD',
            page: 1,
            pages: [{ page: 1, part: 'P1', duration: 80 }],
        },
    });

    assert.equal(
        vm.runInContext('hardsubRegionTargetVideo() === byId("previewVideo")', context),
        true,
        '没有结果区时，预览画面也必须是可框选目标'
    );
    vm.runInContext('updateHardsubRegionButton()', context);
    assert.equal(fields.previewHardsubBtn.disabled, false, '预览头部的选区按钮应启用');
    assert.equal(fields.adjustHardsubBtn.hidden, true, '预览占着画面时结果区同名按钮让位');
});

test('没有任何旧任务时，从预览选区直接为预览视频开始转写', async () => {
    const { context, fields, calls } = setup();
    setState(context, {
        currentTaskId: null,
        currentTaskSourceUrl: '',
        currentTaskSourceType: 'url',
        currentTaskBiliPages: null,
        previewUrl: NEW_URL,
        previewSession: {
            bvid: 'BV1xx411c7mD',
            page: 1,
            pages: [{ page: 1, part: 'P1', duration: 80 }],
        },
    });
    fields.videoUrl.value = NEW_URL;
    fields.sourceType.value = 'url';

    await vm.runInContext(
        `reexecuteWithHardsubRegion(${JSON.stringify(REGION)}, hardsubPreviewTargetInfo())`,
        context
    );

    assert.equal(fields.videoUrl.value, NEW_URL);
    const options = summaryCall(calls);
    assert.equal(options.resumeCurrent, false);
    assert.deepEqual([...options.biliPages], [1]);
    assert.deepEqual({ ...options.hardsubRegion }, REGION);
    assert.equal(options.ocrHardsub, true);
    assert.equal(options.preferSubtitles, false);
});
