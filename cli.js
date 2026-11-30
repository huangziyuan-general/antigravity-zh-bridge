#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');
const { CDPClient, DEFAULT_PORT, getVersion, getTargets, injectAll, isScriptableTarget } = require('./src/cdp');
const { loadDictionary, dictionaryStats, buildInjectionScript } = require('./src/inject');
const { listAntigravityProcesses } = require('./src/proc');
const { patchMenu, MENU_INSPECT_PORT } = require('./src/menu-patch');

/** Windows 安装位置未知，按常见安装路径探测（自定义安装的用户可自行放一份到探测路径之一）。 */
function resolveWindowsAppPath() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Antigravity', 'Antigravity.exe'),
    path.join(process.env.ProgramFiles || '', 'Antigravity', 'Antigravity.exe'),
    path.join(process.env['ProgramFiles(x86)'] || '', 'Antigravity', 'Antigravity.exe')
  ].filter(Boolean);
  return candidates.find(p => fs.existsSync(p)) || candidates[0];
}

const APP_PATH = process.platform === 'darwin'
  ? '/Applications/Antigravity.app/Contents/MacOS/Antigravity'
  : process.platform === 'win32'
    ? resolveWindowsAppPath()
    : path.join(os.homedir(), '.local', 'bin', 'antigravity');

// 守护接力参数：客户端冷启动时间窗内才允许补参重启，超过时间窗的存量会话一律豁免。
const RELAY_WINDOW_SEC = 12;
const RELAY_COOLDOWN_MS = 30000;

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function parsePort(argv) {
  const i = argv.indexOf('--port');
  if (i === -1) return DEFAULT_PORT;
  const value = Number(argv[i + 1]);
  if (!Number.isInteger(value) || value <= 0 || value > 65535) throw new Error('--port 必须是 1-65535 的整数');
  return value;
}

function hasFlag(argv, flag) {
  return argv.includes(flag);
}

async function debugPortAlive(port) {
  try {
    await getVersion(port);
    return true;
  } catch {
    return false;
  }
}

/**
 * 通过进程命令行判断 Antigravity 是否带指定调试端口。
 * 进程列表不可用时返回 true（放行，避免环境限制导致无法使用）。
 */
function isAntigravityOnPort(port) {
  const procs = listAntigravityProcesses();
  if (procs === null) return true;
  return procs.some(p => p.commandLine.includes(`--remote-debugging-port=${port}`));
}

async function waitForPort(port, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await debugPortAlive(port)) return;
    await delay(300);
  }
  throw new Error(`等待调试端口 ${port} 超时`);
}

/**
 * 调试端口先于 Web 主页面就绪。注入必须等业务主页面出现，否则只会注到启动页。
 * 超时降级：主页面 target 已存在但渲染未完成时放行（injectAndVerify 自带多轮重试），
 * 完全没有主页面 target 才视为失败。
 */
async function waitForAppPage(port, timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const targets = await getTargets(port);
      const appPage = targets.find(t =>
        t.type === 'page' && /^https?:\/\/127\.0\.0\.1:\d+/.test(t.url || ''));
      if (appPage && (await appPageRendered(appPage, 500))) return appPage;
    } catch {
      // 端口刚起来时 /json/list 可能短暂不可用，继续轮询。
    }
    await delay(300);
  }
  // 超时后短暂再试几次：区分「页面已存在只是渲染慢」与「完全没有主页面」。
  // 只试一次会在 getTargets 偶发失败时误判为失败，故短轮询。
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      const targets = await getTargets(port);
      const appPage = targets.find(t =>
        t.type === 'page' && /^https?:\/\/127\.0\.0\.1:\d+/.test(t.url || ''));
      if (appPage) {
        console.log(`[提示] 等待主页面渲染完成超时（${timeoutMs}ms），页面已存在，继续注入...`);
        return appPage;
      }
    } catch {
      // 偶发失败继续重试，直到放弃窗口结束。
    }
    if (Date.now() >= deadline) break;
    await delay(500);
  }
  throw new Error(`等待 Antigravity 主页面超时（${timeoutMs}ms）；可改用 node cli.js attach 手动注入`);
}

