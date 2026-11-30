'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { buildInjectionScript, loadDictionary, loadOverride, dictionaryStats } = require('../src/inject');
const { parseEtime } = require('../src/proc');

const ROOT = path.join(__dirname, '..');

function makeDom(nodes) {
  const storage = {};
  const sandbox = {
    console,
    WeakSet,
    WeakMap,
    Map,
    Set,
    JSON,
    Object,
    Array,
    String,
    RegExp,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1, FILTER_ACCEPT: 1 },
    localStorage: {
      getItem: k => (k in storage ? storage[k] : null),
      setItem: (k, v) => { storage[k] = String(v); },
      removeItem: k => { delete storage[k]; }
    }
  };
  sandbox.window = sandbox;
  sandbox.document = {
    documentElement: { nodeType: 1, tagName: 'HTML' },
    querySelectorAll: () => [],
    createTreeWalker: () => {
      let index = -1;
      return {
        nextNode() {
          index++;
          return index < nodes.length ? nodes[index] : null;
        }
      };
    }
  };
  return sandbox;
}

function textNode(value, parent, className = '', testid = '') {
  const el = {
    nodeType: 1,
    tagName: 'BUTTON',
    className,
    attributes: [],
    parentElement: null,
    // 贴近真实 DOM：缺失属性返回 null（不是空字符串），并提供 hasAttribute。
    getAttribute(name) {
      if (name === 'data-testid') return testid;
      return null;
    },
    hasAttribute(name) {
      return name === 'data-testid' && Boolean(testid);
    },
    setAttribute() {}
  };
  const node = { nodeType: 3, nodeValue: value, parentElement: el };
  el.childNodes = [node];
  return node;
}

function runRuntime(dict, node) {
  const script = buildInjectionScript(dict);
  const sandbox = makeDom([node.parentElement, node]);
  sandbox.window.__AGY_ZH_BRIDGE_DICT__ = dict;
  vm.runInNewContext(script.slice(script.indexOf('(function ()')), sandbox, { timeout: 5000 });
  return sandbox;
}

// ---- 中英切换（原地还原，不重载页面） ----

test('切换到英文：还原被翻译文本与属性，且停止自动翻译', () => {
  const el = {
    nodeType: 1,
    tagName: 'BUTTON',
    className: '',
    attributes: ['title'],
    parentElement: null,
    getAttribute(name) {
      if (name === 'data-testid') return null;
      return this.attributes[name];
    },
    hasAttribute(name) { return name in this.attributes; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; }
  };
  const node = { nodeType: 3, nodeValue: 'Settings', parentElement: el };
  el.childNodes = [node];
  const dict = { 'Settings': '设置', 'Save': '保存' };
  const script = buildInjectionScript(dict);
  const sandbox = makeDom([el, node]);
  sandbox.document.querySelectorAll = () => [];
  sandbox.window.__AGY_ZH_BRIDGE_DICT__ = dict;
  vm.runInNewContext(script.slice(script.indexOf('(function ()')), sandbox, { timeout: 5000 });
  assert.equal(node.nodeValue, '设置');

  const bridge = sandbox.window.__AGY_ZH_BRIDGE__;
  bridge.setLanguage('en');
  assert.equal(node.nodeValue, 'Settings');
  assert.equal(bridge.lang, 'en');
  assert.equal(sandbox.localStorage.getItem('agy-zh-bridge-lang'), 'en');

  // 英文模式下新出现的英文节点不应被翻译。
  const node2 = { nodeType: 3, nodeValue: 'Save', parentElement: el };
  el.childNodes.push(node2);
  const records = [
    { type: 'childList', addedNodes: [node2], target: el }
  ];
  // 通过 refresh 验证英文模式门控：refresh 在 en 模式下直接返回。
  bridge.refresh();
  assert.equal(node2.nodeValue, 'Save');
});

