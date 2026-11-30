#!/usr/bin/env node
'use strict';
// 采集当前所有页面中未被词典覆盖的疑似英文文本节点，输出到 scripts/untranslated-snapshot.json。
// 用途：为词典增补提供精确原文（不受 CSS 截断影响）。只读，不修改页面。

const fs = require('fs');
const path = require('path');
const { CDPClient, DEFAULT_PORT, getVersion, getTargets, isScriptableTarget } = require('../src/cdp');

const COLLECTOR = `(() => {
  const dict = window.__AGY_ZH_BRIDGE_DICT__ || {};
  const out = new Map();
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const v = (n.nodeValue || '').trim();
    if (v.length < 10 || v.length > 500) continue;
    const asciiWords = (v.match(/[A-Za-z]{2,}/g) || []).length;
    if (asciiWords < 2) continue;
    if (Object.prototype.hasOwnProperty.call(dict, v)) continue;
    out.set(v, (out.get(v) || 0) + 1);
  }
  return [...out.entries()].map(([text, count]) => ({ text, count }));
})()`;

async function main() {
  const port = Number(process.argv[2] || DEFAULT_PORT);
  const targets = (await getTargets(port)).filter(isScriptableTarget);
  const results = [];
  for (const target of targets) {
    if (!target.webSocketDebuggerUrl) continue;
    let client;
    try {
      client = await CDPClient.connect(target.webSocketDebuggerUrl);
      const { result } = await client.send('Runtime.evaluate', {
        expression: COLLECTOR,
        returnByValue: true
      });
      if (result && Array.isArray(result.value) && result.value.length) {
        results.push({ url: (target.url || '').slice(0, 120), items: result.value });
      }
    } catch (err) {
      console.error(`[跳过] ${(target.url || target.targetId).slice(0, 80)}: ${err.message}`);
    } finally {
      if (client) client.close();
    }
  }
  const outPath = path.join(__dirname, 'untranslated-snapshot.json');
  fs.writeFileSync(outPath, JSON.stringify(results, null, 2), 'utf8');
  const total = results.reduce((s, r) => s + r.items.length, 0);
  console.log(`[done] ${total} 条未翻译文本，写入 ${outPath}`);
}

main().catch(err => {
  console.error('[错误]', err.message);
  process.exitCode = 1;
});
