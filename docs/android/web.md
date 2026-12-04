# 安卓版 Web 端改造说明（Web side of the Android port）

本文档说明 `src/ui` 为了在 Android WebView 里独立运行、并做出手机布局做了哪些改动。
跨端契约（RPC 方法名、事件、虚拟路径）见 [architecture.md](./architecture.md)，本文不重复，只讲实现与取舍。

## 1. 涉及的文件

| 文件 | 作用 |
| --- | --- |
| `src/ui/desktop.web.ts` | 新增。浏览器/原生两种 `window.desktop` 实现（RPC 封装、文件、EOL、BDX 压缩、AI、返回键）。 |
| `src/ui/main.tsx` | `import './desktop.web.ts'` 放在**第一个**（靠 ES module 求值顺序，`desktop.ts` 读 `window.desktop` 时 shim 已经装上）；并 `import './mobile.css'`（在 `styles.css` 之后）。 |
| `src/ui/mobile.ts` | 新增。`useMobile()`（`matchMedia('(max-width: 860px)')`，跟随旋转/缩放）、五档 `MobileTab` 定义、`useNativeBack()`（Android 返回键的 DOM 事件桥）。 |
| `src/ui/MobileNav.tsx` | 新增。底部五档导航（脚本/日志/世界/面板/终端）+ 手机专用的运输控制条（运行一次/播放暂停/±刻/重置）。 |
| `src/ui/DocView.tsx` | 窄屏单栏、pane 用 inline `display` 切换但**保持挂载**、抽屉全屏覆盖、终端成为独立一档、工具栏横向滚动、运行后自动切到日志。桌面分支的 JSX/布局完全不变（同一份代码，只有窄屏才走另一条分支）。 |
| `src/ui/mobile.css` | 新增。所有覆盖样式都作用在 `html.mobile` 之下；桌面宽度下没有这个 class，因此一行都不生效。 |
| `src/ui/i18n.ts` | 新增 `mobile.*` 文案键（中英成对）。 |
| `index.html` | `viewport`（`width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover`）+ `theme-color #1e1e1e`。Electron 里这两个 meta 无副作用。 |
| `vite.android.config.ts` | 新增。`base:'./'`、`outDir:'dist-android'`、`build.target:'es2020'`、`emptyOutDir:true`、CSP 加 `wasm-unsafe-eval`。 |
| `package.json` | `build:android` 脚本 + `brotli-wasm` 依赖。 |
| `.gitignore` | `dist-android/`。 |

## 2. `desktop.web.ts`

### 2.1 安装时机

`src/ui/desktop.ts` 里 `export const desktop = window.desktop` 是**模块求值时**取值的快照。
所以 `main.tsx` 的第一条 import 必须是 `./desktop.web.ts`：它同步地

- 如果有 `window.MCSimNative` → 装原生实现；
- 否则 → 装纯浏览器实现；
- 如果 `window.desktop` 已经存在（Electron 的 preload 已经注入）→ **什么都不做**，桌面端一行代码都不会跑到。

### 2.2 原生分支（Android）

严格按契约 2.2 的方法表，没有自造方法名：

- `call<T>(method, args)`：自增 id、`pending` map、`window.__mcsimNativeResult(id, ok, payloadJson)` 回填。
  `payloadJson` 只按 JSON 对象解析；`ok=false` 时用 `payload.error` reject。
- 交互类方法（文件选择、另存为、导出、`app.choose`、`app.confirmDiscard`）给 5 分钟超时，
  其余 60 秒——用户可能对着 SAF 选择器想很久。
- `window.__mcsimNativeEvent(name, payloadJson)` 分发到订阅表；`openExternal` 在还没有订阅者时会**缓存**
  （最多 10 条）。`app.ready` 是最后一步调用，原生在这之后才回放启动 Intent 的文件，缓存保证 React 挂载前
  到达的启动文件不会丢。
- 事件退化实现：`onOpenExternal` 订阅 `openExternal`；`onAiEvent` 订阅 `ai.event`；
  `onMenu` / `onOpenRecent` / `onSaveAndClose` 在 Android 没有对应来源，返回 no-op 的反订阅（契约里也没有这些事件）。
- 返回键：原生发 `back` → shim 先派发 `mcsim:back` DOM 事件，让 UI 有机会自己消费
  （打开的全屏抽屉/面板先关掉），然后按契约 2.4 的顺序处理：`backResult(true)` → 有未保存文档就走
  `confirmDiscard`，放弃则 `forceClose`，否则 `backResult(true)` → 都没有则 `backResult(false)`。
  “有没有未保存文档”来自 `App.tsx` 本来就会调用的 `app.setState`（shim 记住最近的 `{dirty, name}`）。