test('切回中文：重新翻译并保留属性还原记录', () => {
  const el = {
    nodeType: 1,
    tagName: 'BUTTON',
    className: '',
    attributes: { 'aria-label': 'Settings, current: A' },
    parentElement: null,
    getAttribute(name) { return this.attributes[name] ?? null; },
    hasAttribute(name) { return name in this.attributes; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; }
  };
  const node = { nodeType: 3, nodeValue: 'Settings', parentElement: el };
  el.childNodes = [node];
  const dict = { 'Settings': '设置' };
  const script = buildInjectionScript(dict);
  const sandbox = makeDom([el, node]);
  vm.runInNewContext(script, sandbox, { timeout: 5000 });

  const bridge = sandbox.window.__AGY_ZH_BRIDGE__;
  assert.equal(el.getAttribute('aria-label'), '设置，当前：A');
  bridge.setLanguage('en');
  assert.equal(node.nodeValue, 'Settings');
  assert.equal(el.getAttribute('aria-label'), 'Settings, current: A', '属性必须还原为原始值');

  bridge.toggleLanguage(); // en -> zh
  assert.equal(bridge.lang, 'zh');
  assert.equal(node.nodeValue, '设置');
  assert.equal(el.getAttribute('aria-label'), '设置，当前：A');
});

test('重注入：同指纹幂等 refresh，变指纹全量重建', () => {
  const el = {
    nodeType: 1,
    tagName: 'DIV',
    className: '',
    attributes: [],
    parentElement: null,
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute() {}
  };
  const node = { nodeType: 3, nodeValue: 'Settings', parentElement: el };
  el.childNodes = [node];
  const sandbox = makeDom([el, node]);

  const script1 = buildInjectionScript({ 'Settings': '设置' });
  vm.runInNewContext(script1, sandbox, { timeout: 5000 });
  assert.equal(typeof sandbox.window.__AGY_ZH_BRIDGE__.fingerprint, 'string');
  const handlerBefore = sandbox.window.__AGY_ZH_BRIDGE__;

  // 同词典重注入：指纹一致，复用现有实例（不重建、不破坏原文记录）。
  vm.runInNewContext(buildInjectionScript({ 'Settings': '设置' }), sandbox, { timeout: 5000 });
  assert.equal(sandbox.window.__AGY_ZH_BRIDGE__, handlerBefore, '同指纹必须复用现有实例');

  // 变词典重注入：指纹变化，全量重建实例；应用以英文原文重新渲染后，新译文生效。
  node.nodeValue = 'Settings'; // 模拟客户端重新渲染出的英文源文本
  vm.runInNewContext(buildInjectionScript({ 'Settings': '系统设置' }), sandbox, { timeout: 5000 });
  assert.notEqual(sandbox.window.__AGY_ZH_BRIDGE__, handlerBefore, '变指纹必须重建实例');
  assert.equal(node.nodeValue, '系统设置');
});

// ---- 声明式用户规则层 ----

test('用户规则：命中即整体替换并支持捕获组', () => {
  const rulesFile = path.join(os.tmpdir(), `agy-zh-rules-${Date.now()}.json`);
  fs.writeFileSync(rulesFile, JSON.stringify([
    { source: '^Compacting\\s*·\\s*(.+)$', target: '正在压缩上下文 · $1', flags: 'u' },
    { source: '^Syncing (.+?) to\\s+(.+)$', target: '正在同步 $1 到 $2' }
  ]));
  try {
    const node = textNode('Compacting · 3 steps', null);
    const script = buildInjectionScript({}, {}, { rulesPath: rulesFile });
    const sandbox = makeDom([node.parentElement, node]);
    vm.runInNewContext(script, sandbox, { timeout: 5000 });
    assert.equal(node.nodeValue, '正在压缩上下文 · 3 steps');

    const node2 = textNode('Syncing project to workspace', null);
    const sandbox2 = makeDom([node2.parentElement, node2]);
    vm.runInNewContext(script, sandbox2, { timeout: 5000 });
    assert.equal(node2.nodeValue, '正在同步 project 到 workspace');
  } finally {
    fs.unlinkSync(rulesFile);
  }
});

