# 安卓原生壳（`app/` + 仓库根目录 Gradle 工程）说明

本文件讲**安卓侧怎么写、怎么改、怎么构建、哪里和桌面版不同**。
跨端契约（RPC 方法表、虚拟路径、事件）以 [`architecture.md`](./architecture.md) 为唯一准绳，本文件不重复定义契约，只记录实现。

```
┌────────────────────────────── APK com.guantou.mcsim ──────────────────────────────┐
│  MainActivity (framework Activity, 无 AppCompat/Material 依赖)                     │
│   ├─ WebView ← https://appassets.androidplatform.net/assets/www/index.html         │
│   │    └─ assets/www/ 里的 React UI（`npm.cmd run build:android` 产物）            │
│   ├─ @JavascriptInterface MCSimNative.invoke(id, method, argsJson)  → Bridge       │
│   │    ↳ window.__mcsimNativeResult(id, ok, payloadJson)                           │
│   │    ↳ window.__mcsimNativeEvent(name, payloadJson)                              │
│   └─ SAF 文件读写 / 文件关联 / 分享 / AI 流式请求 / 返回键 / 图标 / 沉浸式深色界面   │
└───────────────────────────────────────────────────────────────────────────────────┘
```

- 应用名 `MC 命令模拟器`（`values-en` 里是 `MC Command Simulator`），`applicationId com.guantou.mcsim`，
  `versionName 0.5.1` / `versionCode 501`，minSdk 24 / targetSdk 36 / compileSdk 36，Java 21。
- 只有 AI 助手需要网络（`INTERNET` + `ACCESS_NETWORK_STATE`），其余全部离线。
- 核心引擎（`src/language`、`src/engine`、`src/nbt`、`src/bdx`、`src/convert`、`src/export.ts`）原样跑在 WebView 里，
  原生壳**不碰**任何 NBT / BDX / 指令逻辑。

## 1. 模块职责

| 位置 | 职责 |
| --- | --- |
| `app/src/main/java/com/guantou/mcsim/MainActivity.java` | 窗口与沉浸式（edge-to-edge、insets、深色）、`WebView` 全套设置、`WebViewAssetLoader`、URL 白名单（站内留在 WebView、外链丢系统浏览器、`file://` 一律拦截）、返回键（API 33+ `OnBackInvokedDispatcher`，旧系统 `onBackPressed`）、`VIEW`/`SEND` intent、SAF 回调、生命周期、渲染进程崩溃兜底 |
| `app/src/main/java/com/guantou/mcsim/Bridge.java` | `window.MCSimNative` 本体：契约 §2.2 的 25 个方法、原生对话框、SAF 启动与回填、文本/结构体读写、分享、AI 设置与流式请求编排、`backResult`、启动文件缓存 |
| `app/src/main/java/com/guantou/mcsim/Vfs.java` | **虚拟路径 ↔ `content://` Uri** 注册表（SharedPreferences `mcsim_vfs`），重名 ` (2)`/` (3)`，`takePersistableUriPermission` 之后重启仍可 `file.read/save` |
| `app/src/main/java/com/guantou/mcsim/AiClient.java` | `electron/ai-core.cjs` 的 Java 移植：`endpoint()`/`checkBaseUrl()`/OpenAI 格式 SSE 流、取消、错误里的 key 打码 |
| `app/src/main/res/` | 纯 framework 深色主题 `Theme.MCSim`（`Theme.Material.NoActionBar`，背景 `#1e1e1e`，透明状态栏/导航栏）、中英文 `strings.xml`、`network_security_config.xml`（只对 localhost 放行明文 http）、自适应图标（`mipmap-anydpi-v26` + `mipmap-*` PNG + `ic_launcher_round`） |
| `app/src/main/assets/www/` | 打包进 APK 的 Web 资源。仓库里提交的是**占位页** `index.html`（深色、显示“等待 Web 资源”并自检 `MCSimNative` 是否注入）；`scripts/android-build.ps1` 每次构建会用 `dist-android/` 覆盖它 |
| `app/src/main/AndroidManifest.xml` | 权限、`singleTask` + `onNewIntent`、`windowSoftInputMode=adjustResize`、`configChanges`（旋转/密度/字体/分屏不重建 Activity）、`VIEW`/`SEND` intent-filter |
| `gradle*`、`settings.gradle`、`gradle.properties` | AGP 8.13.2 + Gradle 8.13（wrapper 已生成），`android.overridePathCheck=true`（见第 10 节） |
| `scripts/android-build.ps1` | 一条命令：Web 构建 → 复制资源 → 生成图标 → Gradle 打包 → 自检 → 输出 `build/android/` |

