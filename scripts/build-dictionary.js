#!/usr/bin/env node
'use strict';

// 本插件的词典为项目所有者独立翻译的 UI 文案，不复制任何第三方译文。
// 本脚本只做格式校验与统计，不再从外部仓库合并词条。

const fs = require('fs');
const path = require('path');

const dictPath = path.join(__dirname, '..', 'dict', 'zh-CN.json');

function validate(dict) {
  const errors = [];
  let count = 0;
  for (const [key, value] of Object.entries(dict)) {
    count++;
    if (typeof key !== 'string' || !key.trim()) errors.push(`空键: ${JSON.stringify(key)}`);
    if (typeof value !== 'string' || !value.trim()) errors.push(`空值: ${JSON.stringify(key)}`);
  }
  return { count, errors };
}

function main() {
  let raw;
  try {
    raw = fs.readFileSync(dictPath, 'utf8');
  } catch (err) {
    console.error(`[错误] 读取词典失败: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  let dict;
  try {
    dict = JSON.parse(raw);
  } catch (err) {
    console.error(`[错误] 词典不是合法 JSON: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  const { count, errors } = validate(dict);
  if (errors.length) {
    for (const e of errors.slice(0, 20)) console.error(`[校验] ${e}`);
    console.error(`[校验] 共 ${errors.length} 处问题`);
    process.exitCode = 1;
    return;
  }
  console.log(`[完成] 独立翻译词典 ${count} 条，校验通过`);
}

main();