/**
 * 等待页面 target 真正渲染完成：文档脱离 loading 且 body 有内容。
 * 不能用字符数阈值判断：欢迎页只有约 100 字符，阈值过高会让每次 launch
 * 白白耗满超时窗口。注入本身幂等（词典指纹守卫），注入略早无害——
 * addScriptToEvaluateOnNewDocument 保证后续整页加载自动重放。
 */
async function appPageRendered(target, timeoutMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    let client;
    try {
      client = await CDPClient.connect(target.webSocketDebuggerUrl);
      const { result } = await client.send('Runtime.evaluate', {
        expression: `JSON.stringify({ready: document.readyState, len: (document.body && document.body.innerText || '').length})`,
        returnByValue: true
      });
      const state = JSON.parse(result.value);
      if (state.ready !== 'loading' && state.len >= 20) return true;
    } catch {
      // target 可能在导航中，连接失败继续等。
    } finally {
      if (client) client.close();
    }
    await delay(200);
  }
  return false;
}

/** 直连某个 target 执行表达式，返回解析后的 JSON 值；失败返回 null。 */
async function evalOnTarget(target, expression) {
  let client;
  try {
    client = await CDPClient.connect(target.webSocketDebuggerUrl);
    const { result } = await client.send('Runtime.evaluate', { expression, returnByValue: true });
    return result.value === undefined ? null : JSON.parse(result.value);
  } catch {
    return null;
  } finally {
    if (client) client.close();
  }
}

/**
 * 注入并确认运行时真的存活。应用冷启动可能自做整页加载把注入冲掉，
 * 因此注入后持续校验主页面 hasRuntime，被冲掉就重注（最多 attempts 次）。
 */
async function injectAndVerify(port, script, { attempts = 3, settleMs = 4000 } = {}) {
  for (let i = 1; i <= attempts; i++) {
    const { client, handle } = await attachOnce(port, script, { trustProcess: true });
    closeInjection(client, handle);
    // 注入是同步 evaluate，runtime 在返回时就已存在：先立即校验，通过即走，
    // 不必先睡一拍。之后的轮询也用短间隔，缩短 launch 尾部等待。
    const started = Date.now();
    let confirmed = false;
    for (;;) {
      const targets = await getTargets(port);
      const appPages = targets.filter(t => t.type === 'page' && /^https?:\/\/127\.0\.0\.1:\d+/.test(t.url || ''));
      if (appPages.length > 0) {
        const states = [];
        for (const p of appPages) {
          states.push(await evalOnTarget(p, 'JSON.stringify({rt: !!window.__AGY_ZH_BRIDGE__})'));
        }
        // 所有业务页面都有运行时才算稳；target 正在导航时 evalOnTarget 返回 null，视为未稳继续等。
        if (states.length > 0 && states.every(s => s && s.rt)) {
          confirmed = true;
          break;
        }
      }
      if (Date.now() - started >= settleMs) break;
      await delay(400);
    }
    if (confirmed) return true;
    console.log(`[提示] 注入后运行时被应用自身加载冲掉（第 ${i}/${attempts} 次），自动重注...`);
  }
  throw new Error('注入反复被冲掉；请改用 node cli.js watch 常驻守护注入');
}

function quitAntigravity() {
  if (process.platform === 'darwin') {
    try {
      execFileSync('/usr/bin/osascript', ['-e', 'quit app "Antigravity"'], { stdio: 'ignore' });
    } catch {
      // Apple Events 权限缺失（-10004）等场景：降级为 SIGTERM 优雅终止，
      // Electron 会走正常关闭流程，与点关闭按钮等价，非强杀。
      try {
        execFileSync('/usr/bin/pkill', ['-TERM', '-x', 'Antigravity'], { stdio: 'ignore' });
      } catch {
        // 进程不存在时忽略。
      }
    }
  } else if (process.platform === 'win32') {
    // 只发优雅关闭（等价于点窗口关闭按钮），不用 /F 强杀，避免丢未保存内容。
    try {
      execFileSync('taskkill', ['/IM', 'Antigravity.exe'], { stdio: 'ignore' });
    } catch {
      // 进程不存在时忽略。
    }
  }
}

