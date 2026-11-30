#!/usr/bin/env node
'use strict';
// 全量词典最终校验：条数、键合法性、第三方来源残留、许可一致性。

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const dict = JSON.parse(fs.readFileSync(path.join(ROOT, 'dict/zh-CN.json'), 'utf8'));

const entries = Object.entries(dict);
const empty = entries.filter(([k, v]) => !k.trim() || !v.trim());
const identical = entries.filter(([k, v]) => k === v);
const cjk = entries.filter(([k, v]) => /[\u4e00-\u9fff]/.test(v));

console.log(`[词典] 总计 ${entries.length} 条`);
console.log(`[词典] 中文译文 ${cjk.length} 条，原样保留(专有名词/缩写) ${identical.length} 条`);
console.log(`[词典] 空键/空值 ${empty.length} 条`);

// 检查第三方来源文件不存在
const credits = path.join(ROOT, 'dict/CREDITS.md');
console.log(`[许可] CREDITS.md ${fs.existsSync(credits) ? '仍存在(异常)' : '已删除'}`);

// 检查源码无第三方引用
const files = [];
function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    if (f === 'node_modules' || f === '.git') continue;
    const p = path.join(dir, f);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p);
    else if (/\.(js|mjs|md)$/.test(f) && !f.startsWith('out-') && !f.startsWith('list-')) files.push(p);
  }
}
walk(ROOT);
const bad = [];
for (const f of files) {
  const txt = fs.readFileSync(f, 'utf8');
  if (/来自.*MIT.*项目合并|三方合并/.test(txt) && !f.includes('inject.test.js') && !f.includes('final-check.js')) {
    bad.push(path.relative(ROOT, f));
  }
}
console.log(`[许可] 第三方合并引用残留 ${bad.length} 处 ${bad.length ? bad.join(', ') : ''}`);

if (empty.length || fs.existsSync(credits) || bad.length) process.exitCode = 1;
