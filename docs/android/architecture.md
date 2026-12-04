# 安卓版架构（Android port）— 跨端契约

本文件是安卓版的**唯一契约**。写原生壳和写 Web 端的人必须都按这里来。
上游项目是 TypeScript/React + Electron 桌面应用，核心引擎（`src/language`、`src/engine`、`src/nbt`、`src/bdx`、`src/convert`、`src/export.ts`）与平台无关，
因此安卓版采用**原生壳 + WebView 承载现有渲染层**的方案，并且**不修改核心引擎**。

```
┌────────────────────────────── Android APK ───────────────────────────────┐
│  MainActivity (Java)                                                     │
│   ├─ WebView  ← https://appassets.androidplatform.net/assets/www/…       │
│   │    └─ 现有 React UI + src/ui/desktop.web.ts（浏览器/原生 shim）        │
│   ├─ @JavascriptInterface MCSimNative.invoke(id, method, argsJson)        │
│   │    └─ 回调 window.__mcsimNativeResult(id, ok, payloadJson)           │
│   ├─ 事件 window.__mcsimNativeEvent(name, payloadJson)                    │
│   └─ SAF 文件读写 / 分享 / 文件关联 / AI 流式请求 / 返回键 / 图标         │
└──────────────────────────────────────────────────────────────────────────┘
```

## 1. 约定

- **packageName / applicationId**: `com.guantou.mcsim`
- **应用名**: `MC 命令模拟器`（`platforms` 里同时保留英文 `MC Command Simulator`）
- **versionName**: `0.5.1`（跟随上游 package.json），`versionCode`: 400
- **minSdk 24 / targetSdk 36 / compileSdk 36**，Java 21 编译，AGP 8.13.2 + Gradle 8.13
- Web 资源打包进 `app/src/main/assets/www/`，由 `WebViewAssetLoader` 以
  `https://appassets.androidplatform.net/assets/www/index.html` 提供（必须用这个 https 虚拟源，
  否则 `file://` 下 ES module / worker 会被 CORS 拒绝）。
- 不联网也能用：只有 AI 助手需要网络。

## 2. JS ↔ 原生 RPC（`src/ui/desktop.web.ts` 实现）

### 2.1 注册与回调

原生注入：

```js
window.MCSimNative = { invoke(id, method, argsJson) }   // @JavascriptInterface，字符串参数
```

JS 侧封装（每次调用拿一个自增 `id`）：

```ts
call<T>(method: string, args?: unknown): Promise<T>
// 原生完成后调用：
window.__mcsimNativeResult(id: number, ok: boolean, payloadJson: string)
// 原生主动推事件：
window.__mcsimNativeEvent(name: string, payloadJson: string)
```

- `ok=false` 时 `payloadJson` 是 `{"error":"…"}`，JS 侧 reject 或按各方法约定降级。
- 所有 `payloadJson` 都是 JSON 对象的字符串，**不允许**传裸字符串。
- 原生通过 `evaluateJavascript` 调用上面两个全局函数；调用时必须对 JS 字符串做 JSON 转义
  （用 `JSONObject.quote` 之类，禁止手工拼引号）。
- JS 侧必须在 `window.MCSimNative` 上完成注册后才调用 `app.ready`。

### 2.2 方法表

| method | args | 返回 payload | 说明 |
| --- | --- | --- | --- |
| `app.info` | `{}` | `{version, platform:"android", sdk, model}` | version 用 versionName |
| `app.ready` | `{}` | `{}` | 页面就绪；原生收到后才把启动 Intent 的文件回放给 JS |
| `file.open` | `{filters:["mcsim","txt","mcchat"]}` | `FileResult \| null` | SAF `ACTION_OPEN_DOCUMENT` |
| `file.read` | `{path}` | `FileResult \| null` | 按虚拟路径重读 |
| `file.save` | `{path, content, eol}` | `{path} \| null` | 写回原文件 |
| `file.saveAs` | `{suggestedName, content, eol}` | `{path} \| null` | `ACTION_CREATE_DOCUMENT` |
| `file.exportText` | `{suggestedName, content}` | `{path} \| null` | 导出 txt（导出命令/清单） |
| `structure.import` | `{}` | `{name, base64} \| null` | **只读原始字节 base64，不解压**；kind 由 JS 判断 |
| `structure.export` | `{suggestedName, base64}` | `{path} \| null` | 写原始字节（.mcstructure） |
| `structure.exportBdx` | `{suggestedName, base64}` | `{path} \| null` | 写原始字节（**JS 已压好 BD@+brotli**，原生不复压） |
| `chat.open` | `{}` | `{path, content} \| null` | 打开 .mcchat |
| `chat.saveAs` | `{suggestedName, content}` | `{path} \| null` | 保存 .mcchat |
| `file.exportFolder` | `{files:[{path,content}]}` | `{path} \| null` | `ACTION_OPEN_DOCUMENT_TREE` 建目录结构写文件 |
| `app.choose` | `{message, buttons:[string]}` | `{index:number}` | 原生 AlertDialog（必须由**主线程**弹） |
| `app.confirmDiscard` | `{name}` | `{ok:boolean}` | “未保存，是否放弃” |
| `app.setState` | `{dirty, name}` | `{}` | 原生记录，供返回键/退出确认用 |
| `app.forceClose` | `{}` | `{}` | finish Activity |
| `app.setLanguage` | `{lang}` | `{}` | 记住语言（原生 SharedPreferences） |
| `app.keepAwake` | `{on}` | `{}` | `KEEP_SCREEN_ON` |
| `app.share` | `{name, content}` | `{}` | `ACTION_SEND` 文本分享 |
| `app.backResult` | `{handled:boolean}` | `{}` | 返回键处理结果；`handled=false` 时原生 finish |
| `ai.settings.get` | `{}` | `AiSettings`（`canEncrypt:true`） | 读 SharedPreferences |
| `ai.settings.set` | `AiSettingsChange & {key?:string}` | `{settings}` 或 `{error}` | `key` 省略=保留，`""`=清除 |
| `ai.chat` | `{id, messages, model?, baseUrl?, apiKey?, test?}` | `{started:true}` | 原生 HttpURLConnection 流式请求 |
| `ai.cancel` | `{id}` | `{}` | 取消 |

