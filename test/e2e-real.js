#!/usr/bin/env node
'use strict';

/**
 * 真机回归测试：连接真实 Antigravity 的 CDP 端口，在真实渲染进程 + 真实 DOM 上
 * 验证两个已修复的 bug。
 *
 * Bug 1  isProtected() 把 getAttribute() 对缺失属性返回的 null 当成非空值，
 *        导致所有节点被误判为 protected，stats 全 0、整个界面不汉化。
 *        验证点：没有 data-* 属性的 <button>Settings</button> 必须被翻成「设置」。
 *
 * Bug 2  attach 关闭 CDP 后，Target.setAutoAttach 推送的 attachedToTarget 事件
 *        仍在异步 prepareSession，刷出 7 条「CDP 连接已关闭」。
 *        验证点：真实跑一次 cli.js attach，退出码为 0 且输出里没有竞态报错。
 *
 * 附加：欢迎语整句一次翻完、DOM 属性翻译、data-no-translation 保护仍生效。
 *
 * 用法：node test/e2e-real.js [--port 9333]
 * 前提：客户端已在干净终端用 --remote-debugging-port=9333 启动。
 *
 * 探针节点在同一个同步执行块里创建/扫描/读取/移除，不留 DOM 垃圾，也不受
 * MutationObserver 异步时序影响。探针测完会真实跑一次 cli.js attach 覆盖 Bug 2；
 * attach 会重新注入当前代码，因此跑完页面保持汉化。
 */

const path = require('path');
const { spawnSync } = require('child_process');
const { CDPClient, DEFAULT_PORT, getVersion, getTargets } = require('../src/cdp');
const { buildInjectionScript, loadDictionary } = require('../src/inject');

const PROBE_ROOT = '__agy_zh_e2e_probe__';

function parsePort(argv) {
  const i = argv.indexOf('--port');
  if (i === -1) return DEFAULT_PORT;
  const value = Number(argv[i + 1]);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error('--port 必须是 1-65535 的整数');
  }
  return value;
}

async function evaluate(client, sessionId, expression) {
  const response = await client.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    includeCommandLineAPI: false
  }, sessionId);
  if (response.exceptionDetails) {
    const detail = response.exceptionDetails.exception?.description ||
      response.exceptionDetails.text || '未知异常';
    throw new Error(`页面内执行失败: ${detail}`);
  }
  return response.result.value;
}

function check(list, name, ok, detail) {
  list.push({ name, ok: Boolean(ok), detail });
  return ok;
}

