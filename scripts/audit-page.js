#!/usr/bin/env node
'use strict';
// 只读审计：连接已运行的客户端 CDP，抓取真实页面里的英文 UI 文案，
// 与 dict/zh-CN.json 比对，输出未覆盖的词条。不注入、不修改页面。

const PORT = process.argv[2] || '58321';

async function main() {
  const targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const pages = targets.filter(t => t.type === 'page' && (t.url.includes('49834') || t.title === 'Antigravity'));
  if (!pages.length) {
    console.error('[错误] 未找到 Antigravity 主页面');
    process.exit(1);
  }

  for (const target of pages) {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.id && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    };
    const send = (method, params = {}) => new Promise(resolve => {
      const msgId = ++id;
      pending.set(msgId, resolve);
      ws.send(JSON.stringify({ id: msgId, method, params }));
    });
    await new Promise(resolve => ws.onopen = resolve);

    const expr = `(() => {
      const out = new Set();
      const isCode = (el) => {
        let n = el;
        while (n && n.nodeType === 1) {
          const tag = n.tagName && n.tagName.toLowerCase();
          const cls = (typeof n.className === 'string' ? n.className : '') + ' ' + (n.getAttribute && n.getAttribute('class') || '');
          if (/monaco|xterm|code-editor|markdown|cm-editor|highlight|terminal/i.test(tag + ' ' + cls)) return true;
          if (n.getAttribute && n.getAttribute('contenteditable') === 'true') return true;
          n = n.parentElement;
        }
        return false;
      };
      const add = (s) => {
        if (typeof s !== 'string') return;
        const t = s.trim();
        if (!t || t.length < 2 || t.length > 120) return;
        if (!/[A-Za-z]{2}/.test(t)) return;       // 至少两个连续字母
        if (/^[\\s\\d\\W_]+$/.test(t)) return;     // 纯符号数字
        if (/https?:|\\/|[{}<>]=|=>|\\$\\{/.test(t)) return; // URL/代码/占位
        out.add(t);
      };
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const el = node.parentElement;
        if (!el || isCode(el)) continue;
        add(node.nodeValue);
      }
      // 属性
      document.querySelectorAll('[title],[aria-label],[placeholder],[alt]').forEach(el => {
        if (isCode(el)) return;
        for (const a of ['title', 'aria-label', 'placeholder', 'alt']) add(el.getAttribute(a));
      });
      return [...out];
    })()`;

    const res = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    const texts = res.result?.result?.value || [];
    const dict = require('../dict/zh-CN.json');
    const dictKeys = new Set(Object.keys(dict));

    const covered = texts.filter(t => dictKeys.has(t));
    const uncovered = texts.filter(t => !dictKeys.has(t)).sort();

    console.log(`\n=== ${target.title} (${target.url.slice(0, 60)}) ===`);
    console.log(`页面英文文案 ${texts.length} 条，词典命中 ${covered.length}，未覆盖 ${uncovered.length}`);
    uncovered.slice(0, 80).forEach((t, i) => console.log(`  ${i + 1}. ${JSON.stringify(t)}`));
    if (uncovered.length > 80) console.log(`  ... 还有 ${uncovered.length - 80} 条`);

    ws.close();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