async function quitAndWait() {
  quitAntigravity();
  for (let i = 0; i < 30 && processRunning(); i++) await delay(200);
  if (processRunning()) {
    throw new Error('Antigravity 未能退出（可能有未保存内容弹窗）；请手动关闭后重试');
  }
}

function processRunning() {
  const procs = listAntigravityProcesses();
  if (procs === null) {
    if (process.platform !== 'darwin') return false;
    try {
      const out = execFileSync('/usr/bin/pgrep', ['-x', 'Antigravity'], { encoding: 'utf8' });
      return out.trim().length > 0;
    } catch {
      return false;
    }
  }
  return procs.length > 0;
}

async function attachOnce(port, script, { trustProcess = false } = {}) {
  if (!(await debugPortAlive(port))) {
    throw new Error(`端口 ${port} 未开启；先运行 node cli.js launch 或以 --remote-debugging-port=${port} 启动客户端`);
  }
  if (!trustProcess && !isAntigravityOnPort(port) && !hasFlag(process.argv, '--allow-foreign-port')) {
    throw new Error(`端口 ${port} 未检测到 Antigravity 进程；如确认无误可加 --allow-foreign-port`);
  }
  const version = await getVersion(port);
  const wsUrl = version.webSocketDebuggerUrl;
  if (!wsUrl) throw new Error('调试端点没有 webSocketDebuggerUrl');
  const client = await CDPClient.connect(wsUrl);
  const handle = await injectAll(client, script);
  return { client, handle };
}

function closeInjection(client, handle) {
  if (handle && typeof handle.close === 'function') handle.close();
  client.close();
}

async function cmdStatus(port) {
  const stats = dictionaryStats();
  const alive = await debugPortAlive(port);
  let targets = [];
  if (alive) {
    try {
      targets = (await getTargets(port)).filter(t => ['page', 'iframe', 'webview'].includes(t.type));
    } catch {}
  }
  console.log(JSON.stringify({
    app: APP_PATH,
    appExists: fs.existsSync(APP_PATH),
    debugPort: port,
    debugPortAlive: alive,
    antigravityOnPort: alive ? isAntigravityOnPort(port) : false,
    targets: targets.map(t => ({ type: t.type, title: t.title, url: t.url })),
    baseEntries: stats.baseEntries,
    overrideEntries: stats.overrideEntries,
    dictionaryEntries: stats.totalEntries,
    touchesAppBundle: false,
    touchesCodeSignature: false
  }, null, 2));
}

async function cmdAttach(port) {
  const script = buildInjectionScript();
  await injectAndVerify(port, script, { attempts: 2, settleMs: 4000 });
  console.log(`[√] 已注入 ${dictionaryStats().totalEntries} 条词条到 ${port} 端口的 Antigravity 页面。`);
  await tryPatchMenu();
}

/** 菜单汉化依赖主进程 hook；当前 Electron 主进程忽略 NODE_OPTIONS，这里仅作状态探测。 */
async function tryPatchMenu() {
  const result = await patchMenu();
  if (result.ok) {
    console.log(`[√] 已汉化主进程菜单（${result.changed} 项）。`);
  } else {
    console.log(`[提示] 原生菜单（About/File/Edit/Window）暂无法汉化：主进程运行时注入通道均被关闭，见 README「已知边界」。`);
  }
}

