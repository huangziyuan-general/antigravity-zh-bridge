<h1 align="center">antigravity-zh-bridge · 保签名运行时汉化</h1>

<p align="center">
  <b>Google Antigravity 保签名 CDP 汉化插件</b><br>
  主界面 · 侧栏 · 设置面板 · 权限弹窗 · Tooltip · SSH 对话框 · 插件商店 · 中英一键切换 · 自定义词条 / 规则<br>
  <i>不碰 <code>app.asar</code> · 不改 <code>Info.plist</code> · 不重签 · 不做持久化改动 —— 全走 CDP 渲染进程注入，刷新页面即回英文。</i><br><br>

  <img src="https://img.shields.io/badge/release-v0.1.0-4183c4" alt="release">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="license">
  <img src="https://img.shields.io/badge/platform-macOS%7CWindows%7CLinux-8e44ad" alt="platform">
  <img src="https://img.shields.io/badge/node-%3E%3D22-informational" alt="node">
  <img src="https://img.shields.io/badge/tests-25%20passing-brightgreen" alt="tests"><br><br>

  <a href="#预览--能力边界">能力边界</a> · <a href="#用法">用法</a> · <a href="#词典与自定义">词典与自定义</a> · <a href="#验证">验证</a>
</p>

---

## 预览 · 能力边界

| 能汉化 | 不能汉化 |
|---|---|
| 主界面、侧栏、设置面板、按钮、Tooltip、权限弹窗等 DOM 文本 | 顶部菜单栏等主进程原生菜单（About / File / Edit / Window） |
| Chromium 引擎内建字符串：输入框默认右键菜单（剪切 / 拷贝 / 粘贴 / 全选）等，`launch` 通过 `--lang=zh-CN` 切换引擎 locale | 代码编辑器、终端、Markdown 正文、AI 回复正文 |
| `title` / `aria-label` / `placeholder` / `alt` 属性 | 插件自身用 canvas / 图片绘制的文字 |
| 动态拼接文本（时长、计数、步骤等） | 带变量的新文案（可用下方「自定义动态规则」补齐） |

**代价就是这些边界**：要连原生菜单一起翻，必须改程序包，那就必然破签名。这个插件选了另一边。

> 原生菜单已实测排除三条免破签通道（v2.36.0 / Electron 44）：CDP browser target 无 Runtime 域；`--inspect` 启动参数被忽略；`NODE_OPTIONS --require` 在主进程 GUI 模式下不生效（fuse `EnableNodeOptionsEnvironmentVariable` 虽显示 Enabled）。仓库保留 `src/menu-patch.js` 与 `src/menu-hook.cjs`，若上游版本放开可即刻启用。

## 快速开始

```bash
git clone https://github.com/huangziyuan-general/antigravity-zh-bridge.git
cd antigravity-zh-bridge

# macOS / Linux
bash start.sh

# Windows：双击 start.bat
```

菜单里选 [1] 启动汉化客户端，选 [2] 挂守护（防刷新丢汉化）。就这两步。

## 用法

### 方式一：一键脚本（推荐小白用户）

不想敲命令的话，直接用交互式菜单脚本，选数字即可：

| 平台 | 操作 |
|---|---|
| Windows | 双击 `start.bat`（或在该目录下打开 cmd 运行 `start.bat`） |
| macOS / Linux | 终端执行 `bash start.sh`，或先 `chmod +x start.sh` 后 `./start.sh` |

菜单选项与对应的底层命令完全一致：

```
[1] 一键启动中文化客户端  → node cli.js launch（首次使用选这个）
[2] 持续守护             → node cli.js watch（刷新/新窗口自动重新汉化 + 启动接力）
[3] 附加到已运行客户端    → node cli.js attach
[4] 查看状态             → node cli.js status
[5] 移除汉化             → node cli.js detach
[6] 修复启动入口         → node cli.js shortcut（桌面图标自带调试参数）
[7] 切换中/英            → node cli.js toggle --en / --zh（原地切换，不重载页面）
```

典型用法：先选 [1] 启动（跑完自动回菜单），再选 [2] 挂守护防止刷新后汉化丢失。Windows 下 `launch` 会自动在常见安装位置探测 `Antigravity.exe`（`%LOCALAPPDATA%\Programs\Antigravity`、`Program Files`），自定义安装位置的用户可把 exe 复制或链接到探测路径之一；退出客户端走优雅关闭，不会强杀进程。

