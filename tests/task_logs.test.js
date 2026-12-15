// node --test tests/task_logs.test.js：直接加载前端脚本，不触发整页初始化。
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, '../frontend/script.js'), 'utf8');

function setup() {
    const body = { hidden: true };
    const rows = [];
    let top = 0;
    const area = {
        get firstElementChild() { return rows[0]; },
        get clientHeight() { return body.hidden ? 0 : 40; },
        get scrollHeight() { return body.hidden ? 0 : Math.max(40, rows.length * 20); },
        get scrollTop() { return top; },
        set scrollTop(value) { top = Math.min(value, this.scrollHeight - this.clientHeight); },
        replaceChildren(...items) { rows.splice(0, rows.length, ...items); top = 0; },
        append(...items) { rows.push(...items); },
    };
    const document = {
        addEventListener() {},
        getElementById(id) { return { logArea: area, taskIslandBody: body }[id]; },
        createElement() {
            const row = { remove() { rows.splice(rows.indexOf(row), 1); } };
            row.classList = { contains: name => row.className.split(' ').includes(name) };
            return row;
        },
    };
    const app = { document };
    vm.runInNewContext(script, app);
    app.clearLogs();
    return { app, rows, area };
}

test('不变的行保留原节点，重复消息按序追加，本地提示不占服务端序号', () => {
    const { app, rows } = setup();
    app.updateLogs(['读取', '转写']);
    const original = rows[0];
    app.updateLogs(['读取', '转写']);
    assert.equal(rows[0], original);
    app.addLog('重试', 'warning');
    app.updateLogs(['读取', '转写', '转写']);
    assert.equal(rows[0], original);
    assert.equal(rows.length, 4);
    assert.match(rows[2].textContent, /重试$/);
    assert.equal(rows[3].textContent, '转写');
});

test('上翻时不抢滚动位置，折叠再展开也保留；回到底部恢复跟随', () => {
    const { app, rows, area } = setup();
    const logs = ['a', 'b', 'c', 'd'];
    app.updateLogs(logs);
    app.setTaskIslandExpanded(true);
    assert.equal(area.scrollTop, 40);
    area.scrollTop = 10;
    app.updateLogs([...logs, 'e']);
    app.addLog('本地提示');
    assert.equal(area.scrollTop, 10);
    app.setTaskIslandExpanded(false);
    app.updateLogs([...logs, 'e', 'f']);
    app.setTaskIslandExpanded(true);
    assert.equal(area.scrollTop, 10);
    area.scrollTop = area.scrollHeight;
    app.updateLogs([...logs, 'e', 'f', 'g']);
    assert.equal(area.scrollTop, rows.length * 20 - area.clientHeight);
});

test('服务端改写、截短和任务切换不残留旧行，降级提示只弹一次', () => {
    const { app, rows } = setup();
    let notices = 0;
    app.showToast = () => notices++;
    app.refreshWhisperModelHints = () => {};
    app.updateLogs(['a', '已自动降级']);
    app.updateLogs(['b', '已自动降级']);
    assert.equal(notices, 1);
    assert.equal(rows[0].textContent, 'b');
    app.updateLogs(['b']);
    assert.equal(rows.length, 1);
    app.updateLogs([]);
    assert.equal(rows[0].textContent, '等待任务开始');
    app.addLog('上传中');
    app.clearLogs();
    app.updateLogs(['新任务']);
    assert.deepEqual(rows.map(row => row.textContent), ['新任务']);
});