/** 以调试端口启动 Antigravity（含引擎级 zh-CN locale），并注入汉化运行时。 */
function spawnAntigravity(port) {
  const childEnv = { ...process.env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  childEnv.NODE_OPTIONS = `--require=${path.join(__dirname, 'src', 'menu-hook.cjs')}`;
  const child = spawn(APP_PATH, [
    `--remote-debugging-port=${port}`,
    // Chromium 引擎级 locale：让默认编辑右键菜单（剪切/拷贝/粘贴/全选）等
    // 引擎内建字符串走中文。与主进程菜单无关。
    '--lang=zh-CN'
  ], {
    detached: true,
    stdio: 'ignore',
    env: childEnv
  });
  child.unref();
}

async function cmdLaunch(port) {
  if (!fs.existsSync(APP_PATH)) throw new Error(`找不到 Antigravity: ${APP_PATH}`);
  if (processRunning()) {
    console.log('[提示] 正在退出当前 Antigravity...');
    await quitAndWait();
  }
  spawnAntigravity(port);
  await waitForPort(port);
  await waitForAppPage(port);
  const script = buildInjectionScript();
  await injectAndVerify(port, script);
  console.log(`[√] 已以调试端口 ${port} 启动并注入汉化。未修改 app.asar，未触碰签名。`);
}

async function cmdDetach(port) {
  const version = await getVersion(port);
  const client = await CDPClient.connect(version.webSocketDebuggerUrl);
  const handle = await injectAll(client, '/* noop */');
  await handle.remove();
  client.close();
  console.log('[√] 已请求页面卸载运行时汉化。重新打开页面即可完全恢复英文。');
}

/**
 * 中英切换：连上调试端口，在每个页面执行运行时暴露的 setLanguage，
 * 原地还原/重翻而不重载页面。target 为 'en' | 'zh' | 'toggle'。
 */
async function cmdToggle(port, target) {
  if (target !== 'en' && target !== 'zh' && target !== 'toggle') {
    throw new Error(`切换目标必须为 en / zh / toggle：${target}`);
  }
  const expr = target === 'toggle'
    ? 'window.__AGY_ZH_BRIDGE__ && window.__AGY_ZH_BRIDGE__.toggleLanguage()'
    : `window.__AGY_ZH_BRIDGE__ && window.__AGY_ZH_BRIDGE__.setLanguage(${JSON.stringify(target)})`;
  const version = await getVersion(port);
  const client = await CDPClient.connect(version.webSocketDebuggerUrl);
  await client.send('Target.setDiscoverTargets', { discover: true });
  await client.send('Target.setAutoAttach', { autoAttach: true, flatten: true, waitForDebuggerOnStart: false });
  const { targetInfos } = await client.send('Target.getTargets');
  let pages = 0;
  for (const t of targetInfos) {
    if (!isScriptableTarget(t)) continue;
    try {
      const { sessionId } = await client.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      await client.send('Runtime.evaluate', { expression: expr, returnByValue: true }, sessionId);
      pages++;
    } catch (err) {
      console.error(`[切换失败] ${t.url || t.targetId}: ${err.message}`);
    }
  }
  client.close();
  if (pages === 0) throw new Error('未找到已注入的页面；请先运行 node cli.js attach 或 launch');
  const label = target === 'toggle' ? '中/英' : target;
  console.log(`[√] 已请求 ${pages} 个页面切换到 ${label}。`);
}

/**
 * 启动接力：客户端不带调试端口冷启动时，若处于刚启动的时间窗内，
 * 优雅退出后补参重启；超过时间窗的存量会话一律豁免，绝不干扰。
 */
async function tryRelay(port, state) {
  const procs = listAntigravityProcesses();
  if (procs === null || procs.length === 0) return 'idle';
  if (procs.some(p => /--remote-debugging-port=\d+/.test(p.commandLine))) return 'has-port';
  const youngest = Math.min(...procs.map(p => p.uptimeSec));
  if (youngest >= RELAY_WINDOW_SEC) {
    if (state.lastExemptNotice === undefined || Date.now() - state.lastExemptNotice > 600000) {
      state.lastExemptNotice = Date.now();
      console.log(`[relay] 检测到不带调试端口的 Antigravity（已运行 ${youngest}s），超过 ${RELAY_WINDOW_SEC}s 窗口，不接管；需要汉化请运行 node cli.js launch`);
    }
    return 'exempt';
  }
  if (Date.now() - (state.lastRelayAt || 0) < RELAY_COOLDOWN_MS) return 'cooldown';
  state.lastRelayAt = Date.now();
  console.log(`[relay] 检测到刚启动（${youngest}s）且无调试端口的 Antigravity，自动补参重启（端口 ${port}）...`);
  await quitAndWait();
  spawnAntigravity(port);
  await waitForPort(port);
  await waitForAppPage(port);
  const script = buildInjectionScript();
  await injectAndVerify(port, script, { attempts: 2, settleMs: 4000 });
  console.log('[relay] 接力完成，已注入汉化。');
  return 'relayed';
}

async function cmdWatch(port, { relay = true } = {}) {
  let stopping = false;
  process.on('SIGINT', () => {
    stopping = true;
    console.log('\n[提示] 正在退出 watch...');
  });
  const state = {};
  while (!stopping) {
    let client;
    let handle;
    try {
      if (!(await debugPortAlive(port)) && relay) {
        await tryRelay(port, state);
        if (!stopping) await delay(2500);
        continue;
      }
      // 词典/覆盖词条可能被用户改过，每轮重建注入脚本让改动在下次注入生效。
      const script = buildInjectionScript();
      const attached = await attachOnce(port, script);
      client = attached.client;
      handle = attached.handle;
      console.log(`[watch] 已连接调试端口 ${port}，按 Ctrl+C 退出。`);
      await patchMenu();
      await new Promise(resolve => {
        client.ws.addEventListener('close', resolve, { once: true });
      });
    } catch (err) {
      console.error(`[watch] ${err.message}`);
    } finally {
      if (client) {
        if (handle && typeof handle.close === 'function') handle.close();
        client.close();
      }
    }
    if (!stopping) await delay(2500);
  }
}

/* ---------------- 启动入口补参（快捷方式/桌面文件） ---------------- */

const DEBUG_ARGS = `--remote-debugging-port=${DEFAULT_PORT}`;

/** Windows：通过 COM 幂等地给常见位置的 Antigravity 快捷方式追加调试参数。 */
function patchWindowsShortcuts(remove) {
  const op = remove ? 'strip' : 'append';
  const script = [
    '$sh = New-Object -ComObject WScript.Shell',
    `$dirs = @("$env:USERPROFILE\\Desktop", "$env:PUBLIC\\Desktop", "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs", "$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs", "$env:APPDATA\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar")`,
    '$flag = \'--remote-debugging-port=\'',
    'foreach ($d in $dirs) {',
    '  if (-not (Test-Path $d)) { continue }',
    '  Get-ChildItem -Path $d -Filter *.lnk -ErrorAction SilentlyContinue | Where-Object { $_.Name -like \'Antigravity*.lnk\' } | ForEach-Object {',
    '    $l = $sh.CreateShortcut($_.FullName)',
    `    if ('${remove}' -eq 'True') {`,
    '      if ($l.Arguments -match \'--remote-debugging-port=\\d+\') {',
    '        $l.Arguments = ([regex]::Replace($l.Arguments, \'\\s*--remote-debugging-port=\\d+\', \'\')).Trim()',
    '        $l.Save(); Write-Output ("removed`t" + $_.FullName)',
    '      }',
    '    } else {',
    '      if ($l.Arguments -notmatch [regex]::Escape($flag)) {',
    '        $l.Arguments = ($l.Arguments + " " + $flag + ${PORT}).Trim()',
    '        $l.Save(); Write-Output ("patched`t" + $_.FullName)',
    '      }',
    '    }',
    '  }',
    '}'
  ].join('\n').replace('${PORT}', String(DEFAULT_PORT));
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
  return output.split(/\r?\n/).filter(l => l.startsWith('patched') || l.startsWith('removed')).map(l => l.split('\t')[1]);
}

/** Linux：写用户级 .desktop 覆盖系统入口，让应用菜单里的 Antigravity 自带调试参数。 */
function patchLinuxDesktop(remove) {
  const appsDir = path.join(os.homedir(), '.local', 'share', 'applications');
  const target = path.join(appsDir, 'antigravity.desktop');
  const systemSource = '/usr/share/applications/antigravity.desktop';
  if (remove) {
    if (fs.existsSync(target)) {
      const content = fs.readFileSync(target, 'utf8');
      if (content.includes('managed-by=antigravity-zh-bridge')) {
        fs.unlinkSync(target);
        return [target];
      }
      // 用户自己维护的 desktop 文件不删，只去掉我们的参数。
      if (content.includes(DEBUG_ARGS)) {
        fs.writeFileSync(target, content.replace(/\s*--remote-debugging-port=\d+/g, ''));
        return [target];
      }
    }
    return [];
  }
  let content;
  if (fs.existsSync(target)) {
    content = fs.readFileSync(target, 'utf8');
    if (content.includes(DEBUG_ARGS)) return []; // 幂等：已带参数
  } else {
    if (!fs.existsSync(systemSource)) throw new Error('未找到 antigravity.desktop；请确认已安装 Antigravity，或手动把 --remote-debugging-port=9333 加入你的启动入口');
    content = fs.readFileSync(systemSource, 'utf8');
  }
  const execMatch = content.match(/^Exec=(.*)$/m);
  if (!execMatch) throw new Error('desktop 文件缺少 Exec 行');
  content = content.replace(/^Exec=.*$/m, `Exec=${execMatch[1].trim()} ${DEBUG_ARGS} --lang=zh-CN`)
    + '\n# managed-by=antigravity-zh-bridge\n';
  fs.mkdirSync(appsDir, { recursive: true });
  fs.writeFileSync(target, content);
  return [target];
}

async function cmdShortcut({ remove = false } = {}) {
  let patched;
  if (process.platform === 'win32') {
    patched = patchWindowsShortcuts(remove);
  } else if (process.platform === 'linux') {
    patched = patchLinuxDesktop(remove);
  } else {
    console.log('[提示] macOS 的应用图标不支持携带启动参数；请用 node cli.js watch 常驻，其启动接力会在客户端冷启动时自动补参。');
    return;
  }
  if (patched.length === 0) {
    console.log(remove ? '[√] 没有需要移除的启动入口参数。' : '[√] 所有启动入口均已带调试参数，无需修改。');
    return;
  }
  console.log(`[√] 已${remove ? '移除' : '写入'}调试参数（--remote-debugging-port=${DEFAULT_PORT}）：`);
  for (const p of patched) console.log(`    ${p}`);
  console.log('[提示] 下次从应用菜单/桌面图标启动 Antigravity 即自带调试端口，配合 node cli.js watch 即可自动注入。');
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'status';
  const port = parsePort(args);
  switch (cmd) {
    case 'status': return cmdStatus(port);
    case 'attach': return cmdAttach(port);
    case 'launch': return cmdLaunch(port);
    case 'detach': return cmdDetach(port);
    case 'watch': return cmdWatch(port, { relay: !hasFlag(args, '--no-relay') });
    case 'shortcut': return cmdShortcut({ remove: hasFlag(args, '--remove') });
    case 'toggle': {
      const target = args.includes('--en') ? 'en' : args.includes('--zh') ? 'zh' : 'toggle';
      return cmdToggle(port, target);
    }
    case 'menu': {
      const result = await patchMenu();
      if (result.ok) console.log(`[√] 已汉化主进程菜单（${result.changed} 项）。`);
      else throw new Error(`原生菜单暂无法汉化：主进程运行时注入通道均被关闭（CDP browser 无 Runtime、--inspect 与 NODE_OPTIONS 均被忽略），见 README「已知边界」`);
      return;
    }
    default:
      throw new Error(`未知命令: ${cmd}。可用: status | attach | launch | detach | watch | shortcut | toggle | menu`);
  }
}

main().catch(err => {
  console.error('[错误]', err.message);
  process.exitCode = 1;
});