- 文件方法失败时返回 `null`（和 Electron 主进程一致：原生自己弹错误框），不让 `App.tsx` 里
  `void d.setFile(...).then(...)` 这类写法产生未处理的 rejection。

### 2.3 浏览器分支（桌面浏览器调试用）

没有原生桥时用纯 Web API，目的是能直接 `npx vite preview` / 静态服务里调试手机布局：

- `openDialog` / `chatOpen` / `importStructure`：隐藏 `<input type="file">`；取消（`cancel` 事件或
  窗口重新获得焦点后 600ms 仍没有文件）都不会挂住 Promise。
- `saveFile` / `saveAsDialog` / `exportText` / `exportStructure` / `exportBdx` / `chatSaveAs`：
  `a[download]` 下载。返回值是建议文件名，`baseName()` 之类的调用方逻辑照常工作。
  浏览器没法写回原文件，所以“保存”等于再下载一份（用 `OpenedFile` 的显示名）。
- `exportFolder`：有 File System Access API（Chrome/Edge）就 `showDirectoryPicker` 逐级建目录写文件；
  没有就逐个下载（降级）。
- `choose`：2 个按钮用 `confirm`，3 个以上用 `prompt` 让用户输序号（留空=最后一个按钮，即“取消”语义）。
- `confirmDiscard`：`confirm`，文案取自 `electron/i18n.cjs` 的 `unsaved/discard/cancel`（中英各一套）。
- 设置/语言：`localStorage`（`mcsim:ai`、`mcsim:lang`；语言本来由 `I18n.tsx` 存）。
- AI：**明确报错**——`aiChat` 返回
  “手机浏览器里不支持 AI / AI chat is not available in a browser”。浏览器里 AI 不走 fetch 是有意的：
  WebView 下 CORS/流式不可靠，真机上 AI 全部走原生 `ai.chat`。
- `onMenu/onOpenRecent/onSaveAndClose/onOpenExternal`：no-op。

### 2.4 EOL

所有文本读入都过 `decodeText()`：去 BOM、CRLF/CR → LF，并返回原始 `eol`（`docs.ts` 的 `Doc.eol` 会带下去）。
写回时 `encodeText(content, eol)` 转回 `\r\n` 再交给原生/下载——原生只做 UTF-8 原样写，不猜行尾。
`FileResult` 若已经带了 `eol`（契约字段）以原生的为准。

### 2.5 BDX（brotli）

- 导入：`structure.import` 只回**原始字节** base64。JS 看头 3 字节：
  `BD@` → `brotli-wasm` 解压；`BDZ` → `DecompressionStream('gzip')`；其他 → 原样当 `.mcstructure`。
  返回未压缩 base64 给面板（`kind` 由 JS 判断，和 Electron 的 `decodeStructureFile` 行为一致）。
- 导出：面板给的是未压缩 base64；`packBdx()` 用 brotli **quality 6** 压缩，拼 `BD@` 后 base64 交
  `structure.exportBdx`。和 `electron/lib.cjs` 的 `bdxFile()` 字节级一致（同样的头、同样的 quality）。
- **没有引入 node zlib**：用 `brotli-wasm`（wasm-pack 的 web 构建）。它通过
  `new URL('brotli_wasm_bg.wasm', import.meta.url)` + `fetch` 加载 wasm，Vite 会把它作为独立资源
  `assets/brotli_wasm_bg-*.wasm` 发出来（约 1.03 MB）；`connect-src 'self'` 允许同源 fetch，
  `'wasm-unsafe-eval'` 允许编译。
- `import('brotli-wasm')` 是**动态**的：只有第一次导入/导出 BDX 才加载。原因有两个：
  1. Electron 的 CSP 是 `script-src 'self'`，WebAssembly 会被拦；桌面端永远不调用 BDX 的 Web 分支，
     所以不会触发。真正的桌面 BDX 还是走 Electron 主进程的 `node:zlib`。
  2. `dist/` 里多出来的 chunk 不会被请求，不影响桌面启动。
- Android 的 CSP 额外允许 `script-src 'self' 'wasm-unsafe-eval'`（`vite.android.config.ts`）。
  `connect-src 'self'` 保留——AI 走原生，页面本身不需要外网。

## 3. 手机布局