async function main() {
  const port = parsePort(process.argv.slice(2));
  const checks = [];
  let client;
  let sessionId;

  const version = await getVersion(port);
  console.log(`[真机] ${version.Browser} | ${version['User-Agent'] || ''}`);

  const targets = await getTargets(port);
  const page = targets.find(t => t.type === 'page' && /127\.0\.0\.1/.test(t.url || '')) ||
    targets.find(t => t.type === 'page');
  if (!page) throw new Error('调试端口上没有可附加的页面目标');
  console.log(`[真机] 目标页面: ${page.url}`);

  if (!version.webSocketDebuggerUrl) throw new Error('调试端点缺少 webSocketDebuggerUrl');

  try {
    client = await CDPClient.connect(version.webSocketDebuggerUrl);
    ({ sessionId } = await client.send('Target.attachToTarget', { targetId: page.id, flatten: true }));
    await client.send('Runtime.enable', {}, sessionId);
    await client.send('Page.enable', {}, sessionId);

    // 强制用当前源码重注入，避免测到上一次 attach 留下的旧实例。
    await evaluate(client, sessionId,
      'window.__AGY_ZH_BRIDGE__ && window.__AGY_ZH_BRIDGE__.destroy(); true');
    await evaluate(client, sessionId, buildInjectionScript());

    const dict = loadDictionary();
    if (!Object.prototype.hasOwnProperty.call(dict, 'Where should we pick up?')) {
      throw new Error('词典缺少 "Where should we pick up?"，欢迎语用例无法成立');
    }

    const result = await evaluate(client, sessionId, `(() => {
      const bridge = window.__AGY_ZH_BRIDGE__;
      if (!bridge) throw new Error('运行时未注入');
      const before = JSON.parse(JSON.stringify(bridge.stats));

      const root = document.createElement('div');
      root.id = '${PROBE_ROOT}';
      root.style.cssText = 'position:absolute;left:-99999px;top:0;width:1px;height:1px;overflow:hidden';

      // Bug 1：真实的 DOM 按钮，没有任何 data-* 属性。
      const attrText = document.createElement('button');
      attrText.id = '${PROBE_ROOT}-attr-text';
      attrText.textContent = 'Settings';
      root.appendChild(attrText);

      // 附加：欢迎语整句，必须走整句规则而不是被短语切碎。
      const welcome = document.createElement('span');
      welcome.id = '${PROBE_ROOT}-welcome';
      welcome.textContent = 'Welcome back, 黄子源. Where should we pick up?';
      root.appendChild(welcome);

      // 附加：DOM 属性翻译与保护属性仍然有效。
      const attrNode = document.createElement('button');
      attrNode.id = '${PROBE_ROOT}-attrs';
      attrNode.setAttribute('aria-label', 'Sidebar');
      attrNode.setAttribute('title', 'Settings');
      root.appendChild(attrNode);

      const protectedNode = document.createElement('span');
      protectedNode.id = '${PROBE_ROOT}-protected';
      protectedNode.setAttribute('data-no-translation', '');
      protectedNode.textContent = 'Accept';
      root.appendChild(protectedNode);

      // React 把 "No " + plural + " yet" 渲染成三个文本节点，合成后必须清掉兄弟节点。
      const multi = document.createElement('p');
      multi.id = '${PROBE_ROOT}-multi';
      multi.appendChild(document.createTextNode('No '));
      multi.appendChild(document.createTextNode('automations'));
      multi.appendChild(document.createTextNode(' yet'));
      root.appendChild(multi);

      // 自动化空状态说明，整句必须一次翻完。
      const sentence = document.createElement('span');
      sentence.id = '${PROBE_ROOT}-sentence';
      sentence.textContent = "Run a prompt on a schedule, like a morning summary of yesterday's changes. Runs show up here.";
      root.appendChild(sentence);

      document.body.appendChild(root);
      bridge.refresh();

      const value = id => document.getElementById(id);
      const out = {
        before,
        after: JSON.parse(JSON.stringify(bridge.stats)),
        attrText: value('${PROBE_ROOT}-attr-text').textContent,
        welcomeText: value('${PROBE_ROOT}-welcome').textContent,
        ariaLabel: value('${PROBE_ROOT}-attrs').getAttribute('aria-label'),
        title: value('${PROBE_ROOT}-attrs').getAttribute('title'),
        protectedText: value('${PROBE_ROOT}-protected').textContent,
        multiText: value('${PROBE_ROOT}-multi').textContent,
        sentenceText: value('${PROBE_ROOT}-sentence').textContent,
        dictHasWelcome: Object.prototype.hasOwnProperty.call(
          window.__AGY_ZH_BRIDGE_DICT__ || {}, 'Where should we pick up?')
      };
      root.remove();
      return out;
    })()`);

    check(checks, '运行时已注入且词典已加载', result.dictHasWelcome,
      result.dictHasWelcome ? 'dict 含欢迎语键' : 'dict 缺失');

    check(checks, 'Bug 1：无属性节点不再被误判 protected',
      result.attrText === '设置',
      `Settings -> ${JSON.stringify(result.attrText)}`);
    check(checks, 'Bug 1：stats 确实发生翻译',
      result.after.exact > result.before.exact || result.after.nodes > result.before.nodes,
      `exact ${result.before.exact}->${result.after.exact}, nodes ${result.before.nodes}->${result.after.nodes}`);
    check(checks, 'Bug 1：DOM 属性仍可翻译',
      result.ariaLabel === '侧栏' && result.title === '设置' && result.after.attr > result.before.attr,
      `aria-label=${JSON.stringify(result.ariaLabel)}, title=${JSON.stringify(result.title)}, attr ${result.before.attr}->${result.after.attr}`);

    const welcomeOk = result.welcomeText === '欢迎回来，黄子源。从哪里继续？' &&
      !/Welcome back|Where should we|pick up/i.test(result.welcomeText);
    check(checks, '附加：欢迎语整句一次翻完，无英文残留', welcomeOk,
      `实际输出 ${JSON.stringify(result.welcomeText)}`);
    check(checks, '附加：多文本节点整句合并后兄弟节点清空',
      result.multiText === '尚无自动化任务',
      `实际拼出 ${JSON.stringify(result.multiText)}`);
    check(checks, '附加：自动化空状态整句一次翻完',
      /运行记录显示在此处/.test(result.sentenceText) && !/Run a prompt|Runs show up/i.test(result.sentenceText),
      `实际输出 ${JSON.stringify(result.sentenceText)}`);
    check(checks, '附加：保护属性仍然生效（未误伤）',
      result.protectedText === 'Accept',
      `data-no-translation 节点 -> ${JSON.stringify(result.protectedText)}`);
  } finally {
    if (client) {
      if (sessionId) await client.send('Target.detachFromTarget', { sessionId }).catch(() => {});
      client.close();
    }
  }

  // Bug 2：真实跑一次 cli.js attach，关闭 CDP 时不得留下异步竞态报错。
  const cliPath = path.join(__dirname, '..', 'cli.js');
  const attach = spawnSync(process.execPath,
    [cliPath, 'attach', '--port', String(port), '--allow-foreign-port'],
    { encoding: 'utf8', timeout: 30000 });
  const noise = [attach.error?.message, attach.stdout, attach.stderr].filter(Boolean).join('\n');
  const attachClean = attach.status === 0 &&
    !/CDP 连接已关闭|\[注入失败\]|\[附加失败\]|\[错误\]/.test(noise) &&
    /已注入/.test(attach.stdout || '');
  check(checks, 'Bug 2：attach 关闭 CDP 无残留竞态报错', attachClean,
    attachClean ? '退出码 0，输出干净' :
      `退出码=${attach.status}，输出=${JSON.stringify(noise.slice(0, 600))}`);

  console.log('\n真机回归结果');
  console.log('─'.repeat(72));
  for (const item of checks) {
    console.log(`${item.ok ? '[PASS]' : '[FAIL]'} ${item.name}\n       ${item.detail}`);
  }
  console.log('─'.repeat(72));

  const failed = checks.filter(item => !item.ok).length;
  console.log(failed ? `失败 ${failed}/${checks.length} 项` : `全部 ${checks.length} 项通过`);
  if (failed) process.exitCode = 1;
}

main().catch(err => {
  console.error('[错误]', err.message);
  process.exitCode = 1;
});
