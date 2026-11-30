'use strict';

/**
 * 由 NODE_OPTIONS="--require=<本文件>" 注入 Electron 主进程。
 * 在 app ready 后改写应用菜单 label 并重新 setApplicationMenu，实现原生菜单汉化。
 * 纯运行时注入：不写文件、不改 app.asar、不碰签名；进程退出即恢复英文。
 * 映射表与正则复用 src/menu-patch.js，任何异常都静默吞掉，绝不影响应用启动。
 */
try {
  const path = require('path');
  const { app, Menu } = require('electron');
  const { MENU_MAP, MENU_PATTERNS } = require(path.join(__dirname, 'menu-patch.js'));

  function patchMenuOnce() {
    try {
      const menu = Menu.getApplicationMenu();
      if (!menu) return 0;
      let changed = 0;
      const seen = new Set();
      const translate = (label) => {
        if (Object.prototype.hasOwnProperty.call(MENU_MAP, label)) return MENU_MAP[label];
        for (const p of MENU_PATTERNS) {
          const m = new RegExp(p[0], p[1]).exec(label);
          if (m) return p[2].replace('{0}', m[1]);
        }
        return null;
      };
      const walk = (items) => {
        for (const item of items) {
          if (!item || seen.has(item) || item.type === 'separator') continue;
          seen.add(item);
          if (item.label) {
            const next = translate(item.label);
            if (next && next !== item.label) { item.label = next; changed++; }
          }
          if (item.submenu) walk(item.submenu.items);
        }
      };
      walk(menu.items);
      Menu.setApplicationMenu(menu);
      if (changed > 0) {
        // 状态探测文件（写系统临时目录，非应用目录），供 cli.js status 报告菜单汉化状态。
        try {
          require('fs').writeFileSync('/tmp/antigravity-menu-patch.json', JSON.stringify({ ok: true, changed, at: new Date().toISOString() }));
        } catch {}
      }
      return changed;
    } catch {
      return 0;
    }
  }

  if (app && typeof app.whenReady === 'function') {
    const run = () => { patchMenuOnce(); };
    if (app.isReady()) run();
    else app.whenReady().then(run).catch(() => {});
    // 应用可能在 ready 后自己重建菜单，延迟补一次兜底。
    setTimeout(() => { try { patchMenuOnce(); } catch {} }, 3000).unref?.();
  }
} catch {
  // 注入失败时保持英文菜单即可，不能影响应用本身。
}