## 2. 线程模型（重要）

- `@JavascriptInterface invoke()` 由 WebView 的 JavaBridge 线程调用，**立刻返回**并把整条请求
  `handler.post` 到主线程；所以所有 UI 操作（`AlertDialog`、`startActivityForResult`、`Window` 标志、
  `Toast`）天然在主线程。
- 所有回调用 `JSONObject.quote` 转义后再 `evaluateJavascript`（不手拼引号），且统一 post 回主线程。
- AI 请求在独立线程 `mcsim-ai` 跑，片段/完成/错误通过 `ai.event` 事件回到 JS；`ai.cancel` 从主线程
  `disconnect()` 打断阻塞读。
- `ok=true` 的 payload 一律是 JSON 对象字符串；**可空方法**（`file.open`、`file.read`、`file.save`、
  `file.saveAs`、`file.exportText`、`structure.*`、`chat.*`、`file.exportFolder`）在“用户取消/无结果”时
  返回 `ok=true` 且 payload 为字面量 `null`，对应契约里的 `FileResult | null`。`ok=false` 只用于真正的错误，
  payload 是 `{"error":"…"}`。
- **事件排队（必须保持）**：`app.ready` 之前产生的“原生 → JS 事件”一律进队列，`app.ready` 之后按入队顺序 flush；
  `lifecycle` 这种瞬态事件在 ready 之前直接丢弃（迟到的 pause/resume 是错的）。原因：`onResume()` 早于 WebView
  页面加载，`__mcsimNativeEvent` 还没被 JS 打上；直接推会在 logcat 里报
  `Uncaught TypeError: window.__mcsimNativeEvent is not a function` 并丢事件（**第一次装机就是这么丢事件的**）。
  另外 `evaluateJavascript` 的调用串里还套了一层 `typeof f==='function'` 兜底，即便真有极端时序也只打一条
  `console.error('MCSim: …')`，不再抛 TypeError。
  启动文件（`VIEW`/`SEND`）走**另一个队列**（`pendingExternal`），`app.ready` 时 flush 顺序是
  “先 `pendingEvents`，再 `pendingExternal`”。

## 3. 契约逐条实现状态（architecture.md §2.2 / §2.4）