### 3.1 断点与开关

`useMobile()` 用 `matchMedia('(max-width: 860px)')`，响应窗口缩放和旋转；效果是把 `mobile` class
挂到 `<html>` 上。桌面窗口 `minWidth: 900`，所以 Electron 永远不会进手机布局；
把浏览器窗口拖窄到 860 以下就能在电脑上调试手机布局。

### 3.2 五档导航

底部固定五档：**脚本 / 日志 / 世界 / 面板 / 终端**（`MOBILE_TABS`）。

- 每个按钮 ≥56px 高（含安全区 `env(safe-area-inset-bottom)`），`touch-action: manipulation`。
- 当前档高亮（顶部 2px 蓝条 + 亮色文字）。
- 脚本档右上角红点显示诊断条数。
- 桌面上的三栏 + 抽屉 + 底部终端在窄屏变成“一次一个 pane”：
  - 三栏 grid 内联改成 `minmax(0, 1fr)` 单栏；
  - 每个 pane 用 **inline `display`** 切换，**所有 pane 始终挂载**——CodeMirror 卸载会丢滚动位置、
    撤销历史和选区，这条是硬要求；
  - 所有 `Splitter` 在 `.mobile` 下 `display: none !important`（桌面拖动逻辑一行没改，只是不显示）。
- **终端档**：`.terminal` 的内联 `layout.term` 高度在窄屏不生效（style 直接不传），改成 flex 撑满剩余空间；
  终端不再是底部常驻。
- **面板档**：抽屉变成 `position: fixed; inset: 0` 的全屏覆盖层（`.mobile .drawer`），
  带 `‹`（回到面板列表）和 `×`（关闭）按钮。没选面板时显示面板选择列表（插件面板 + AI）。
  抽屉在手机上**始终挂载**，切走时只是 `display:none`，这样 AI 输入框/正在流式的回答不会因为切档丢失。
- 打开面板/AI 的入口：工具栏里的面板按钮和 AI 按钮在窄屏直接打开覆盖层；返回键（Android）先关覆盖层。

### 3.3 顶部工具栏与核心操作

- 桌面工具栏在窄屏变成**单行横向滚动**（`flex-wrap:nowrap; overflow-x:auto`，隐藏滚动条），
  按钮 `min-height: 40px`，触摸尺寸加大。运行/前进/播放/重置/刻速这几个和手机操作条重复的按钮
  在手机上用 `.tb-dup` 隐藏（`激活/停用`、导出、面板、文件按钮仍然只在工具栏里，所以不能整条隐藏）。
- 另有一条**手机专用操作条**（`.mactions`，在工具栏下面）：运行一次 / 播放·暂停 / 前进 1 刻 /
  前进 20 刻 / 重置 + 当前刻数。这是“一眼能找到核心操作”的那一行；工具栏里仍有全部功能。
- 点“运行一次 / 前进 / 播放”后自动切到**日志**档（trace 在那里），符合手机使用习惯；
  重置留在当前档。
- pane 的标题行（`脚本 (.mcsim) - 编辑会重置模拟`）在手机上是多余的（底部导航已经说了是哪一档），
  所以标题在窄屏隐藏，整行留给工具按钮并横向滚动；没有工具的世界档连标题行一起隐藏。
- 正文/编辑器字号 14–15px（编辑器覆盖 CodeMirror 主题的 13px）；`-webkit-tap-highlight-color: transparent`；
  横向滚动容器 `touch-action: pan-x`，按钮 `manipulation`。
- 安全区：`viewport-fit=cover` + `.app` 的 `env(safe-area-inset-top)`、底部导航的
  `env(safe-area-inset-bottom)`；应用高度 `100dvh`（回退 `100vh`）。

### 3.4 桌面不变

所有手机样式都在 `html.mobile` 下，桌面宽度没有这个 class。`DocView`/`App` 的桌面分支保持原 JSX、
原 grid、原 Splitter 拖动、原终端高度。`App.tsx` 没有改（手机布局只靠 `DocView` + `mobile.ts` 的
`html.mobile` class），所以“最外层”行为也没变。

验证方式（本机 Electron 二进制没装，装好后可再跑一遍）：

- `npm.cmd run build` 成功，`dist/index.html` 的 CSP 仍是 `script-src 'self'`（没有 `wasm-unsafe-eval`），
  brotli chunk/wasm 只是躺在 `dist/` 里不会被请求；
