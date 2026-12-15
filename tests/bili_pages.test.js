const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, '../frontend/script.js'), 'utf8');
const video = 'https://www.bilibili.com/video/BV1xx411c7mD';
const payload = { pages: [{ page: 1 }, { page: 2 }], previous_pages: [1] };

function setup(url) {
    const boxes = [];
    const fields = {
        videoUrl: { value: url }, sourceType: { value: 'url' }, biliPagesPanel: {},
        biliPagesList: {
            set innerHTML(value) { boxes.length = 0; },
            append(row) { boxes.push(row.checkbox); },
            querySelectorAll() { return boxes.filter(box => box.checked); },
        },
    };
    const document = {
        addEventListener() {},
        getElementById(id) { return fields[id] || { value: '' }; },
        createElement() { return { addEventListener() {}, append(box) { this.checkbox = box; } }; },
    };
    const app = { document, URL };
    vm.runInNewContext(script, app);
    app.updateBiliPagesSummary = () => {};
    app.typedApiKey = () => '';
    return { app, fields, boxes };
}

test('新链接的页码优先于历史默认值，手动勾选和提交时的链接绑定', () => {
    const url = video + '?p=2';
    const { app, boxes, fields } = setup(url);
    app.renderBiliPagesPanel(url, payload);
    assert.deepEqual([...app.checkedBiliPages()], [2]);
    boxes[0].checked = true;
    const captured = app.validateAndBuildRequestBase(null, true);
    fields.videoUrl.value = video + '?p=1';
    assert.equal(app.validateAndBuildRequestBase(null, true).biliPages, null);
    app.renderBiliPagesPanel(fields.videoUrl.value, payload);
    const config = app.buildSummarizeConfig(captured.videoUrl, null, null, false, true, false, captured);
    assert.equal(config.video_url, url);
    assert.deepEqual([...config.bilibili_pages], [1, 2]);
});

test('未指定页码时沿用之前的勾选；打开具体任务时按该任务实际分 P 恢复', () => {
    const { app } = setup(video);
    app.renderBiliPagesPanel(video, payload);
    assert.deepEqual([...app.checkedBiliPages()], [1]);
    app.hideBiliPagesPanel();
    app.syncTaskContext({ source_url: video, bilibili_pages: [2] });
    assert.deepEqual([...app.validateAndBuildRequestBase('history', true).biliPages], [2]);
    app.renderBiliPagesPanel(video, payload, [2]);
    assert.deepEqual([...app.checkedBiliPages()], [2]);
});