| method | 状态 | 实现备注 |
| --- | --- | --- |
| `app.info` | ✅ | `version` = `BuildConfig.VERSION_NAME`（0.5.1），`platform:"android"`，`sdk` = `Build.VERSION.SDK_INT`，`model` = `Build.MODEL` |
| `app.ready` | ✅ | 置 ready 并**按序回放**启动 intent / `onNewIntent` 攒下的 `openExternal` 队列 |
| `file.open` | ✅ | `ACTION_OPEN_DOCUMENT`（`*/*` + persistable 权限）。**`filters` 参数被忽略**：自定义扩展名没有可靠 MIME 映射，见第 12 节 |
| `file.read` | ✅ | 按虚拟路径重读，UTF-8，去 BOM，`\r\n→\n`，返回 `eol` |
| `file.save` | ✅ | 原样写回 UTF-8（EOL 已由 JS 转好，原生绝不二次转换）；虚拟路径没有真实 Uri（例如分享进来的文本）时自动降级为“另存为” |
| `file.saveAs` | ✅ | `ACTION_CREATE_DOCUMENT`，`EXTRA_TITLE` = `suggestedName`，MIME 按扩展名选（`application/octet-stream`，避免 DocumentsUI 追加 `.txt`，见 §12.3），写入后按 provider 返回的**真实文件名**登记虚拟路径 |
| `file.exportText` | ✅ | 同上（默认名 `commands.txt`，`.txt` 用 `text/plain`），导出也登记虚拟路径，方便后续再保存 |
| `structure.import` | ✅ | `ACTION_OPEN_DOCUMENT`，**只读原始字节 → Base64，不解压**；`kind` 交给 JS 判断（`BD@`/`BDZ`/裸 `.mcstructure`） |
| `structure.export` | ✅ | Base64 解码写原始字节（`.mcstructure`） |
| `structure.exportBdx` | ✅ | 写原始字节；**JS 已压好 Brotli + `BD@` 头**，原生不复压（与 `electron/lib.cjs` 的 `bdxFile` 分工相反） |
| `chat.open` | ✅ | 打开 `.mcchat`，返回 `{path, content}`（内容已归一化成 `\n`），并登记虚拟路径 |
| `chat.saveAs` | ✅ | `ACTION_CREATE_DOCUMENT`，`text/plain`，写 UTF-8 |
| `file.exportFolder` | ✅ | `ACTION_OPEN_DOCUMENT_TREE` + `DocumentFile` 递归建子目录写文件；路径先校验（禁止绝对路径、`..`、冒号） |
| `app.choose` | ✅ | 主线程 `AlertDialog.setItems`（不限于 3 个按钮），返回 `{index}`，取消/返回键 = `-1` |
| `app.confirmDiscard` | ✅ | 放弃/取消，返回 `{ok}`，文案走 `strings.xml`（中/英随系统语言） |
| `app.setState` | ✅ | 记录 `dirty` / `name`（供退出确认；当前壳内只存不弹窗，交给 JS 的 `backResult` 决定） |
| `app.forceClose` | ✅ | 先回包，再延迟 120ms `finish()`，保证 `__mcsimNativeResult` 有机会执行 |
| `app.setLanguage` | ✅ | 存 SharedPreferences（`lang`），原生对话框文案仍随系统语言 |
| `app.keepAwake` | ✅ | `FLAG_KEEP_SCREEN_ON` 加/清 |
| `app.share` | ✅ | `ACTION_SEND text/plain` + 系统 chooser（`EXTRA_SUBJECT` 带文件名） |
| `app.backResult` | ✅ | `handled=true` 取消 800ms 定时；`false` 则 `finish()` |
| `ai.settings.get` | ✅ | `{enabled, baseUrl, model, includeScript, hasKey, canEncrypt:true}`，默认值同 `ai-core.cjs` |
| `ai.settings.set` | ✅ | 类型不符的字段忽略（同桌面）；`key` 省略=保留、`""`=清除、其他=替换；`baseUrl` 用同一套校验；返回 `{settings}` 或 `{error}` |
| `ai.chat` | ✅ | 后台线程 `HttpURLConnection`，`stream:true`，SSE `data:` 行解析，`delta/done/error/cancelled` 事件；`test` → `max_tokens: 8`；参数里的 `baseUrl/model/apiKey` 可覆盖已存设置；**预检失败用 reject（见 §8）** |
| `ai.cancel` | ✅ | `cancelled` 标志 + `disconnect()`，随后推 `cancelled` 事件 |

事件：

| name | 状态 | 备注 |
| --- | --- | --- |
| `openExternal` | ✅ | 启动 `VIEW` intent（file manager / 分享打开文件）与 `onNewIntent` 都先缓存，`app.ready` 后回放 |
| `back` | ✅ | 800ms 内没等到 `app.backResult` 就 `finish()`（`configChanges` 保证不重建，定时器不会丢） |
| `ai.event` | ✅ | `{id, type, text}`，type ∈ `delta/done/error/cancelled`；error 文本里的 API key 替换成 `***` |
| `lifecycle` | ✅（额外） | 契约说可选，仍然在 `onPause`/`onResume` 推 `{state:"pause"\|"resume"}`；`app.ready` 之前丢弃，见 §2 的事件排队 |

`app.ready` 由 JS 侧 `src/ui/desktop.web.ts`（`installNativeHooks()` 之后、模块加载末尾）主动调用，原生不会
自己发 `app.ready`；没有这一步，事件队列不会 flush、返回键也不会接管（未 ready 时返回键直接 finish 是设计行为）。

## 4. 虚拟路径规则（契约 §2.3）

- 虚拟路径 = 文件名（`demo.mcsim`），重名时插在扩展名前：`demo (2).mcsim`、`demo (3).mcsim`。
- 映射表在 SharedPreferences `mcsim_vfs`，`{"demo.mcsim":{"uri":"content://…","name":"demo.mcsim"}}`；
  同一个 Uri 再次打开会复用原路径，不会再产生 ` (2)`。
- `ACTION_OPEN_DOCUMENT` / `CREATE_DOCUMENT` 结果都 `takePersistableUriPermission`（读+写，退化为只读也可），
  重启后 `file.read/save` 依赖它。
- 另存为时虚拟路径优先用 JS 给的 `suggestedName`（用户能在 UI 里看到认识的名字），避免 provider 改名的意外。
- 分享进来的纯文本没有 Uri：登记一个“内存虚拟路径”，之后 `file.save` 会自动走“另存为”。

