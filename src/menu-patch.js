'use strict';

/**
 * 主进程菜单汉化。
 *
 * macOS 菜单栏（About/File/Edit/Window 等）是 Electron 主进程用 Menu API 构建的
 * 原生界面，渲染进程 DOM 注入碰不到它。这里通过 --inspect 暴露的 Node 调试端口
 * （同为 CDP 协议）在主进程里 Runtime.evaluate，改写现有 MenuItem 的 label 后
 * 重新 setApplicationMenu。纯运行时注入：不写文件、不改 app.asar、不碰签名，
 * 客户端退出即恢复英文。
 */

const { getVersion, CDPClient } = require('./cdp');

const MENU_INSPECT_PORT = 9229;

const MENU_MAP = {
  'File': '文件',
  'Edit': '编辑',
  'View': '显示',
  'Window': '窗口',
  'Go': '前往',
  'Help': '帮助',
  'About Antigravity': '关于 Antigravity',
  'Check for Updates': '检查更新',
  'Check for Updates…': '检查更新…',
  'Check for Updates...': '检查更新…',
  'Services': '服务',
  'Hide Antigravity': '隐藏 Antigravity',
  'Hide Others': '隐藏其他',
  'Show All': '全部显示',
  'Quit Antigravity': '退出 Antigravity',
  'New Window': '新建窗口',
  'Close Window': '关闭窗口',
  'Undo': '撤销',
  'Redo': '重做',
  'Cut': '剪切',
  'Copy': '拷贝',
  'Paste': '粘贴',
  'Paste and Match Style': '粘贴并匹配样式',
  'Delete': '删除',
  'Select All': '全选',
  'Substitutions': '替换',
  'Speech': '语音',
  'Start Speaking': '开始朗读',
  'Stop Speaking': '停止朗读',
  'Minimize': '最小化',
  'Zoom': '缩放',
  'Bring All to Front': '全部置前',
  'Bring to Front': '置前',
  'Toggle Full Screen': '切换全屏',
  'Enter Full Screen': '进入全屏',
  'Exit Full Screen': '退出全屏',
  'Toggle Developer Tools': '切换开发者工具',
  'Reload': '重新加载',
  'Force Reload': '强制重新加载',
  'Learn More': '了解更多',
  'Smart Copy/Paste': '智能拷贝/粘贴',
  'Smart Quotes': '智能引号',
  'Smart Dashes': '智能破折号',
  'Smart Links': '智能链接',
  'Text Replacement': '文本替换',
  'Data Detectors': '数据检测'
};

// [正则源, flags, 模板]。{0} 为第一个捕获组。
const MENU_PATTERNS = [
  ['^Hide (.+)$', 'i', '隐藏 {0}'],
  ['^Quit (.+)$', 'i', '退出 {0}'],
  ['^About (.+)$', 'i', '关于 {0}'],
  ['^Close (.+)$', 'i', '关闭 {0}'],
  ['^Move to (.+)$', 'i', '移到 {0}']
];

function buildMenuPatchExpression() {
  return `(function () {
  try {
    const Menu = require('electron').Menu;
    const menu = Menu.getApplicationMenu();
    if (!menu) return JSON.stringify({ ok: false, error: 'NO_MENU' });
    const MAP = ${JSON.stringify(MENU_MAP)};
    const PATTERNS = ${JSON.stringify(MENU_PATTERNS)};
    let changed = 0;
    const seen = new Set();
    function translate(label) {
      if (Object.prototype.hasOwnProperty.call(MAP, label)) return MAP[label];
      for (const p of PATTERNS) {
        const m = new RegExp(p[0], p[1]).exec(label);
        if (m) return p[2].replace('{0}', m[1]);
      }
      return null;
    }
    function walk(items) {
      for (const item of items) {
        if (!item || seen.has(item) || item.type === 'separator') continue;
        seen.add(item);
        if (item.label) {
          const next = translate(item.label);
          if (next && next !== item.label) { item.label = next; changed++; }
        }
        if (item.submenu) walk(item.submenu.items);
      }
    }
    walk(menu.items);
    Menu.setApplicationMenu(menu);
    return JSON.stringify({ ok: true, changed: changed });
  } catch (e) {
    return JSON.stringify({ ok: false, error: String((e && e.message) || e) });
  }
})()`;
}

/**
 * 连接主进程 inspect 端口执行菜单汉化。
 * inspect 未开（INSPECT_OFF）时返回失败对象，不抛错，方便调用方静默降级。
 */
async function patchMenu(inspectPort = MENU_INSPECT_PORT) {
  let version;
  try {
    version = await getVersion(inspectPort);
  } catch {
    return { ok: false, error: 'INSPECT_OFF' };
  }
  if (!version || !version.webSocketDebuggerUrl) {
    return { ok: false, error: 'INSPECT_NO_WS' };
  }
  const client = await CDPClient.connect(version.webSocketDebuggerUrl);
  try {
    const reply = await client.send('Runtime.evaluate', {
      expression: buildMenuPatchExpression(),
      returnByValue: true
    });
    const value = reply && reply.result && reply.result.value;
    if (typeof value !== 'string') return { ok: false, error: 'BAD_RETURN' };
    return JSON.parse(value);
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    client.close();
  }
}

module.exports = { patchMenu, buildMenuPatchExpression, MENU_INSPECT_PORT, MENU_MAP, MENU_PATTERNS };