### 启动接力与启动入口

Antigravity 默认图标启动不带调试端口，汉化会失效。两种解决方式（可叠加）：

- **持续守护的启动接力**：`node cli.js watch` 常驻期间，检测到「刚启动 12 秒内且不带调试端口」的 Antigravity 会自动补参重启并注入；已运行超过 12 秒的存量会话一律豁免，绝不干扰正在使用的窗口。
- **启动入口补参**：`node cli.js shortcut` 给启动入口幂等地写入 `--remote-debugging-port=9333`（Windows 改桌面/开始菜单/任务栏的 `Antigravity.lnk`，Linux 写用户级 `antigravity.desktop`，均不触碰程序本体与签名），此后从图标正常启动就自带调试端口，配 `watch` 即全自动。macOS 图标不支持携带参数，走守护接力。回退：`node cli.js shortcut --remove`。

### 方式二：命令行

```bash
cd antigravity-zh-bridge

# 只读状态检查：调试端口、目标页面、词典条数
node cli.js status

# 推荐入口：安全退出客户端 → 带调试端口重启 → 注入汉化
# 会等 Web 主页面就绪后再注入，不会误注到启动页
node cli.js launch

# 客户端已经用 --remote-debugging-port=9333 启动时
node cli.js attach

# 需要跨重启保持：盯着端口，断开后自动重连重注入；
# 客户端不带调试端口冷启动时（12 秒窗口内）自动补参接力，存量会话不接管
node cli.js watch

# 给启动入口幂等写入调试参数（Windows 快捷方式 / Linux 桌面文件），回退加 --remove
node cli.js shortcut

# 原地切换中/英：英文模式还原所有被翻译文本/属性并停止自动翻译，中文模式重新翻译。
# 不重载页面；语言偏好写入 localStorage，新页面/重注入沿用。
node cli.js toggle --en
node cli.js toggle --zh
node cli.js toggle   # 不指定目标时在中/英间翻转

# 卸载运行时（重新打开页面即完全恢复英文）
node cli.js detach
```

换端口：`node cli.js launch --port 9444`（一键脚本暂不支持换端口，需要换端口请用命令行）。

`launch` 只给进程加 `--remote-debugging-port`，**不修改应用包**。调试端口默认只监听本地回环，不要把端口转发到局域网。

## 词典与自定义

- `dict/zh-CN.json` 为项目所有者**独立翻译**的 UI 文案，不复制任何第三方译文
- 英文原文是客户端界面的功能性短文本，中文译文为本项目独立编写，因此无需第三方版权声明
- 另有原创动态规则：时长、步骤、文件数、会话数、失败动作等
- 校验词典：`node scripts/build-dictionary.js`；完整检查：`node scripts/final-check.js`
- 当前 **5,262 条**（具体构成以 `node scripts/final-check.js` 输出为准），覆盖主界面标签、按钮、提示、SSH 对话框、插件商店描述、免责声明、内置技能描述和常见长句；插件卡片动作模板（`Install X` / `Details for X` / `Add X` / `More actions for X` / `See more in X` / `See N more`）、搜索无结果模板（`No plugins found for X` / `Search for X in the Marketplace`）、带用户名的个性化欢迎语（`Hey <name>, what should we build today?`）由运行时动态规则处理，专有名词保留原文；新文案按需增补即可（往 `dict/zh-CN.json` 加键值，无需改代码）
- 排查漏翻：客户端开着时运行 `node scripts/dump-english.js`，会把当前所有页面里未被词典覆盖的英文文本节点（含 plugin:// 插件 iframe）完整采集到 `scripts/untranslated-snapshot.json`，拿原文增补词典即可
- 动态规则另覆盖带变量的选择器 `aria-label`（如 `Select model, current: <模型名>` → `选择模型，当前：<模型名>`）和欢迎语模板，这些是抓真实页面后补的

### 用户自定义词条

遇到漏翻或想改译文时，无需改仓库文件：把 `dict/user-override.json.example` 复制为同目录的 `user-override.json`，写入键值对即可：

```json
{
  "英文原词": "自定义中文"
}
```

也支持 `{ "exact": { ... } }` 包裹写法，以 `__` 开头的键视为注释。覆盖词条优先级高于内置词典；`watch` 守护模式下每轮注入都会重新加载词典，改动在下次注入生效（已注入页面刷新或新开窗口即可看到）。JSON 写错会直接报错指明文件与键名，不会静默失效。