## 5. 文本 / 二进制

- 文本：UTF-8 读写；读时去 BOM；`eol` 判定 `\r\n` → `"crlf"`，否则 `"lf"`；内容归一化成 `\n`。
  写回时**原样写** JS 传来的 `content`（桌面版同理：`encodeText` 在 JS 侧做过）。
- 结构体 / BDX：**原始字节 + Base64，绝不做编解码或压缩转换**。单文件上限 64 MB（整份读进内存）。
- 目录导出：`DocumentFile.createFile(mime, name)`，MIME 由扩展名猜（`.mcstructure/.bdx` 用 `application/octet-stream`，
  文本类用 `text/plain`）。个别文档提供方会按 MIME 追加扩展名，见第 12 节。

## 6. 文件关联与分享

- `VIEW` intent-filter：`file:` 和 `content:` 两种 scheme，按扩展名 `mcsim / mcstructure / bdx / mcchat / txt`
  各一条 `pathPattern`；再加一组常见 MIME（`text/plain`、`application/octet-stream`、`application/json`）兜住
  “文档提供方只给 MIME 不给文件名”的情况。
- 安卓 intent-filter 语法**不支持**字面量 `scheme="*"`（通配只支持 host / mimeType / pathPattern），
  所以声明的是实际会送文件的 `content:`/`file:`，见第 12 节。
- `ACTION_SEND text/plain`：`EXTRA_TEXT` 变成一个**新文档**（名字取 `EXTRA_SUBJECT`，没有就用 `shared.txt`，
  无扩展名时补 `.txt`），通过 `openExternal` 推给 JS。
- 启动/新 intent 的文件不会立刻推：先读好、登记虚拟路径、存进队列，等 JS 调 `app.ready` 再逐条 `openExternal`。

## 7. 返回键

1. API 33+（含 Android 16 预测性返回）注册 `OnBackInvokedDispatcher` callback；API < 33 用 `onBackPressed`。
2. 页面还没 ready（JS 还没注册回调）→ 直接 finish。
3. 否则推 `back` 事件并起 800ms 定时器；JS 调 `app.backResult`：
   - `handled=true`：取消定时器，什么都不做（JS 已关抽屉/处理未保存）；
   - `handled=false`：finish。
   - 超时未回：finish（避免卡死）。
4. 键盘弹出时是 `adjustResize` + IME insets 换 padding，先收键盘再让 JS 处理返回。
5. 例外：`app.choose` / `app.confirmDiscard` 这类**阻塞式原生对话框**一弹出就撤掉 800ms 定时器
   （`suspendBackTimeout()`）。否则“未保存，是否放弃”的对话框会在 0.8 秒后被系统关掉。
   这条流程由 JS 自己收尾：取消 → `backResult({handled:true})`，放弃 → `forceClose`。

## 8. AI 助手

- `checkBaseUrl`：只允许 `https://`，`http://` 仅限 `localhost` / `127.0.0.1` / `[::1]`（本机模型服务）。
- `endpoint`：去掉结尾 `/`，已以 `/chat/completions` 结尾就不再拼。
- 请求体：`{model, messages, stream:true, max_tokens?(test:8)}`；`Authorization: Bearer <key>`。
- 流式：逐行读，只处理 `data:` 前缀，`[DONE]` 结束；`choices[0].delta.content` 累加并每段推 `ai.event delta`；
  服务端忽略 `stream` 返回普通 JSON 时，取 `choices[0].message.content` 一次性推完。
- 60 秒没有任何数据（`setReadTimeout`）→ 错误文案 `No answer for 60 seconds`（与桌面版一致）。
- 错误文本里的 API key 全部替换成 `***`；HTTP 错误优先取 `{"error":{"message":…}}`，截断 500 字符。
- 设置持久化在 SharedPreferences `mcsim`：`ai.settings`（JSON）+ `ai.key`（Base64）。
  `canEncrypt` 返回 `true` 但**只是 app 私有目录的 Base64，不是 Keystore 硬件加密**（契约允许如此，见第 12 节）。
- 明文 http 只对本机放行：`res/xml/network_security_config.xml` 里 `base-config cleartextTrafficPermitted=false`，
  单独给 `localhost` / `127.0.0.1` 开 `domain-config`。
