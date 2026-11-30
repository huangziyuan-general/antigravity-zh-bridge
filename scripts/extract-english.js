#!/usr/bin/env node
'use strict';
// 只提取英文键（UI 原文），不读取任何第三方译文值。
// 用途：为独立重译提供待翻译清单；生成的译文由项目所有者自行维护。

const fs = require('fs');
const path = require('path');

// 待扫描的兄弟仓库根目录：默认取本仓库的上一级，可用环境变量 AGY_SIBLING_BASE 覆盖。
const BASE = process.env.AGY_SIBLING_BASE || path.resolve(__dirname, '..', '..');
const loadJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const sources = [];

// 1) context-viewer: i18n/zh-CN.json -> .exact
{
  const p = path.join(BASE, 'antigravity-context-viewer/i18n/zh-CN.json');
  if (fs.existsSync(p)) sources.push({ name: 'context-viewer', keys: Object.keys(loadJson(p).exact || {}) });
}

// 2) community: src/dictionary.js -> .dictionary
{
  const p = path.join(BASE, 'Antigravity-Chinese-Localization/src/dictionary.js');
  if (fs.existsSync(p)) {
    const d = require(p);
    sources.push({ name: 'community', keys: Object.keys(d.dictionary || {}) });
  }
}

// 3) antigravity2-cn: dicts/*.json
{
  const dir = path.join(BASE, 'antigravity2-cn/dicts');
  if (fs.existsSync(dir)) {
    const keys = new Set();
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      for (const k of Object.keys(loadJson(path.join(dir, f)))) keys.add(k);
    }
    sources.push({ name: 'antigravity2-cn', keys: [...keys] });
  }
}

// 4) langpack: dict/base.zh-CN.json（仅取键）
{
  const p = path.join(BASE, 'antigravity-langpack/dict/base.zh-CN.json');
  if (fs.existsSync(p)) sources.push({ name: 'langpack', keys: Object.keys(loadJson(p)) });
}

const counts = new Map();
for (const src of sources) {
  for (const k of src.keys) counts.set(k, (counts.get(k) || 0) + 1);
  console.error(`[extract] ${src.name}: ${src.keys.length} keys`);
}

const useful = (k) =>
  k.length >= 3 &&
  k.length <= 160 &&
  /[A-Za-z]/.test(k) &&
  !/^[\s\S]*\{\{[\s\S]*$/.test(k) && // 排除纯模板残留
  !/^(https?:|\/|[A-Za-z]:\\|data:)/i.test(k);

const rows = [...counts.entries()]
  .filter(([k, c]) => c >= 2 && useful(k))
  .sort((a, b) => a[0].length - b[0].length || a[0].localeCompare(b[0]));

const keys = rows.map(([k]) => k);
const out = path.join(__dirname, 'english-keys.json');
fs.writeFileSync(out, JSON.stringify(keys, null, 0), 'utf8');

console.error(`[extract] unique=${counts.size} selected(>=2 sources)=${keys.length}`);
console.error(`[extract] written: ${out}`);