test('用户规则：优先于内置动态规则', () => {
  const rulesFile = path.join(os.tmpdir(), `agy-zh-rules-${Date.now()}.json`);
  fs.writeFileSync(rulesFile, JSON.stringify([
    { source: '^Worked for (\\d+) files?$', target: '用户规则：处理了 $1 个文件' }
  ]));
  try {
    const node = textNode('Worked for 5 files', null);
    const script = buildInjectionScript({}, {}, { rulesPath: rulesFile });
    const sandbox = makeDom([node.parentElement, node]);
    vm.runInNewContext(script, sandbox, { timeout: 5000 });
    assert.equal(node.nodeValue, '用户规则：处理了 5 个文件');
  } finally {
    fs.unlinkSync(rulesFile);
  }
});

test('用户规则：文件不存在时不影响运行', () => {
  const missing = path.join(os.tmpdir(), `agy-zh-rules-missing-${Date.now()}.json`);
  const script = buildInjectionScript({ 'Accept': '接受' }, {}, { rulesPath: missing });
  const node = textNode('Accept', null);
  const sandbox = makeDom([node.parentElement, node]);
  vm.runInNewContext(script, sandbox, { timeout: 5000 });
  assert.equal(node.nodeValue, '接受');
});

test('用户规则：非法 JSON 与非法条目必须报错', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-zh-test-rules-'));
  const badJson = path.join(dir, 'bad.json');
  fs.writeFileSync(badJson, '{ not json');
  assert.throws(() => require('../src/inject').loadRules(badJson), /不是合法 JSON/);

  const badEntry = path.join(dir, 'bad-entry.json');
  fs.writeFileSync(badEntry, JSON.stringify([{ source: 'x' }]));
  assert.throws(() => require('../src/inject').loadRules(badEntry), /缺少 target/);

  const badFlags = path.join(dir, 'bad-flags.json');
  fs.writeFileSync(badFlags, JSON.stringify([{ source: 'x', target: 'y', flags: 'z' }]));
  assert.throws(() => require('../src/inject').loadRules(badFlags), /flags 必须是/);

  const badRe = path.join(dir, 'bad-re.json');
  fs.writeFileSync(badRe, JSON.stringify([{ source: '(unterminated', target: 'y' }]));
  assert.throws(() => require('../src/inject').loadRules(badRe), /不是合法正则/);
});

test('词典规模与许可', () => {
  const dict = loadDictionary();
  assert.ok(Object.keys(dict).length > 500, '独立翻译词典应超过 500 条');
  assert.equal(dict['Accept'], '接受');
  const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
  assert.match(license, /MIT License/);
  assert.match(license, /huangziyuan-general/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'dict/CREDITS.md')), '不应存在第三方来源声明');
});