- 用 headless Chrome 加载 `dist-android`（它就是同一份 UI），把视口从 390×844 拉到 1400×900 后：
  `html.mobile` 消失、底部导航不渲染、工具栏恢复 `flex-wrap:wrap`、四个 Splitter 恢复可拖动显示、
  三栏 grid 恢复、终端恢复 `layout.term` 高度、三个 pane 同时显示。见 §5 的 headless 断言。

## 4. 构建

```powershell
npm.cmd run build:android      # → dist-android/
npm.cmd run typecheck          # tsc --noEmit
```

`dist-android/` 是给原生壳复制到 `app/src/main/assets/www/` 的产物（6 个文件，约 2.0 MiB）：
`index.html`（含 CSP meta）、`assets/index-*.js`（约 990 KB）、`assets/index-*.css`（约 15 KB）、
`assets/lint.worker-*.js`（独立 worker 文件，CSP `script-src 'self'` 下不能用 blob worker）、
`assets/index.web-*.js`（brotli 的按需 chunk）和 `assets/brotli_wasm_bg-*.wasm`（约 1.03 MB）。

CSP 差异（相对 `vite.config.ts`）：只多了 `script-src` 的 `'wasm-unsafe-eval'`。

## 5. 验证记录

本机没有 Electron 二进制，所以 UI 验证走“headless Chrome + 静态服务器”这条路：脚本在
`本机临时脚本 check-mobile.mjs`（临时目录，不入库；用 Node 22+ 的全局 WebSocket 直接讲 CDP，
不依赖 puppeteer/playwright），它把 `dist-android` 用自带的小静态服务器起在 127.0.0.1，然后：

1. **手机竖屏 390×844**：`html.mobile` 存在；`window.desktop` 已装上（页面渲染出编辑器，不是
   “This program only runs inside the desktop app”）；底部导航 5 档、每档 56px 高；
   手机操作条 5 个按钮；3 个 pane 都在 DOM 里但只有一个 `display:flex`；4 个 Splitter 全部 `display:none`；
   终端不在底部常驻；工具栏 `nowrap + overflow-x:auto`（横向滚动条改成可见的 4px，手机上没有这个提示会
   看不出还能往右滑）；主区域单列；编辑器字号 15px；pane 工具按钮触摸高度 ≥40px。截图通过。
2. **点“前进 1 刻”**：自动切到日志档，脚本 pane 隐藏、日志 pane 显示（切档逻辑可测）。
3. **面板档**：抽屉 `position:fixed`、宽高覆盖整屏、列表里 6 个插件面板 + AI；点面板进入面板内容，
   `‹` 回到列表；点 `×` 关闭并回到脚本档。
4. **AI**：在浏览器 shim 下打开 AI 面板不崩（设置页显示“无法加密 key”，AI 对话本身按设计报错）。
5. **返回键**：派发 `mcsim:back` DOM 事件时，打开着的抽屉消费掉它并关闭（`detail.handled=true`）。
6. **终端档 / 世界档 / 横屏 844×390**：终端占满、主区域隐藏（pane 仍挂载）；世界档只为世界 pane；
   横屏仍是手机布局且导航仍在。
7. **桌面 1400×900**：同一份产物下 `html.mobile` 消失，导航不渲染，工具栏换行，Splitter 恢复，
   三栏 grid（`520px 6px 360px 6px 508px`），终端高度恢复，三个 pane 全部可见。截图通过。
8. **浏览器降级（没有 `MCSimNative`，点真按钮）**：下载目录里逐字节校验
   `exportText` / `saveFile`（LF 文本按 CRLF 落盘）/ `saveAsDialog` / `exportStructure`（原始字节）/
   `exportBdx`（页面里 brotli，落盘是 `BD@`+压缩字节且能解回原文）。`openDialog` 用隐藏
   `<input type=file>` + CDP 喂真实文件：CRLF 归一化成 LF、`eol` 记住 `crlf`；`importStructure`
   用真实 `.bdx` 走隐藏 input → 页面 wasm 解压；`BDZ`（gzip）也过 `DecompressionStream` 验证。