`FileResult` = `{path, name, content, eol:"lf"|"crlf"}`；`path` 是**虚拟路径**（见 2.3）。

### 2.3 虚拟路径（关键）

Android 拿到的是 `content://` URI，UI 里显示会很难看。约定：

- 原生维护 `虚拟路径 ↔ Uri` 映射（SharedPreferences 持久化 + `takePersistableUriPermission`）。
- 虚拟路径就用文件名本身，例如 `demo.mcsim`；重名时原生追加 ` (2)`、` (3)`。
- JS 只需要把 `path` 原样传回 `file.read/save`，永远不要自己拼真实路径。
- `name` 字段单独给 UI 用（显示名）。

### 2.4 事件（原生 → JS）

| name | payload | 说明 |
| --- | --- | --- |
| `openExternal` | `FileResult` | 从文件管理器/分享打开文件（启动 Intent 或 onNewIntent、`app.ready` 之后回放） |
| `back` | `{}` | 返回键；JS 处理完必须调 `app.backResult`，原生 800ms 内没收到就 finish |
| `ai.event` | `{id, type:"delta"\|"done"\|"error"\|"cancelled", text}` | AI 流式片段 |
| `lifecycle` | `{state:"pause"\|"resume"}` | 可选，暂时不用 |

`back` 的 JS 处理顺序：有全屏抽屉/面板 → 关掉并 `backResult(true)`；任意文档未保存 → 走
`confirmDiscard` 流程后 `forceClose`；否则 `backResult(false)` 让原生 finish。

## 3. Web 端改造（`src/ui`）

1. **`desktop.web.ts`**：在 `main.tsx` 里**第一个 import**（模块副作用），若 `window.desktop` 不存在就装上
   `createWebDesktop()`；有 `window.MCSimNative` 时走原生 RPC，否则退化成纯浏览器实现（下载/上传 + localStorage，
   便于桌面浏览器里调试手机布局）。它实现 `src/ui/desktop.ts` 里的 `DesktopApi` 全部方法。
2. **EOL 处理**：JS 读到文本时归一化成 `\n` 并记住 `eol`；写回时按 `eol` 转回 `\r\n` 再交给原生（原生只做 UTF-8 原样写）。
3. **BDX**：`structure.import` 拿到原始字节后，`BD@` → brotli 解压、`BDZ` → gzip 解压（`DecompressionStream`）、
   其他 → 原样当 `.mcstructure`；`structure.exportBdx` 先用 brotli(quality 6) 压好再拼 `BD@`。
   浏览器里用 `brotli-wasm`（npm），**不能**假设有 node zlib。
4. **AI**：不要用渲染层 fetch（WebView 里 CORS/流式不可靠），全部走原生 `ai.chat` + `ai.event`。
5. **手机布局**：`useMobile()`（`matchMedia('(max-width: 860px)')`）+ `MobileNav` 底部导航
   （脚本/日志/世界/面板/终端），CSS 全部放在新增的 `src/ui/mobile.css`，桌面行为不变。
6. 构建：`vite.android.config.ts` → `dist-`，`base:'./'`，CSP 额外允许
   `script-src 'self' 'wasm-unsafe-eval'`、`connect-src 'self'`（AI 走原生，不需要外网 connect）。

## 4. 原生壳（仓库根目录的 Gradle 工程 + `app/`）

- `MainActivity`：`WebViewAssetLoader` + 全屏沉浸 + 深色 + 键盘 `adjustResize` + `onBackPressed` 转发给 JS。
- 必装：`androidx.webkit:webkit`（AssetLoader）、`androidx.documentfile:documentfile`（目录导出）。
- `@JavascriptInterface` 的 `invoke` 只在主线程排队（`runOnUiThread`），SAF 选择器用
  `startActivityForResult` + `onActivityResult`，pending 表按 requestId 回填。
- 文件关联：`VIEW` intent-filter 支持 `mcsim / mcstructure / bdx / mcchat / txt` 和 `content:`、`file:`；
  `onNewIntent` 也要处理。启动时若带文件，先缓存，等 `app.ready` 再推 `openExternal`。
- 图标：从 `design/icon/icon-256.png` 生成 `mipmap-*`；自适应图标用同底色 + 前景。
- 构建脚本：`scripts/android-build.ps1`，用 `gradlew.bat`（或本机 Gradle 8.13）
  + SDK（`%LOCALAPPDATA%\Android\Sdk`）离线/在线构建 debug APK 与 release（debug 签名）。

## 5. 交付物

- 根目录 Gradle 工程 + `app/`：完整工程（可 Android Studio 打开，`gradlew` 自带）
- `dist-android/` + `app/src/main/assets/www/`：Web 构建产物
- `scripts/android-build.ps1`
- `build/MC命令模拟器-0.5.1-android.apk`（可直接安装）
- `docs/README.md`：玩法、限制、如何自己构建
