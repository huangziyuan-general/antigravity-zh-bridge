'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const RUNTIME_PATH = path.join(__dirname, 'translator-runtime.js');
const DICT_PATH = path.join(__dirname, '..', 'dict', 'zh-CN.json');
const USER_OVERRIDE_PATH = path.join(__dirname, '..', 'dict', 'user-override.json');
const RULES_PATH = path.join(__dirname, '..', 'dict', 'rules.json');

/**
 * 读取用户覆盖词条。文件不存在返回 null；内容支持两种写法：
 * 扁平键值 { "英文": "中文" }，或包在 { "exact": { ... } } 里。
 * 以 __ 开头的键视为注释跳过，非字符串值直接报错（ fail fast 优于静默忽略）。
 */
function loadOverride(overridePath = USER_OVERRIDE_PATH) {
  let raw;
  try {
    raw = fs.readFileSync(overridePath, 'utf8');
  } catch {
    return null;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`覆盖词典 ${overridePath} 不是合法 JSON：${err.message}`);
  }
  const entries = parsed && typeof parsed === 'object'
    && parsed.exact && typeof parsed.exact === 'object'
    ? parsed.exact
    : parsed;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
    throw new Error(`覆盖词典 ${overridePath} 的顶层必须是对象`);
  }
  const merged = {};
  for (const [key, value] of Object.entries(entries)) {
    if (key.startsWith('__')) continue;
    if (typeof value !== 'string') {
      throw new Error(`覆盖词典 ${overridePath} 中键 "${key}" 的值必须是字符串`);
    }
    merged[key] = value;
  }
  return merged;
}

function loadDictionary({ basePath = DICT_PATH, overridePath = USER_OVERRIDE_PATH } = {}) {
  const base = JSON.parse(fs.readFileSync(basePath, 'utf8'));
  const override = loadOverride(overridePath);
  return override ? { ...base, ...override } : base;
}

/**
 * 读取用户声明式规则。文件不存在返回 []；支持两种写法：
 * 裸数组 [{"source","target","flags?"}]，或包一层 {"rules": [...]}。
 * source/target 必须为字符串且 target 非空；非法条目直接报错（fail fast 优于静默忽略）。
 */
function loadRules(rulesPath = RULES_PATH) {
  let raw;
  try {
    raw = fs.readFileSync(rulesPath, 'utf8');
  } catch {
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`规则文件 ${rulesPath} 不是合法 JSON：${err.message}`);
  }
  const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.rules) ? parsed.rules : null;
  if (!list) throw new Error(`规则文件 ${rulesPath} 的顶层必须是数组或 { "rules": [...] }`);
  for (const [i, rule] of list.entries()) {
    if (!rule || typeof rule !== 'object') throw new Error(`规则文件第 ${i} 条不是对象`);
    if (typeof rule.source !== 'string' || !rule.source) throw new Error(`规则文件第 ${i} 条缺少 source`);
    if (typeof rule.target !== 'string' || !rule.target) throw new Error(`规则文件第 ${i} 条缺少 target`);
    if (rule.flags !== undefined && !['i', 'u', 'm', 's'].includes(rule.flags)) {
      throw new Error(`规则文件第 ${i} 条的 flags 必须是 i/u/m/s 之一：${rule.flags}`);
    }
    try {
      new RegExp(rule.source, rule.flags || '');
    } catch (err) {
      throw new Error(`规则文件第 ${i} 条的 source 不是合法正则：${err.message}`);
    }
  }
  return list;
}
/** 词典构成统计：内置条数、用户覆盖条数、合并后条数。 */
function dictionaryStats({ basePath = DICT_PATH, overridePath = USER_OVERRIDE_PATH } = {}) {
  const base = JSON.parse(fs.readFileSync(basePath, 'utf8'));
  const override = loadOverride(overridePath);
  return {
    baseEntries: Object.keys(base).length,
    overrideEntries: override ? Object.keys(override).length : 0,
    totalEntries: override ? Object.keys({ ...base, ...override }).length : Object.keys(base).length
  };
}

function buildInjectionScript(dict = loadDictionary(), config = {}, { rulesPath = RULES_PATH } = {}) {
  const rules = loadRules(rulesPath);
  const runtime = fs.readFileSync(RUNTIME_PATH, 'utf8');
  // 词典指纹：同一页面重注入时，词典/规则/运行时代码任一未变则幂等 refresh，
  // 变了才全量重建实例。运行时代码必须参与哈希，否则改 translator-runtime.js
  // 后重注入会被旧实例的幂等守卫挡住，新逻辑永远进不了页面。
  const fingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify(Object.keys(dict).sort().map(k => [k, dict[k]])))
    .update(JSON.stringify(rules))
    .update(runtime)
    .digest('hex')
    .slice(0, 16);
  const merged = { ...config, fingerprint, rules };
  const prefix = [
    'window.__AGY_ZH_BRIDGE_DICT__ = ' + JSON.stringify(dict) + ';',
    'window.__AGY_ZH_BRIDGE_CONFIG__ = ' + JSON.stringify(merged) + ';',
    ''
  ].join('\n');
  return prefix + runtime;
}

module.exports = {
  loadDictionary,
  loadOverride,
  loadRules,
  dictionaryStats,
  buildInjectionScript,
  USER_OVERRIDE_PATH,
  RULES_PATH
};
