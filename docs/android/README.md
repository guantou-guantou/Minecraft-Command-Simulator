# MC 命令模拟器 · 安卓版

> **0.5.1-android（自适应版）**：修复换手机/横屏/平板时布局错位——横屏自动切左侧竖栏，小屏自动进入紧凑条，平板按竖/横分别用单栏或三栏。详见「屏幕自适应」。

《我的世界》基岩版（网易中国版）指令的离线模拟器 —— 安卓版。
桌面版是 `guantou-guantou/Minecraft-Command-Simulator`（TypeScript 引擎 + React + Electron），
安卓版把**同一套引擎和界面**放进原生壳里跑，不是重写、不是套壳浏览器，离线可用。

| | |
| --- | --- |
| 安装包 | `build/MC命令模拟器-0.5.1-android.apk`（约 2.2 MB） |
| 应用 ID | `com.guantou.mcsim` |
| 版本 | 0.5.1（versionCode 501） |
| 系统要求 | Android 7.0+（minSdk 24），targetSdk 36，WebView 内核需较新（Chrome 90+） |
| 架构 | 原生壳（Java）+ WebView 承载现有 React/CodeMirror 界面，核心引擎不修改 |
| 需要网络吗 | 不需要；只有 AI 助手要联网 |

## 安装

1. 把 APK 传到手机（微信文件传输助手 / 数据线 / 网盘都行）。
2. 点开安装，允许“安装未知应用”（首次会提示）。
3. 桌面图标是命令方块图标，名字「MC 命令模拟器」。

## 手机上的操作

- **首屏自带一份示例脚本**，点「运行一次」马上能看到执行记录；切到底部「世界」看方块和实体。
- **底部五档导航**：脚本 / 日志 / 世界 / 面板 / 终端。桌面版的三栏布局在手机上换成一次一档，
  所有档位都保持挂载，切来切去不会丢滚动位置和撤销历史。
- **顶部工具栏**可以左右滑，所有桌面版功能都在（含文件、导出、插件面板、AI）。
- 运行 / 播放 / 单步 / 重置 在工具栏下方单独一条「手机操作条」上，一眼能找到；
  点运行后会自动跳到「日志」档。
- **面板档**里有 nx tree / 粒子 / 链视图 Chains / 性能 Profile / FMBE / 记分板 / 结构 / 测试 / AI，全屏抽屉显示，`‹` 返回列表、`×` 关闭。
- **文件**：Open / Save / Save As 走安卓系统的文件选择器（SAF），可以保存到「下载」或任意目录；
  保存成 `.mcsim` 会保持扩展名，方便下次直接点开。
- **会话恢复**：没保存的脚本在应用被系统回收后仍会恢复（按 400ms 防抖写本地存储）。
- **返回键**：先关全屏面板抽屉；有未保存内容时弹「放弃/取消」；否则退出应用。
- **语言**：跟随系统语言（中文系统=中文界面），右上角下拉可随时切中/英。
- **文件关联**：支持从文件管理器用本应用打开 `.mcsim` / `.txt` / `.mcstructure` / `.bdx` / `.mcchat`。

## 屏幕自适应

界面按"屏形"自动切换，不是固定按某一个分辨率做的：

| 屏形 | 布局 |
| --- | --- |
| 普通手机竖屏（约 360–480dp 宽） | 单栏 + 底部五档导航 |
| 小屏 / 16:9 手机 / 很矮的窗口（高度 < 640dp） | 单栏 + 自动进入**紧凑条**：工具栏、导航、操作行都缩矮，编辑器多留 ~80dp |
| 手机横屏（高度 < 520dp 或触屏宽度 < 1100dp） | **底部导航变左侧竖栏**，顶部三条压缩成一行，编辑器占满剩余高度（以前横屏会掉回桌面三栏，编辑器高度变 0，就是这个 bug） |
| 平板竖屏（触屏，宽 ≤ 1100dp） | 单栏 + 底部导航（比手机更宽，编辑器更高） |
| 平板横屏 / 桌面（宽 > 1100dp 且够高） | 桌面三栏布局（分栏、底部终端），和 Electron 版一致 |

判定逻辑在 `src/ui/mobile.ts`（`MOBILE_QUERY` / `SHORT_QUERY` / `LANDSCAPE_QUERY`），
样式在 `src/ui/mobile.css` + `src/ui/mobile-adapt.css`（全部限定在 `html.mobile/.short/.land` 下，
桌面版一行都不受影响）。旋转屏幕、改系统显示大小/分辨率都会实时跟着变。