9. **Android 分支（模拟原生桥）**：用 CDP 在页面脚本之前注入一个假的 `window.MCSimNative` +
   `__mcsimNativeResult`/`__mcsimNativeEvent`，然后验证：

   - 启动时依次调用 `app.ready`（契约要求最后调）、`app.setState`、`app.setLanguage`；
   - **启动文件回放**：原生在 `app.ready` 里立刻推 `openExternal`（此时 React 还没挂载）也不会丢——
     shim 先缓存事件，App 订阅时回放，文件正常打开成标签页；
   - 推 `openExternal` 事件 → `file.read` → 编辑器拿到内容（CRLF 被归一化成 `\n`，`eol` 记住 `crlf`）；
   - 点“保存” → `file.save` 收到的是 **CRLF** 内容和 `eol:'crlf'`（EOL 契约）；
   - `structure.import` 回一个 Node `zlib.brotliCompressSync` 生成的 `BD@` 文件 → 页面的 wasm 解出原始
     字节并返回未压缩 base64（5700 字节，逐字节一致）→ **CSP 的 `wasm-unsafe-eval` 与 wasm 加载路径都真实可用**；
   - `exportBdx` → `structure.exportBdx` 收到 `BD@` + brotli(quality 6)，Node `zlib.brotliDecompressSync`
     能解回原文（5700 → 34 字节，高重复内容）；
   - 原生 `back` 事件：抽屉开着时回 `app.backResult{handled:true}`；普通返回回 `{handled:false}`。

10. **BDX/EOL 纯函数交叉验证**（Node 直接跑 `desktop.web.ts`，临时脚本
    `本机临时脚本 verify-bdx.mts`）：`decodeText/encodeText` 结果与 `electron/lib.cjs` 完全一致；
    `packBdx()` 输出能被 Node zlib 解开；`electron` 的 `bdxFile()` 输出能被 `decodeStructureBytes()` 解回；
    `BDZ`（gzip）与 `.mcstructure` 直通也通过。
    （为了在 Node 里跑同一条代码路径，脚本用 `module.registerHooks` 把 `brotli-wasm` 指到它的 node 构建。）

11. **统计**：`npm.cmd run typecheck` 在**改动前后都是 0 错误**（基线用 `git worktree` 检出 HEAD、
    共享 node_modules 跑出 0）；`npm.cmd run build:android` 与 `npm.cmd run build`（Electron 渲染层）都成功。
    `dist-android` 6 个文件、约 2.0 MiB（gzip 后主要 JS 约 317 KB + worker 约 5 KB）。

### 关于 `DocView.tsx` 的 diff

HEAD 里这个文件的 blob 是**混合行尾**（480 个 CRLF + 3 个裸 CR，git 因此把它当 `-text`），
直接用编辑工具整篇重写会让 `git diff` 变成“整篇重写”（EOL 噪音）。本次用脚本保留了原有行尾字节，
真实改动是 **118 插入 / 33 删除**；审阅时可用 `git diff --ignore-cr-at-eol -- src/ui/DocView.tsx`。

## 6. TODO / 风险

- **本机没有 Electron 二进制**（allow-scripts 跳过），`npm.cmd run desktop` 没法跑，所以桌面真窗口没点过：
  腾出时间后建议装 `node node_modules/electron/install.js` 跑一次冒烟（`MC_SIM_SMOKE=1`）。
  目前用 `npm.cmd run build` + headless 的 1400×900 断言覆盖“桌面布局不回归”。
- `BDZ`（旧 gzip 版 BDX）依赖 `DecompressionStream`；Android 7/8 上如果 WebView 太旧会报
  “cannot unpack this BDX”，此时可让用户用 `.mcstructure` 或 `BD@` 版本。`BD@` 是当前格式，不受影响。
  （原生壳那边确认 WebView 是 Chromium 134，所以真机上没问题。）
- 浏览器分支的 `exportFolder` 在 Firefox/Safari 只能逐个下载（没有目录选择器）；Android 走原生 SAF。
- 契约里的 `app.choose` / `app.confirmDiscard` 依赖原生在主线程弹 AlertDialog；JS 这边只等结果，
  超时 5 分钟。
- `ai.settings.set` 的 `canEncrypt` 由原生报告；Android 上用 SharedPreferences（可加密），
  浏览器里 `canEncrypt:false`（不存 key，只存开关/baseUrl/model）。
- AI 在浏览器里不可用是**有意的降级**，别把 fetch 加回渲染层。
- 原生桥的正确性目前靠“假桥”模拟（RPC 名字/事件顺序/返回 shape 都按契约）；真机联调由原生壳负责。
  如果原生某方法返回的 shape 和契约不一致，`desktop.web.ts` 的 `toFileResult` / `soft()` 会降级成 `null`，
  不会让 UI 崩。
- 手机布局的真机验证（模拟器）由 Android 原生壳负责；Web 侧保证结构/CSS 自洽 + headless 截图/断言。