- **预检失败用 `ok=false`（reject）返回**（未开启助手 / 没 model 或 key / baseUrl 非法 / 消息不合法 /
  正在别的请求）。原因：JS shim 的 `aiChat` 只在 catch 分支里把错误变成 `{error}`，若用 `ok=true` 回
  `{error}` 会被当成“已开始”，助手面板就会一直等 `ai.event`。流式阶段的失败仍走 `ai.event type=error`。

## 9. 界面 / 沉浸式

- `Theme.MCSim` 继承 framework 的 `Theme.Material.NoActionBar`，无 AppCompat / Material Components 依赖；
  背景 `#1e1e1e`，状态栏/导航栏透明，`values-v29` 里额外关掉 `forceDarkAllowed`。
- edge-to-edge 在 `setContentView()` **之后**做（`setDecorFitsSystemWindows(false)` + DecorView 的
  `getWindowInsetsController()`；见第 14 节的崩溃教训）。
- WebView 里拿不到 CSS `env(safe-area-inset-*)`，所以安全区用**根布局 padding** 处理：
  左右/顶部取 systemBars 与 displayCutout 的较大值，底部取 `max(systemBars, ime, cutout)`。
- WebView 设置：JS 开、DOM storage 开、`allowFileAccess=false`、`allowContentAccess=false`、禁止缩放、
  `textZoom=100`（不跟系统字号变形）、`mixedContent=never`、深色背景 `#1e1e1e` 防白屏、无滚动条/无 overscroll。
- `app.keepAwake` 控制 `FLAG_KEEP_SCREEN_ON`（不默认常亮）。
- 站内 URL（`https://appassets.androidplatform.net`）留在 WebView；`http(s)` 外链交给系统浏览器；
  `file:`/`javascript:`/`data:` 一律拦截；`window.open` 不新开窗口。
- **状态栏策略（刻意如此，不是没做 edge-to-edge）**：窗口本身是 edge-to-edge 的（`setDecorFitsSystemWindows(false)`
  + 透明状态栏/导航栏 + 深色 `#1e1e1e` 背景），但**内容用 padding 避开状态栏/导航栏/刘海/键盘**，
  所以视觉上状态栏区域是 `#1e1e1e` 的纯深色条、Web 内容不钻到状态栏后面。
  原因：WebView 里取不到 CSS `env(safe-area-inset-*)`（`viewport-fit=cover` 在 WebView 里也不生效），
  真全屏钻进状态栏会让顶部工具栏被状态栏图标压住。要改成真沉浸式，得先加一条“把 insets 传给 JS”的 RPC
  （或在 `desktop.web.ts` 里读 `window.__mcsimInsets`），属于跨端契约变更，故意没做。

### 语言行为

- **界面（Web）语言跟随系统语言**：模拟器是 en-US ⇒ 应用显示英文界面；中文系统 ⇒ 中文界面。
  （Web 侧由 `src/ui/i18n.ts` / `navigator.language` 决定，不在原生壳里。）
- **原生对话框**（`app.choose`、`app.confirmDiscard`）和应用名走资源：`values/strings.xml` 是中文默认、
  `values-en/strings.xml` 是英文，即也**跟随系统语言**。
- `app.setLanguage` 只把用户偏好存进 SharedPreferences（契约要求），不强制切系统语言、不重建 Activity；
  原生壳没有独立的“应用内语言”实现。因此系统英文 + 应用内切到中文时，Web 界面是中文、原生对话框仍是英文。
  若以后要统一：要么用 `app.setLanguage` 的值 `createConfigurationContext`（只影响原生字符串），
  要么把原生对话框做成 JS 侧对话框。

## 10. 构建

### 一条命令

```powershell
powershell -ExecutionPolicy Bypass -File scripts/android-build.ps1
```

（本机 `pwsh` 不存在，实际是 Windows PowerShell 5.1；脚本保持 5.1 兼容。）

步骤：

1. `npm.cmd run build:android` → `dist-android/`
   （`package.json` 里还没有这个脚本时**跳过并给出 WARN**，继续用 `assets/www/` 里已有资源——首次自检就是靠占位页出包的）
2. `robocopy /MIR dist-android → app/src/main/assets/www/`
3. 从 `design/icon/icon-256.png` 重新生成 `mipmap-{m,h,xh,xxh,xxxh}dpi` 的 `ic_launcher.png`、`ic_launcher_round.png`、
   `ic_launcher_foreground.png`（108dp 画布、前景缩到 66% 进安全区）