### 用户自定义动态规则

带变量的界面文案（版本号、进度百分比、`Compacting · …` 这类）漏翻时，无需改代码：把 `dict/rules.json.example` 复制为同目录的 `rules.json`，按数组顺序写声明式正则规则：

```json
{
  "rules": [
    { "source": "^Compacting\\s*·\\s*(.+)$", "target": "正在压缩上下文 · $1", "flags": "u" }
  ]
}
```

- `source` 正则命中后整句替换为 `target`（`$1`/`$2` 为捕获组），`flags` 可选 `i`/`u`/`m`/`s`
- 规则优先于内置动态规则与短语匹配；也支持裸数组写法（不包 `rules` 层）
- 规则计入词典指纹：`watch` 模式下改动 `rules.json` 后下一轮注入自动全量重建运行时生效，不需要重载页面
- 正则或 JSON 写错在注入前即报错（指明条目序号），不会把坏规则带进渲染进程

## 环境

- Node.js **22+**（用到内置 `WebSocket`）
- 已安装 Antigravity：macOS 默认 `/Applications/Antigravity.app`；Windows 自动探测 `%LOCALAPPDATA%\Programs\Antigravity\Antigravity.exe` 与 `Program Files`；Linux 默认 `~/.local/bin/antigravity`

无需 `npm install`，零运行时依赖。

## 防误翻设计

- 跳过 `input` / `textarea` / `contenteditable` / Monaco / xterm / 代码块 / Markdown 正文 / AI 对话正文
- Shadow DOM 穿透，MutationObserver 覆盖动态挂载节点
- 写入前比对原值，避免同值反复写导致 MutationObserver 自激循环
- 短文本、图标字体、Slash 命令触发词不进入词典匹配

## 验证

```bash
# 单元测试，不需要客户端
npm test

# 真机回归，需要客户端已用 --remote-debugging-port=9333 启动
npm run test:e2e -- --port 9333
```

25 项单元测试覆盖词典规模与许可、注入脚本自包含性、精确词条、动态规则、选择器/欢迎语模板、真实 DOM 的 null 属性回归、代码区隔离、多文本节点整句合并、自动化空状态整句、免责声明整句、SSH 提示与对话框描述整句、插件卡片动作模板、用户覆盖词条合并与校验、中英切换还原、重注入指纹守卫、用户声明式规则、进程 etime 解析。

`test/e2e-real.js` 连到真实渲染进程，共 **9 项检查**：回归两个已修复的 bug，外加欢迎语整句、多文本节点合并、自动化空状态整句、保护属性等附加断言：

1. `getAttribute()` 对缺失属性返回 `null` 被旧代码当成非空值，所有节点误判为 protected，stats 全 0、界面完全不汉化。用例断言无属性的 `<button>Settings</button>` 必须变成「设置」。
2. attach 关闭 CDP 后，`Target.setAutoAttach` 推送的事件仍在异步注入，刷出 7 条「CDP 连接已关闭」。用例真实跑一次 `cli.js attach`，断言退出码为 0 且输出无竞态报错。

真机脚本会强制用当前源码重注入目标页面（避免测到旧实例），探针在同一个同步执行块里创建、扫描、读取、移除，不留 DOM 垃圾，跑完页面保持汉化。附带验证欢迎语整句、属性翻译计数递增、`data-no-translation` 保护仍然生效。

已在真实客户端 v2.36.0 上完成端到端验证：主界面 aria-label 与文本节点均正确汉化（`Sidebar`→侧栏、`Settings`→设置、`Select model, current: ...`→选择模型，当前：...、欢迎语模板等），未触碰 `app.asar` 与代码签名。

> 注意：如果不用本插件的 `launch`，而是手动从终端启动客户端开 CDP，必须在**干净终端**里进行（某些环境带 `ELECTRON_RUN_AS_NODE=1`，从这类环境启动会让 Electron 把 `--remote-debugging-port` 当非法参数）。启动命令：
> ```bash
> env -u ELECTRON_RUN_AS_NODE open -a Antigravity --args --remote-debugging-port=9333
> ```
> 之后在任意终端执行 `node cli.js attach` 即可注入。用本插件自带的 `launch` / `watch` 则无需关心此问题——启动时会自动清理这类环境变量。

## 许可证

MIT © 2026。词典译文为本项目独立编写，无第三方版权声明。