已实测通过的屏形（模拟器 `wm size`/`wm density` 切换）：
`1080×2400@420`（标准）、`1080×1920@420`（16:9）、`720×1280@320`（小屏）、`1080×2400@560`（大字体密度）、
`2400×1080@420`（横屏）、`2000×1200@320`（平板横屏）、`1600×2560@320`（平板竖屏）、`2560×1600@320`（桌面三栏）。

## 功能对照

| 功能 | 安卓版 | 说明 |
| --- | --- | --- |
| 脚本编辑（高亮/补全/提示/诊断） | ✅ | CodeMirror 6，触摸优化，字号 14–15px |
| 指令模拟、命令链、命令方块 | ✅ | 与桌面版同一引擎（含 0.5.1 的 while 循环、ride/event、单步调试） |
| 世界面板 / 执行日志 / 聊天终端 | ✅ | 手机上是独立档位 |
| 粒子面板（含 3D 画布） | ✅ | 支持触摸旋转/缩放 |
| 链视图 Chains（0.5.1 新面板） | ✅ | 命令方块走线/朝向/执行顺序高亮，触摸拖动平移 |
| 性能 Profile（0.5.1 新面板） | ✅ | 每条链/每行的耗时与执行次数 |
| nx tree、FMBE、记分板、测试块 | ✅ | 全屏抽屉 |
| 导入/导出 `.mcstructure` | ✅ | 原始字节，SAF 读写 |
| 导入/导出 BDX（`.bdx`） | ✅ | JS 侧 `brotli-wasm` 解压/压缩（quality 6），和桌面版 `BD@`+brotli 一致 |
| 导出指令 / 清单文本 | ✅ | 走系统保存对话框 |
| 导出函数文件夹 | ✅ | SAF 目录树递归建目录 |
| 结构转脚本、实体转命令 | ✅ | 同桌面版 |
| AI 助手 | ✅（需自备 OpenAI 兼容 API） | 原生 HTTP 流式，key 存应用私有存储；无 key 时明确报错。**不支持 ACP 代理**（安卓壳不跑子进程） |
| 最近文件、窗口菜单 | ❌ | 桌面 Electron 专属 |
| 拖拽分栏 | ❌（触屏单栏） | 触屏一律单栏 + 档位导航；宽 >1100dp 且够高时才回到桌面三栏 |

## 自己构建

前置：Node 20+、JDK 21、Android SDK（platform 36 / build-tools 36）、Gradle 8.13。

```powershell
cd Minecraft-Command-Simulator
npm.cmd install
npm.cmd run build:android        # 构建 WebView 用的 dist-android
powershell -ExecutionPolicy Bypass -File scripts\android-build.ps1
# 产物: build\android\MC命令模拟器-0.5.1-android.apk
```

也可以直接用 Android Studio 打开 `app/`（仓库根目录的 Gradle 工程） 目录构建（Gradle 工程完整，含 wrapper）。

## 目录

```
                     Gradle 工程（Java 原生壳）
  app/src/main/java/com/guantou/mcsim/
    MainActivity.java        WebView + WebViewAssetLoader + 边缘/返回键
    Bridge.java              @JavascriptInterface 的 RPC、SAF、AI、事件队列
    Vfs.java                 虚拟路径 ↔ content:// Uri 映射（SharedPreferences）
    AiClient.java            OpenAI 兼容 SSE 流式请求
  app/src/main/assets/www/   构建时从 dist- 复制进来的 Web 资源
src/ui/desktop.web.ts        window.desktop 的安卓/浏览器实现（RPC 客户端）
src/ui/mobile.ts             窄屏判定、五档定义、返回键事件
src/ui/MobileNav.tsx         底部导航 + 手机操作条
src/ui/mobile.css            全部手机样式（只在 html.mobile 下生效）
src/ui/session.ts            首屏示例脚本 + 会话恢复
src/ui/firstRun.ts           示例脚本来源
docs/android/architecture.md 跨端契约（RPC 方法表、事件、虚拟路径）
docs/android/native.md       原生壳实现细节与排障记录
docs/android/web.md          Web 侧改造细节
```

## 已知限制

- **原生对话框跟随系统语言**：应用内切到中文、系统是英文时，“放弃未保存内容”等原生弹窗仍是英文。
- **BDX / AI / 文件夹导出**在模拟器上做了代码级与部分实机验证，未在真机 + 真实 API key 下逐一走通（详见 `native.md`）。
- 大结构（几万方块）导入导出在手机内存上比桌面更紧，建议分块处理。
- 无 Root 权限时只能通过 SAF 访问文件，不能直接扫描全盘 `.mcsim` 列表。

## 许可

引擎与界面来自上游 MIT 项目；安卓壳同样以 MIT 发布。