4. `gradle --project-dir android --console=plain --warning-mode all --no-daemon assembleDebug`
5. 拷 `app/build/outputs/apk/debug/app-debug.apk` → `build/android/MC命令模拟器-0.5.1-android.apk`
6. 自检：APK 里必须有 `assets/www/index.html`；用 `aapt2 dump badging` 打印 `package/minSdk/targetSdk/label/icon`；
   任何一步失败脚本非 0 退出

可选参数：`-SkipWeb`（不跑 npm 构建）、`-Release`（打 `assembleRelease`，同样 debug 签名）、
`-Clean`（先删 `app/build`、`.gradle`、旧日志，用于验证干净状态构建）、
`-SdkPath` / `-JavaHome` / `-GradleExe`（显式指定工具链）。

产物目录 `build/android/`：

| 文件 | 说明 |
| --- | --- |
| `MC命令模拟器-0.5.1-android.apk` | 可安装 APK（debug 签名） |
| `build.log` | 完整 Gradle 日志 |
| `aapt2-badging.txt` | 完整 badging 输出 |
| `gradle-run.cmd` / `gradle-exit.txt` | 构建脚本内部的 Gradle 包装器（见下） |

### 工具链

| 项 | 值 |
| --- | --- |
| JDK | `C:\Program Files\Java\jdk-21.0.9`（脚本设 `JAVA_HOME`，且 `PATH` 优先它；系统默认 java 是 25，不能直接用） |
| Android SDK | `%LOCALAPPDATA%\Android\Sdk`（build-tools 36.1.0、platforms android-36） |
| Gradle | `gradlew.bat`，或 `gradlew.bat`、或 `PATH` 上的 `gradle` |
| AGP | 8.13.2（`google()` + `mavenCentral()`，无镜像；首次构建联网下载依赖） |

用 Android Studio 打开 `android/` 也行（wrapper 已生成，distributionUrl 指向 Gradle 8.13；首次用 wrapper 会联网下载发行包）。

### 构建脚本里两个 Windows 坑（改动前务必知道）

1. **项目路径非 ASCII**（`非 ASCII 路径`）：AGP 默认直接报错拒绝构建。已在 `gradle.properties` 加
   `android.overridePathCheck=true`（构建日志里会有 1 条 experimental WARNING，无害）。
2. **Gradle daemon 会占住父进程的 stdout 管道**，导致 `powershell -File android-build.ps1 | ...` 永远不返回。
   脚本因此用 `--no-daemon`，并且通过一个 ASCII 的 `build\android\gradle-run.cmd` 把输出重定向到文件、
   用 `call` 调 `gradle.bat`（不 `call` 的话 cmd 会把包装器替换掉，退出码拿不到）。
3. `scripts/android-build.ps1` 必须保存成 **UTF-8 with BOM**：Windows PowerShell 5.1 读无 BOM 的 UTF-8 会按
   GBK 解析，`MC命令模拟器-0.5.1-android.apk` 这种中文字面量会变成非法路径。改脚本后请确认首字节是
   `EF BB BF`（`[IO.File]::ReadAllBytes` 检查，或用编辑器存成“UTF-8 with BOM”）。

## 11. 自检结果（本机，2026-11-27，构建后）

构建：`powershell -ExecutionPolicy Bypass -File scripts/android-build.ps1 -Clean` 从干净状态跑通，
`BUILD SUCCESSFUL`（35 tasks）；日志里**没有 error**，warning 只有：

```
WARNING: The option setting 'android.overridePathCheck=true' is experimental.
Note: …MainActivity.java uses or overrides a deprecated API.   # onBackPressed / shouldOverrideUrlLoading(String)，API<33 兼容需要
```

APK：`build/android/MC命令模拟器-0.5.1-android.apk`，2,664,715 字节（2.54 MB），
SHA-256 `64096859ED88CBDA15E4514F76E9446BF9A600CD500A61AEA3C2DE255465DADE`，
签名证书 `CN=Android Debug`（`apksigner verify --print-certs`）。

`aapt2 dump badging` 关键行：

```
package: name='com.guantou.mcsim' versionCode='400' versionName='0.5.1' compileSdkVersion='36' compileSdkVersionCodename='16'
minSdkVersion:'24'
targetSdkVersion:'36'
uses-permission: name='android.permission.INTERNET'
uses-permission: name='android.permission.ACCESS_NETWORK_STATE'
application-label:'MC 命令模拟器'
application-label-en:'MC Command Simulator'
application-icon-160:'res/mipmap-anydpi-v26/ic_launcher.xml'   （240/320/480/640/65534 同）
application: label='MC 命令模拟器' icon='res/mipmap-anydpi-v26/ic_launcher.xml'
launchable-activity: name='com.guantou.mcsim.MainActivity'  label='' icon=''
```

