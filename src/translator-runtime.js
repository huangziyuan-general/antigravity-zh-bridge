/* eslint-env browser */
/* 本文件由 src/inject.js 包装后注入渲染进程，不直接 require。 */
(function () {
  'use strict';

  const CONFIG = window.__AGY_ZH_BRIDGE_CONFIG__ || {};

  // 全局状态挂 window：热重注入时新实例仍可还原旧实例翻译过的节点、保留语言状态。
  const LANG_KEY = 'agy-zh-bridge-lang';
  function initialLang() {
    try {
      const v = localStorage.getItem(LANG_KEY);
      return v === 'en' || v === 'zh' ? v : 'zh';
    } catch {
      return 'zh';
    }
  }
  const S = window.__AGY_ZH_BRIDGE_STATE__ || (window.__AGY_ZH_BRIDGE_STATE__ = {
    lang: initialLang(),
    texts: new WeakMap(), // 文本节点 -> 原文
    attrs: new WeakMap(), // 元素 -> Map<属性名, 原始值>
    touchedTexts: new Set(),
    touchedAttrs: new Set()
  });

  // 重注入守卫：词典指纹一致时幂等 refresh；变化时重建实例（语言与原文记录保留在 S）。
  const existing = window.__AGY_ZH_BRIDGE__;
  if (existing && typeof existing.fingerprint === 'string' && typeof CONFIG.fingerprint === 'string') {
    if (existing.fingerprint === CONFIG.fingerprint) {
      if (S.lang === 'zh') existing.refresh();
      return;
    }
    existing.destroy();
    delete window.__AGY_ZH_BRIDGE__;
  }

  const DICT = window.__AGY_ZH_BRIDGE_DICT__ || {};
  const stats = { exact: 0, phrase: 0, rule: 0, attr: 0, nodes: 0 };

  const sortedKeys = Object.keys(DICT).sort((a, b) => b.length - a.length || a.localeCompare(b, 'en'));
  const normalizedMap = new Map();
  const ngramMap = new Map();

  // 声明式用户规则：随 config 注入，命中即整体替换（$1 等捕获组在 target 中引用）。
  const USER_RULES = (Array.isArray(CONFIG.rules) ? CONFIG.rules : []).map(rule => ({
    re: new RegExp(rule.source, rule.flags || ''),
    target: rule.target
  }));

  function normalize(value) {
    return String(value)
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/[…]+$/u, '')
      .replace(/[.!?]+$/u, '')
      .trim();
  }

  for (const key of sortedKeys) {
    const norm = normalize(key);
    if (norm && !normalizedMap.has(norm)) normalizedMap.set(norm, DICT[key]);
    const words = key.split(/\s+/);
    if (words.length >= 2 && words.length <= 10 && key.length <= 140) {
      const ngramKey = key.replace(/\s+/g, ' ').trim();
      if (!ngramMap.has(ngramKey)) ngramMap.set(ngramKey, DICT[key]);
    }
  }

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'MATH', 'CODE', 'PRE', 'KBD', 'SAMP', 'VAR', 'INPUT', 'TEXTAREA', 'SELECT']);
  const CODE_CLASS = /(?:^|[\s_-])(monaco-editor|editor-instance|hljs|shiki|prism|codemirror|line-content|gutter|codeblock|code-block|code-line|view-line|xterm|xterm-rows|xterm-screen|xterm-accessibility)(?:$|[\s_-])/i;
  const PROTECTED_HINT = /(markdown|terminal|console|assistant-message|user-message|thinking|thought|code-block|prompt-input)/i;
  const ATTRS = ['title', 'aria-label', 'placeholder', 'alt', 'data-tooltip'];
  const ourWrites = new WeakSet();
  const skipCache = new WeakMap();
  const observedRoots = new WeakSet();
  const observers = [];

  function attrValue(el, name) {
    return el && el.getAttribute ? el.getAttribute(name) : '';
  }

  function isProtected(el) {
    if (!el || el.nodeType !== 1) return false;
    if (skipCache.has(el)) return skipCache.get(el);
    // 动态编辑态不写缓存，避免节点从只读切到可编辑后被旧结论放行。
    if (el.isContentEditable || attrValue(el, 'contenteditable') === 'true' || attrValue(el, 'contenteditable') === 'plaintext-only') {
      return true;
    }
    let result = false;
    let current = el;
    while (current && current.nodeType === 1) {
      const tag = current.tagName;
      if (SKIP_TAGS.has(tag)) {
        result = true;
        break;
      }
      const cls = current.className && typeof current.className === 'string' ? current.className : '';
      if (CODE_CLASS.test(cls)) {
        result = true;
        break;
      }
      const testid = attrValue(current, 'data-testid');
      if (current.hasAttribute && (current.hasAttribute('data-agy-zh-skip') || current.hasAttribute('data-no-translation'))) {
        result = true;
        break;
      }
      if (PROTECTED_HINT.test(testid) || PROTECTED_HINT.test(cls)) {
        result = true;
        break;
      }
      if (testid && /^(composer|chat-input)/i.test(testid)) {
        result = true;
        break;
      }
      current = current.parentElement;
    }
    // 只有稳定容器才缓存；含编辑态的节点每次重算。
    if (!el.isContentEditable && attrValue(el, 'contenteditable') !== 'true') skipCache.set(el, result);
    return result;
  }

  function setTextNode(node, next) {
    // 允许写入空串：tryCombinedSentence 合并多个文本节点后，必须把兄弟节点清空，
    // 否则 React 渲染的 "No " + plural + " yet" 会拼出重复文本。
    if (next === '' || next == null) {
      if (node.nodeValue === '') return false;
      ourWrites.add(node);
      S.touchedTexts.add(node);
      if (!S.texts.has(node)) S.texts.set(node, node.nodeValue);
      node.nodeValue = '';
      return true;
    }
    if (!next || next === node.nodeValue) return false;
    ourWrites.add(node);
    S.touchedTexts.add(node);
    if (!S.texts.has(node)) S.texts.set(node, node.nodeValue);
    node.nodeValue = next;
    return true;
  }

  function setAttr(el, name, next) {
    if (!next || next === attrValue(el, name)) return false;
    ourWrites.add(el);
    S.touchedAttrs.add(el);
    let byName = S.attrs.get(el);
    if (!byName) {
      byName = new Map();
      S.attrs.set(el, byName);
    }
    if (!byName.has(name)) byName.set(name, attrValue(el, name));
    el.setAttribute(name, next);
    return true;
  }

  // 把已改写的文本与属性还原为原始值；记录保留在 S 上，便于切回中文时重新翻译。
  // 不写 ourWrites：英文模式由 S.lang 门控，还原触发的观察者回调会被跳过；
  // 切回中文后 refresh 全量重扫时这些节点不会被误判为"刚写过"。
  function restoreOriginals() {
    for (const node of S.touchedTexts) {
      const orig = S.texts.get(node);
      if (typeof node.nodeValue === 'string' && orig !== undefined) {
        node.nodeValue = orig;
      }
    }
    for (const el of S.touchedAttrs) {
      const byName = S.attrs.get(el);
      if (!byName) continue;
      for (const [name, value] of byName) {
        if (value === null) el.removeAttribute(name);
        else el.setAttribute(name, value);
      }
    }
  }

  // 整句级动态模板：必须在短语匹配之前处理，否则会被短语先切碎。
  function applySentenceRules(text) {
    // 选择器 aria-label："<标签>, current: <变量值>"
    const sel = /^(.+?),\s*current:\s*(.+)$/i.exec(text);
    if (sel) {
      const map = {
        'select model': '选择模型',
        'select project': '选择项目',
        'where the agent runs': '代理运行位置',
        'agent permissions preset selector': '代理权限预设选择器'
      };
      const label = sel[1].trim();
      const translated = DICT[label] || map[label.toLowerCase()];
      if (translated) {
        stats.rule++;
        return `${translated}，当前：${sel[2]}`;
      }
    }
    // 欢迎语
    const welcome = /^Welcome back,\s*(.+)\.\s*Where should we pick up\?$/i.exec(text);
    if (welcome) {
      stats.rule++;
      return `欢迎回来，${welcome[1]}。${DICT['Where should we pick up?'] || '从哪里继续？'}`;
    }
    // 另一版欢迎语（v2.36 实测）：Good to see you, <name>. What's next?
    const goodToSee = /^Good to see you,?\s*(.+?)\.\s*What's next\?$/i.exec(text);
    if (goodToSee) {
      stats.rule++;
      return `很高兴见到你，${goodToSee[1]}。接下来做什么？`;
    }
    // 插件卡片动作模板：<动词> <插件名>。插件名多为专有名词，保留原文。
    const install = /^Install\s+(.+)$/i.exec(text);
    if (install) {
      stats.rule++;
      return `安装 ${install[1]}`;
    }
    const addAction = /^Add\s+(.+)$/i.exec(text);
    if (addAction) {
      stats.rule++;
      return `添加 ${addAction[1]}`;
    }
    const detailsFor = /^Details for\s+(.+)$/i.exec(text);
    if (detailsFor) {
      stats.rule++;
      return `${detailsFor[1]} 详情`;
    }
    const moreActions = /^More actions for\s+(.+)$/i.exec(text);
    if (moreActions) {
      stats.rule++;
      return `${moreActions[1]} 的更多操作`;
    }
    const seeMore = /^See more in\s+(.+)$/i.exec(text);
    if (seeMore) {
      stats.rule++;
      const name = seeMore[1].trim();
      return `查看更多：${DICT[name] || name}`;
    }
    return text;
  }

  function applyRules(text) {
    let out = text;
    const rules = [
      [/^Worked for (\d+) files?$/i, (m, n) => `已处理 ${n} 个文件`],
      [/^Still thinking,?\s*(\d+)\s*seconds?$/i, (m, n) => `仍在思考，${n} 秒`],
      [/^(\d+)\s+updates?$/i, (m, n) => `${n} 项更新`],
      [/^(\d+)\s+posts?\s+since the view was updated$/i, (m, n) => `自视图更新以来有 ${n} 条新消息`],
      [/^read #(\d+)(?:\s*·\s*updated\s+(.+?)\s+ago)?$/i, (m, n, ago) => `已读至 #${n}${ago ? ' · ' + applyDuration(' ' + ago + ' ago').trim() + '更新' : ''}`],
      [/^(\d+)\/(\d+)\s+steps?$/i, (m, a, b) => `${a}/${b} 个步骤`],
      [/^(Couldn't|Failed to)\s+(archive|unarchive|pin|unpin|delete|rename|open|load|save|create|fork|duplicate|export|share)\s+conversation$/i,
        (m, _lead, verb) => {
          const map = { archive: '归档', unarchive: '取消归档', pin: '置顶', unpin: '取消置顶', delete: '删除', rename: '重命名', open: '打开', load: '加载', save: '保存', create: '创建', fork: '分叉', duplicate: '复制', export: '导出', share: '分享' };
          return `${/^Couldn't$/i.test(m[1]) ? '无法' : ''}${map[verb.toLowerCase()]}会话`;
        }],
      [/^(\d+)\s+conversations? in progress\.$/i, (m, n) => `有 ${n} 个正在进行的会话。`],
      [/^[+±-]?\s*See (\d+) more\s*[+±-]?$/i, (m, n) => `再显示 ${n} 条`],
      [/^[+±-]?\s*See less\s*[+±-]?$/i, () => `查看更少`],
      [/^No plugins found for (.+?)\.?$/i, (m, name) => `未找到插件 ${name}`],
      [/^Search for (.+?) in the Marketplace\.?$/i, (m, name) => `在应用市场中搜索 ${name}`],
      [/^Hey\s+(.+?),\s*what should we build today\?$/i, (m, name) => `你好 ${name}，今天我们该构建什么？`]
    ];
    for (const [re, repl] of rules) {
      if (re.test(out)) {
        out = out.replace(re, repl);
        stats.rule++;
        return out;
      }
    }
    return applyDuration(out);
  }

  function applyDuration(text) {
    return String(text)
      .replace(/\bjust now\b/gi, '刚刚')
      .replace(/\bone minute ago\b/gi, '1 分钟前')
      .replace(/\b(\d+)\s*seconds?\s+ago\b/gi, '$1 秒前')
      .replace(/\b(\d+)\s*minutes?\s+ago\b/gi, '$1 分钟前')
      .replace(/\b(\d+)\s*hours?\s+ago\b/gi, '$1 小时前')
      .replace(/\b(\d+)\s*days?\s+ago\b/gi, '$1 天前')
      .replace(/\bin (\d+)\s*seconds?\b/gi, '$1 秒后')
      .replace(/\bin (\d+)\s*minutes?\b/gi, '$1 分钟后');
  }

  function findPhraseMatches(text) {
    const matches = [];
    const wordRe = /\S+/g;
    let match;
    const words = [];
    while ((match = wordRe.exec(text)) !== null) words.push({ start: match.index, end: match.index + match[0].length });
    for (let i = 0; i < words.length; i++) {
      for (let len = Math.min(10, words.length - i); len >= 2; len--) {
        const start = words[i].start;
        const end = words[i + len - 1].end;
        const snippet = text.slice(start, end);
        const translated = ngramMap.get(snippet);
        if (!translated) continue;
        if (matches.some(m => start < m.end && end > m.start)) continue;
        matches.push({ start, end, translated });
        break;
      }
    }
    return matches;
  }

  function translateString(raw) {
    if (typeof raw !== 'string' || !raw.trim()) return raw;
    const trimmed = raw.trim();
    const leading = raw.slice(0, raw.indexOf(trimmed));
    const trailing = raw.slice(raw.indexOf(trimmed) + trimmed.length);

    if (Object.prototype.hasOwnProperty.call(DICT, trimmed)) {
      stats.exact++;
      return leading + DICT[trimmed] + trailing;
    }
    const norm = normalize(trimmed);
    if (norm && normalizedMap.has(norm)) {
      stats.exact++;
      return leading + normalizedMap.get(norm) + trailing;
    }

    // 整句模板优先于短语匹配
    const sentence = applySentenceRules(trimmed);
    if (sentence !== trimmed) return leading + sentence + trailing;

    // 用户声明式规则：整句命中优先于短语切碎，支持 $1 捕获组（flags 限 i/u/m/s，无状态）。
    for (const { re, target } of USER_RULES) {
      if (re.test(trimmed)) {
        stats.rule++;
        return leading + trimmed.replace(re, target) + trailing;
      }
    }

    const matches = findPhraseMatches(trimmed);
    if (matches.length) {
      stats.phrase++;
      let out = trimmed;
      for (let i = matches.length - 1; i >= 0; i--) {
        const m = matches[i];
        out = out.slice(0, m.start) + m.translated + out.slice(m.end);
      }
      return leading + out + trailing;
    }
    return leading + applyRules(trimmed) + trailing;
  }

  function translateAttributes(el) {
    for (const name of ATTRS) {
      const value = attrValue(el, name);
      if (!value || !/[A-Za-z]{2}/.test(value)) continue;
      const next = translateString(value);
      if (next !== value && setAttr(el, name, next)) stats.attr++;
    }
  }

  function tryCombinedSentence(el) {
    const children = Array.from(el.childNodes);
    if (children.length < 2 || children.length > 16) return false;
    if (children.some(node => node.nodeType === 3 ? false : node.nodeType !== 1 || node.attributes.length)) return false;
    const combined = children.map(node => node.nodeValue || '').join('');
    if (combined.trim().length < 4) return false;
    const translated = translateString(combined);
    if (translated === combined) return false;
    const firstText = children.find(node => node.nodeType === 3);
    if (!firstText) return false;
    setTextNode(firstText, translated);
    for (const node of children) {
      if (node !== firstText && node.nodeType === 3) setTextNode(node, '');
    }
    return true;
  }

  function processTextNode(node) {
    if (ourWrites.has(node)) {
      ourWrites.delete(node);
      return;
    }
    if (!node.nodeValue || !/[A-Za-z]{2}/.test(node.nodeValue)) return;
    const parent = node.parentElement;
    if (!parent || isProtected(parent)) return;
    if (tryCombinedSentence(parent)) return;
    setTextNode(node, translateString(node.nodeValue));
    stats.nodes++;
  }

  function processElement(el) {
    if (ourWrites.has(el)) {
      ourWrites.delete(el);
      return;
    }
    if (isProtected(el)) return;
    translateAttributes(el);
    if (el.shadowRoot) observeRoot(el.shadowRoot);
  }

  function scanRoot(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (node.nodeType === 1) return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    let node;
    const elements = [];
    const texts = [];
    while ((node = walker.nextNode())) {
      if (node.nodeType === 1) elements.push(node);
      else texts.push(node);
    }
    for (const el of elements) processElement(el);
    for (const text of texts) processTextNode(text);
  }

  function observeRoot(root) {
    if (!root || observedRoots.has(root)) return;
    observedRoots.add(root);
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (ourWrites.has(record.target)) continue;
        if (S.lang !== 'zh') continue; // 英文模式下不翻译新节点；切回中文时 refresh 全量重扫。
        if (record.type === 'childList') {
          for (const added of record.addedNodes) {
            if (added.nodeType === 1) {
              processElement(added);
              scanRoot(added);
              if (added.shadowRoot) scanRoot(added.shadowRoot);
            } else if (added.nodeType === 3) {
              processTextNode(added);
            }
          }
        } else if (record.type === 'characterData') {
          processTextNode(record.target);
        } else if (record.type === 'attributes') {
          processElement(record.target);
        }
      }
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ATTRS
    });
    observers.push(observer);
  }

  function refresh() {
    if (S.lang !== 'zh') return;
    scanRoot(document.documentElement || document);
    for (const el of document.querySelectorAll('*')) {
      if (el.shadowRoot) observeRoot(el.shadowRoot);
    }
  }

  // 中英切换：切到英文时还原原文并停止自动翻译；切到中文时清除守卫重新翻译。
  function setLanguage(lang) {
    if (lang !== 'en' && lang !== 'zh') return S.lang;
    S.lang = lang;
    try { localStorage.setItem(LANG_KEY, lang); } catch {}
    if (lang === 'en') {
      restoreOriginals();
      // 清除守卫，避免英文模式下残留标记干扰后续切换。
      for (const node of S.touchedTexts) ourWrites.delete(node);
      for (const el of S.touchedAttrs) ourWrites.delete(el);
    } else {
      // 清除守卫让 refresh 重新翻译之前处理过的节点（否则被跳过）。
      for (const node of S.touchedTexts) ourWrites.delete(node);
      for (const el of S.touchedAttrs) ourWrites.delete(el);
      refresh();
    }
    return S.lang;
  }

  function toggleLanguage() {
    return setLanguage(S.lang === 'en' ? 'zh' : 'en');
  }

  function destroy() {
    for (const observer of observers) observer.disconnect();
    observers.length = 0;
    delete window.__AGY_ZH_BRIDGE__;
  }

  window.__AGY_ZH_BRIDGE__ = {
    stats,
    refresh,
    destroy,
    config: CONFIG,
    fingerprint: CONFIG.fingerprint,
    get lang() { return S.lang; },
    setLanguage,
    toggleLanguage
  };
  observeRoot(document);
  if (S.lang === 'zh') refresh();
})();