test('注入脚本包含词典但不包含 require', () => {
  const script = buildInjectionScript({ 'Accept': '接受' });
  assert.match(script, /__AGY_ZH_BRIDGE_DICT__/);
  assert.match(script, /MutationObserver/);
  assert.doesNotMatch(script, /\brequire\(/);
});

test('精确词条翻译', () => {
  const node = textNode('Accept', null);
  runRuntime({ 'Accept': '接受' }, node);
  assert.equal(node.nodeValue, '接受');
});

test('动态规则翻译', () => {
  const node = textNode('Worked for 3 files', null);
  runRuntime({}, node);
  assert.equal(node.nodeValue, '已处理 3 个文件');
});

test('选择器 aria-label 动态模板翻译', () => {
  const cases = [
    ['Select model, current: Gemini 3.8 Flash Medium', '选择模型，当前：Gemini 3.8 Flash Medium'],
    ['Where the agent runs, current: This Computer', '代理运行位置，当前：This Computer'],
    ['Agent permissions preset selector, current: Default', '代理权限预设选择器，当前：Default'],
    ['Welcome back, 黄子源. Where should we pick up?', '欢迎回来，黄子源。从哪里继续？'],
    ["Good to see you, 黄子源. What's next?", '很高兴见到你，黄子源。接下来做什么？']
  ];
  for (const [input, expected] of cases) {
    const node = textNode(input, null);
    runRuntime({ 'Where should we pick up?': '从哪里继续？' }, node);
    assert.equal(node.nodeValue, expected, input);
  }
});

test('缺失的 data 属性不应误判为 protected（真实 DOM 返回 null）', () => {
  // 回归：getAttribute 对缺失属性返回 null。旧代码用 attrValue(...) !== '' 判断，
  // null !== '' 为真，导致所有节点被误判为 protected，stats 全 0。
  const node = textNode('Settings', null);
  assert.equal(node.parentElement.getAttribute('data-agy-zh-skip'), null, 'mock 必须模拟真实 DOM 的 null');
  runRuntime({ 'Settings': '设置' }, node);
  assert.equal(node.nodeValue, '设置');
});

test('代码区内容不受翻译影响', () => {
  const node = textNode('Accept', null, 'monaco-editor');
  runRuntime({ 'Accept': '接受' }, node);
  assert.equal(node.nodeValue, 'Accept');
});

// React 把 "No " + plural + " yet" 渲染成三个文本节点。整句命中后必须清掉兄弟节点，
// 否则会拼出「尚无自动化任务自动化 yet」这种重复文本。
test('多文本节点整句命中后兄弟节点必须被清空', () => {
  const parent = {
    nodeType: 1,
    tagName: 'P',
    className: '',
    attributes: [],
    parentElement: null,
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute: () => {}
  };
  const parts = ['No ', 'automations', ' yet'].map(value => {
    const child = { nodeType: 3, nodeValue: value, parentElement: parent };
    parent.childNodes = parent.childNodes || [];
    parent.childNodes.push(child);
    return child;
  });
  const script = buildInjectionScript({ 'No automations yet': '尚无自动化任务' });
  const sandbox = makeDom([parent, ...parts]);
  sandbox.window.__AGY_ZH_BRIDGE_DICT__ = { 'No automations yet': '尚无自动化任务' };
  vm.runInNewContext(script.slice(script.indexOf('(function ()')), sandbox, { timeout: 5000 });
  const joined = parts.map(p => p.nodeValue).join('');
  assert.equal(joined, '尚无自动化任务', `实际拼出: ${JSON.stringify(joined)}`);
});

test('自动化空状态整句翻译', () => {
  const sentence = "Run a prompt on a schedule, like a morning summary of yesterday's changes. Runs show up here.";
  const node = textNode(sentence, null);
  runRuntime({ [sentence]: '按计划运行提示词，例如每天早上总结昨天的改动。运行记录显示在此处。' }, node);
  assert.equal(node.nodeValue, '按计划运行提示词，例如每天早上总结昨天的改动。运行记录显示在此处。');
});

test('SSH 提示与对话框描述整句翻译', () => {
  const dict = loadDictionary();
  const cases = [
    ['Create a project on a machine you reach over SSH. It opens in that host\'s own window.',
      '在一台通过 SSH 访问的机器上创建项目。它会在该主机自己的窗口中打开。'],
    ['Enter [user@]host[:port], or pick a host from your SSH config. Then create the project in its window.',
      '输入 [user@]host[:port]，或从你的 SSH 配置中选取一个主机。然后在其窗口中创建项目。'],
    ['Enter [user@]host[:port], or pick a host from your SSH config.',
      '输入 [user@]host[:port]，或从你的 SSH 配置中选取一个主机。']
  ];
  for (const [input, expected] of cases) {
    const node = textNode(input, null);
    runRuntime(dict, node);
    assert.equal(node.nodeValue, expected, `${input.slice(0, 40)}... -> 实际 ${JSON.stringify(node.nodeValue)}`);
  }
});

test('插件卡片动作模板（Featured / Install X / Details for X 等）', () => {
  const dict = loadDictionary();
  const cases = [
    ['Featured', '精选'],
    ['Plugins in Featured', '精选中的插件'],
    ['Install Firebase', '安装 Firebase'],
    ['Add Notion', '添加 Notion'],
    ['Details for Firebase', 'Firebase 详情'],
    ['More actions for Firebase', 'Firebase 的更多操作'],
    ['See more in Build with Google', '查看更多：使用 Google 构建'],
    ['See more in Developer Tools', '查看更多：开发者工具'],
    ['See 5 more', '再显示 5 条'],
    ['See 12 more', '再显示 12 条']
  ];
  for (const [input, expected] of cases) {
    const node = textNode(input, null);
    runRuntime(dict, node);
    assert.equal(node.nodeValue, expected, `${input} -> 实际 ${JSON.stringify(node.nodeValue)}`);
  }
});

test('第三方工具免责声明整句（末尾 found here: 链接前）', () => {
  const dict = loadDictionary();
  const key = 'Google does not control the availability or functionality of third party developer tools. Your data from third party developer tools connected to your Antigravity instance may be shared with Google. Google will protect any such data in accordance with the Google Privacy Policy, found here:';
  assert.ok(Object.prototype.hasOwnProperty.call(dict, key), '词典应含免责声明整句');
  const node = textNode(key, null);
  runRuntime(dict, node);
  assert.match(node.nodeValue, /Google 不控制第三方开发者工具/);
  assert.match(node.nodeValue, /隐私政策/);
  assert.doesNotMatch(node.nodeValue, /does not control|Privacy Policy, found here/);
});

// ---- 用户覆盖词条层 ----

function writeTmp(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-zh-test-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

test('覆盖词条：扁平键值合并进基础词典，同键覆盖', () => {
  const base = writeTmp('base.json', JSON.stringify({ 'Settings': '设置', 'Accept': '接受' }));
  const override = writeTmp('user-override.json', JSON.stringify({ 'Settings': '偏好设置', 'New Key': '新词条' }));
  const merged = loadDictionary({ basePath: base, overridePath: override });
  assert.equal(merged['Settings'], '偏好设置');
  assert.equal(merged['Accept'], '接受');
  assert.equal(merged['New Key'], '新词条');
});

test('覆盖词条：支持 exact 包裹写法与 __ 注释键', () => {
  const override = writeTmp('user-override.json', JSON.stringify({
    '__comment': '说明',
    'exact': { 'Open': '打开' }
  }));
  const merged = loadOverride(override);
  assert.deepEqual(merged, { 'Open': '打开' });
});

test('覆盖词条：非法 JSON 与非字符串值必须报错而非静默忽略', () => {
  const bad = writeTmp('user-override.json', '{ not json');
  assert.throws(() => loadOverride(bad), /不是合法 JSON/);
  const badValue = writeTmp('user-override.json', JSON.stringify({ 'Open': 42 }));
  assert.throws(() => loadOverride(badValue), /必须是字符串/);
});

test('覆盖词条：文件不存在时返回 null，词典保持原样', () => {
  const merged = loadDictionary({ overridePath: path.join(os.tmpdir(), 'definitely-missing-override.json') });
  assert.equal(merged['Accept'], '接受');
});

test('词典统计：基础 / 覆盖 / 合并后条数', () => {
  const base = writeTmp('base.json', JSON.stringify({ 'A': '甲', 'B': '乙' }));
  const override = writeTmp('user-override.json', JSON.stringify({ 'B': '丙', 'C': '丁' }));
  const stats = dictionaryStats({ basePath: base, overridePath: override });
  assert.equal(stats.baseEntries, 2);
  assert.equal(stats.overrideEntries, 2);
  assert.equal(stats.totalEntries, 3);
});

// ---- etime 解析（守护接力判龄） ----

test('parseEtime 解析 ps 的 etime 各段格式', () => {
  assert.equal(parseEtime('45'), 45);
  assert.equal(parseEtime('12:34'), 754);
  assert.equal(parseEtime('3:04:05'), 11045);
  assert.equal(parseEtime('2-03:04:05'), 183845);
  assert.equal(parseEtime(''), 0);
  assert.equal(parseEtime('garbage'), 0);
});