APK 内 Web 资源（共 6 个，`aapt2` 之外的 zip 列表核对）：

```
assets/www/index.html                              727
assets/www/assets/index-C1go4K7B.js            989,846
assets/www/assets/index.web-B9vRkWoK.js          6,198
assets/www/assets/index-CyDFxK3J.css            15,520
assets/www/assets/lint.worker-DpfFM9v5.js       15,816
assets/www/assets/brotli_wasm_bg-NfWIZley.wasm 1,056,860
```

装机验证由队长侧用 `scripts/android-verify.ps1`（装 + 起 + 截图 + 抓 logcat）完成，
截图在 `docs/android/screenshots/`；本文件只覆盖安卓侧的静态自检（badging / APK 内容 / 签名）。

## 12. 已知限制 / 与桌面版的差异

1. **`file.open` 的 `filters` 参数被忽略**：自定义扩展名（`.mcsim` 等）没有可靠 MIME 映射，SAF 里统一用
   `*/*` 让用户自己选。桌面版能按扩展名过滤。
2. **文件关联按扩展名只对 `file:`/部分 `content:` 生效**：很多文档提供方（Downloads、Google Files）给的是
   `content://…/document/123`，路径里没有文件名，扩展名规则匹配不到；MIME 规则（`text/plain` 等）能兜住
   一部分，但 `.bdx`/`.mcstructure` 常被报成 `application/octet-stream`。所以：
   - 文本类（`.mcsim`/`.mcchat`/`.txt`）多数文件管理器能“用 MC 命令模拟器打开”；
   - 二进制结构体建议**在 app 内**用“导入结构”打开，或从别的应用分享 → 我们收到的是文本，二进制会被当文本解码
     （与桌面版 `file:launch` 的 `readText` 行为一致，也不会崩）。
   - Android intent-filter 不支持字面量 `scheme="*"`，只有 `content:`/`file:` 被声明。
3. **另存为的文件名以 provider 返回的真实名字为准**：`ACTION_CREATE_DOCUMENT` 的 MIME 用
   `application/octet-stream`（`.txt` 用 `text/plain`、`.json` 用 `application/json`，扩展名本来就匹配）。
   原因：DocumentsUI 只在“标题扩展名对应的 MIME 与请求 MIME 不一致”时追加扩展名，而
   `application/octet-stream` 在它那里等于“任意扩展名都接受”。**之前用 `text/plain` 会把
   `Untitled-1.mcsim` 存成 `Untitled-1.mcsim.txt`（已修，构建 2026-11-27 之后）**。
   保存成功后原生用 `OpenableColumns.DISPLAY_NAME` 读回**真实文件名**做虚拟路径，所以标签页名字 = 磁盘名字；
   第三方文件管理器自己实现的 picker 若仍改名，以它返回的名字为准（UI 显示真实名）。
4. **AI 的 key 不是硬件加密**：`ai.key` 只是 app 私有目录里的 Base64，`canEncrypt:true` 是契约要求的口径；
   拿到 root 的设备上可读。桌面版用 Electron `safeStorage`，安卓侧没有等价实现。
5. **AI 没有真正的 idle 计时器**：用 `HttpURLConnection.setReadTimeout(60s)` 近似“60 秒无响应即失败”，
   服务端如果一直每 59 秒发一个心跳字节则不会超时（桌面版是 chunk 级 idle 重置）。
6. **单实例 / 单文档上下文**：`launchMode=singleTask`，再从文件管理器打开第二个文件走 `onNewIntent` →
   JS 按 `openExternal` 决定开新标签还是替换；没有多窗口/多实例。
7. **进程死亡会丢未保存内容**：`configChanges` 覆盖旋转/分屏/字体变化（不重建 Activity），但系统杀进程后
   Activity 重建只恢复 WebView 状态，文档内容是 JS 内存里的，随进程消失（与桌面版关掉即丢一致）。
8. **渲染进程崩溃 = 关闭壳**：`onRenderProcessGone` 里 `finish()` 并打 `MCSim` 日志，不自动重建 WebView。
9. 单文件读取上限 64 MB（整份进内存，Base64 再 ×1.34）；超大 `.mcstructure` 建议先在桌面端裁切。
10. `<input type="file">` 没有实现 `onShowFileChooser`：所有文件交互都必须走 `MCSimNative` 的 SAF 方法
    （契约如此设计，Web 端也不该用原生 file input）。
11. 应用标签只提供中/英两套文案；其他系统语言会回落到默认（中文）标签，`en*` 用英文。
12. 目录导出按扩展名猜 MIME 调 `createFile`，因此 `DocumentFile` 可能给文件补扩展名（同上第 3 条）。

## 13. 常见改动点

- **加一个 RPC 方法**：`Bridge.handle()` 的 `switch` 里加 case（返回用 `result(id, obj(...))`，
  可空用 `result(id, null)`，失败用 `fail(id, msg)`）→ 同步更新 `docs/android/architecture.md` §2.2 →
  Web 侧 `desktop.web.ts` 加同名方法。两边必须同时改，契约是唯一来源。
- **改 SAF 行为**：`launchOpen` / `launchCreate` / `launchCreateBytes` / `launchExportFolder`（都是
  `ACTION_*` intent + `startForResult`，回调统一在 `Bridge.onActivityResult` 按 `Pending.kind` 分流）。
- **改 WebView 设置**：`MainActivity.setupWebView()`。
- **改图标**：只改 `design/icon/icon-256.png`，构建脚本会自动重新生成所有密度（自适应图标的前景/背景在
  `res/mipmap-anydpi-v26/ic_launcher.xml` + `res/values/colors.xml` 的 `ic_launcher_background`）。
- **升版本**：`app/build.gradle` 的 `versionName`/`versionCode`，同时改
  `scripts/android-build.ps1` 顶部的 `$VersionName`（决定输出文件名）。
- **改原生对话框文案**：`res/values/strings.xml`（中文默认）/ `res/values-en/strings.xml`。

## 14. 排障笔记（踩过的坑）

| 现象 | 原因 / 处理 |
| --- | --- |
| 首启即崩：`NullPointerException … DecorView.getWindowInsetsController() … PhoneWindow.getInsetsController()` | `Window.getInsetsController()` 在 `setContentView()` 之前调用时 DecorView 还不存在。**规则：需要 DecorView 的调用（`getInsetsController`、`setDecorFitsSystemWindows`、`systemUiVisibility`）一律放到 `setContentView()` 之后**；本壳已把 `applyEdgeToEdge()` 挪后并使用 `decor.getWindowInsetsController()` + 判空。`onCreate` 有 `try/catch` 打 `Log.e("MCSim","startup failed", t)` |
| logcat: `Uncaught TypeError: window.__mcsimNativeEvent is not a function` | 原生在 JS 事件钩子装好（`app.ready`）之前推事件。已改为“ready 前进队列、ready 后按序 flush + `typeof` 兜底”（§2）；`lifecycle` 在 ready 前直接丢弃 |
| 另存为得到 `xxx.mcsim.txt` | `ACTION_CREATE_DOCUMENT` 的 MIME 用了 `text/plain`，DocumentsUI 按 MIME 补扩展名。改用 `application/octet-stream`（`.txt`/`.json` 除外）并读回真实文件名（§12.3） |
| 白屏但无崩溃 | `adb logcat -s MCSim`：应能看到 `page finished: https://appassets.androidplatform.net/assets/www/index.html`。看不到/报错误 = Web 资源没打进 APK（`unzip -l` 查 `assets/www/index.html`），用 `-SkipWeb` 构建时尤其容易踩 |
| Gradle 报 “project path contains non-ASCII characters” | 已在 `gradle.properties` 打开 `android.overridePathCheck=true` |
| `powershell -File scripts/android-build.ps1` 跑完不返回 | Gradle daemon 占住 stdout 管道；脚本已用 `--no-daemon` + 文件重定向包装器规避，别改回管道捕获 |
| 构建脚本里中文路径变成乱码 / `Copy-Item: Illegal characters in path` | `scripts/android-build.ps1` 丢了 UTF-8 BOM；PS 5.1 会按 GBK 读。存回 “UTF-8 with BOM” |
| 装到设备后 AI 报网络错误 | 检查设置里的 baseUrl 必须是 https（本机模型才允许 http localhost）；`network_security_config.xml` 只放行 localhost |
| 返回键没反应 | API 33+ 走 `OnBackInvokedDispatcher`；如果改过 manifest 的 `enableOnBackInvokedCallback` 或换启动方式（如从通知/快捷方式），确认 Activity 是 `singleTask` 且 JS 已调 `app.ready`（未 ready 时直接 finish 是设计行为） |
