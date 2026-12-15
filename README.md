# MC Command Simulator

《我的世界》基岩版（网易中国版）指令作品的开发工具链：用脚本描述场景和命令方块链，离线检查、测试和预览，导出为命令、结构或 BDX，并可选地直接导入你自己的租赁服或联机大厅房间。使用 TypeScript 引擎、React 界面和 Electron 桌面外壳，另有命令行和 VS Code 扩展。

## 功能

按一个作品从头做到尾的顺序：

**写**
- 多文件项目支持 `mcsim.json`、顶层 `include`、共享模拟世界和跨文件定位。在欢迎页打开 [竞技场示例目录](examples/arena)，也可用 `node src/cli.ts test examples/arena --jobs 2` 验证
- 自带脚本语言（`.mcsim`）：声明实体、方块、命令方块链，用 `fill(...)`、`block(..., nbt=...)`、`cb(first_tick=...)` 等语法搭建场景；`dm=` 可以把声明放进指定维度（含网易版 `dm3` 到 `dm20`）
- 基于 CodeMirror 6 的编辑器：语法高亮、补全、悬停提示、签名提示、`\` 续行、括号和引号自动闭合；粘贴一批缺少 `/` 的指令时提示并一键补全
- `while` 循环、`if:` / `run:` 断链、`function` 块
- AI 助手：通过 OpenAI 格式接口或 ACP 协议的 agent 帮你写脚本
- VS Code 扩展：语法高亮、诊断、补全、悬停、运行脚本和测试，见下文

**构建**

在桌面「交付 → 构建」或用 `node src/cli.ts build examples/arena` 从相同的磁盘源码构建。示例会先跑测试，再输出命令、清单、函数、BDX 与 mcstructure。配置与输出规则见 [语法教学](docs/语法教学.md#项目文件树与构建)。

**验**
- 桌面调试支持在编辑器或三维命令链设置断点。F9 切换断点，F8 启动或继续，F10 单步。可在检查器监视计分板、实体标签和方块
- 指令引擎：选择器、`execute`（含按维度的坐标换算）、记分板、骑乘（`ride`）、FMBE / Molang 等；每条指令标明支持程度（完整模拟、检查并记录、仅检查语法）；方块和实体分维度存放
- `test` 测试块：为脚本编写断言并批量运行
- 单步执行和性能剖析：逐个命令方块执行，按行统计执行次数、失败次数和耗时
- 命令行模式：不开界面也能检查、运行、测试和导出脚本，退出码可以接到自动化流程里

**看**
- 视图面板：**命令链**页签把命令方块画成可转动、缩放的立体图（WebGL），标出链的走向和上一刻执行过的方块；**场景**页签把整个世界（方块、实体）按资源包的贴图和模型画成三维图，可点选查看；两者都能切换维度。**需要你自己提供基岩版资源包，程序不带任何游戏贴图**，见下文“资源包”
- FMBE / SDBE 面板：按资源包里的动画算出姿态并预览显示方块和物品
- 粒子面板：多视图同时显示，各视图独立控制，支持最大化网格模式

**产出**
- 导出指令、方块清单和 `.mcfunction`；导出 `.mcstructure` 和 BDX（可选维度）；结构转脚本，实体转命令方块链

**部署（可选）**
- 导入到游戏：登录你自己的网易账号，在导入前预览 BDX 或 MCStructure，将结构导入自己的租赁服或联机大厅房间，见下文“导入到游戏”

## 文档

安装包里自带教程,不需要联网:软件的 **帮助** 菜单(快捷键 `F1`)可以直接打开 **语法教学**、**AI 提示词** 和 **示例脚本**。下面是仓库里的原文:

- [语法教学](docs/语法教学.md)：从入门到命令参考的完整教程
- [游戏内验证清单](docs/游戏内验证清单.md):还没有在游戏里核对的行为,以及怎么测
- [路线图](docs/路线图.md):下一版和更远的计划
- [示例脚本](examples/demo.mcsim)

## 安装使用

到 [Releases](../../releases) 页面下载：

- `MC Command Simulator Setup x.y.z.exe`：安装版
- `MC Command Simulator x.y.z.exe`：便携版，无需安装
- zip：解压后直接运行，不用每次启动都解压到临时文件夹

**桌面版**目前只提供 Windows 版本。

**安卓版**由朋友另外构建,发布在同一个 Releases 页面里,标签以 `Android-v` 开头(`Android-v0.5.1` 的 `MC-Command-Simulator-0.5.1-android.apk`,以及更早的 `Android-v0.4.0`),用法见 [docs/android/README.md](docs/android/README.md)。它不是本仓库的构建流程产出的,版本停在桌面版 0.5.x:没有场景视图和资源包预览、导入到游戏、多维度这些后来的功能。

## VS Code 扩展

`vscode/` 目录是 `.mcsim` 的 VS Code 扩展，直接复用模拟器自己的解析器和检查，所以不会和应用的结论不一致：

- 语法高亮（扩展自带深色和浅色两套配色）
- 诊断、补全、悬停、签名提示、格式化、大纲、跳转到 `function` 和链的定义
- `Cmd/Ctrl+Alt+R` 运行脚本，日志写到输出面板，每行写成 `line 行号` 并且可以点击跳转
- Run / 前进 / 单步 / 激活 / 重置共用同一个模拟世界，状态栏显示当前刻
- 侧边栏：链列表（复选框选择要运行的链）、世界状态（计分板、实体）、性能剖析
- 断点调试：在命令方块所在的行设断点，继续、单步跳过，看变量和计分板，在调试控制台里执行命令
- 导出命令、方块清单和 `.mcfunction` 文件;导入 `.mcstructure` / `.bdx` 转成脚本,把场景导出成 `.mcstructure` / `.bdx`
- `Shift+Enter` 续行，`Cmd/Ctrl+/` 整条多行命令一起注释
- `test` 块出现在测试视图里，可以直接运行

还没有的：视图面板（命令链图和场景）、粒子、FMBE 面板、性能剖析、结构库。目前没有发布到扩展市场，从源码构建：

```bash
cd vscode
npm ci --ignore-scripts
npm run package        # 生成 mcsim-vscode-x.y.z.vsix
code --install-extension mcsim-vscode-x.y.z.vsix
```

## 资源包

场景视图和 FMBE 的资源包预览需要一个**基岩版资源包文件夹**，程序**不带、也不分发**任何游戏贴图或模型：它们的版权归 Mojang（官方样本仓库的许可文件写着 "(c) Mojang AB. All rights reserved"，下载即同意 Minecraft 最终用户许可协议），本项目的 MIT 许可证只覆盖本项目自己的代码，不包括资源包。程序只在你的电脑上、运行时从你选的文件夹读取文件来画图，不会复制、修改或上传。

最省事的来源是 Mojang 公开的 [bedrock-samples](https://github.com/Mojang/bedrock-samples) 里的 `resource_pack` 文件夹（只下载它：`git clone --depth 1 --filter=blob:none --sparse <仓库地址>`，再 `git sparse-checkout set resource_pack`）。在场景页签或 FMBE 面板点“选择文件夹...”即可。我们用它的 1.26.60 版测试过；网易版自己的资源包是否一致没有核对。没有资源包时，命令链模式和原来的 FMBE 预览照常可用，只有场景视图不能用。详见语法教学 9.6。

## 导入到游戏（可选，风险自负）

模拟器可以只当模拟器用。如果你还想把搭好的结构直接盖进**自己的**网易版租赁服或联机大厅房间，导入面板提供这个功能：它用你给的账号登录，以机器人的身份进服，然后通过服务端的指令通道把方块放下来。

**导入面板默认是关闭的**：第一次打开要读完面板里的七条风险说明并确认，之后才能保存账号、登录和导入。说明改过版本后会再确认一次，面板里随时可以关闭它。

**它做的事**：登录 → 进服 → 等待管理员权限 → 传送到导入区 → 按结构文件下发 `fill`/`setblock`，命令方块的内容另外单独写。

**支持两种场景**，在面板的「场景」里选，或者直接填一个号让它自己判断：

| 场景 | 填什么 | 说明 |
|---|---|---|
| 租赁服 | **4-8 位服务器号** | 内部 server_id 由服号自动检索，不用手填 |
| 联机大厅 | **19 位房间 id** | 扫房间二维码得到的那个（`from: onlineLobby`）；玩家看到的 4-6 位房间号只是别名，进服用不到 |

**账号和凭据**

- 账号、密码/验证码只在本机处理，只发给网易的登录接口。**密码、登录态、设备信息和会话密钥都用系统的安全存储（`safeStorage`，Windows 上是当前 Windows 用户的 DPAPI）加密后放在应用数据目录**；安全存储不可用时程序会直接拒绝保存，不会退化成明文。旧版本留下的明文会话密钥文件会在第一次启动时加密并删除。
- 文件权限 `0600` 只在 macOS 和 Linux 上有效；Windows 上的保护来自 DPAPI，换一个 Windows 用户就解不开。
- **不写入任何日志、不上传、不经过第三方**（默认不会连接任何第三方服务）。界面里也只显示“已保存”，不显示密码本身，渲染进程也拿不到令牌。
- 登录态约一小时过期，过期后需要重新登录一次；短信验证码每登录一次都要一条，这是网易那边的限制。
- 不要把凭据、抓包文件、登录态、设备和密钥文件放进仓库或发给别人。

**风险，请先读完再决定要不要用**

1. **账号风险由你自己承担。** 这是非官方的第三方客户端：它**按官方客户端的方式登录**（包括向网易注册一台属于你这个安装的设备，你的账号会绑定在这台设备上），用脚本驱动账号登录、进服和放方块，**可能违反网易的用户协议**，账号可能被风控、被临时限制或被封禁。开发过程中我们确实遇到过账号被风控要求人工验证，也遇到过一个号被限制登录。**先用不重要的账号、在自己的测试服上试**。
2. **只能用在你有权限的服务器上。** 机器人需要服主给它管理员权限（游戏里 `/op 机器人名`）才能放方块；程序会等待这个授权，超时会停下来并提示。**在没有得到服务器所有者同意的情况下往别人的服里导东西，是滥用**，不要这么做。
3. **对服务器有压力。** 程序按下发速率限流（默认 2400 条指令/秒），但几万个方块的导入仍会占用服务器资源、影响同服玩家。建议先在空服、小范围试，确认没问题再放大。
4. **请先备份目标区域。** 导入器会把普通物品写入对应容器槽位，可能覆盖原有物品。普通 `chest` 中只带 `display.Name` 的物品会通过控制台工作台还原（会给物品留下服务端加上的修复费用等附带字段）；带附魔、头颅、旗帜图案、嵌套容器等其他 NBT 的物品暂不还原。告示牌默认导入双面文字：会导入整个结构，并通过临时工作台放置、写入、clone、再回读普通告示牌文字；标准站立告示牌正反面已实测通过（完整 96×96 测试 36/36 双面一致），其他变体尚未单独验收，见 docs/importer.md。空白面会清空对应文字；需要只导入方块时可在导入面板选择「跳过文字」。重进世界后，可选择原文件、原粘贴坐标和「仅回读已有告示牌」复查。仅回读时机器人会移动，不重建结构。发送计数不能证明内容已保存。
5. **风控熔断，请不要绕过。** 一旦网易返回风控，应用和命令行都会停止，并在 30 分钟内拒绝再次登录和发验证码（命令行和应用共用同一个标记，应用里是用户数据目录下的 `importer-risk-blocked`）。请先在官方客户端上人工完成验证，再在面板里点“解除冷却”；不要为了“多跑几次”去改动它。
6. **设备和登录态是你这台电脑的。** 第一次登录会注册设备并加密保存；不要把这些文件拷给别人或放进云盘，多个人共用同一台设备更容易触发风控。
7. **和官方无关。** 本项目不是 Mojang、Microsoft 或网易的产品，也没有得到它们的认可或支持。Minecraft 是 Mojang Studios 的商标。

**致谢**：联机大厅（Online Lobby）进服链路依据 [@TeaPieyyds](https://github.com/TeaPieyyds) 公布的实测结论实现——19 位房间 id 的来源、`pe-purchase-item` 的端点与 DynamicToken 签名、以及「大厅只认魔法指令通道」这一条，见 `THIRD-PARTY-NOTICES.md`。

**链接密钥**：导入器登录时用到一把 RSA 私钥（ncbuilder 的源码里也有这把钥匙），**程序不分发它，也不会替你下载**。第一次使用时在面板里选一个文件导入：可以是 PEM、base64，或者你自己从 ncbuilder（MIT）下载保存的 `internal/naccount/link.go`，程序会读出里面的 `linkServerPriv` 常量，校验后加密保存。

**许可和来源**：导入器里有一部分按 MIT 许可的开源项目 ncbuilder 的行为改写，逐个文件列在仓库根目录的 `THIRD-PARTY-NOTICES.md`，其中带上了对方的版权声明和许可全文；其余协议部分按公开的基岩版协议文档和我们自己的实测重新实现。

技术细节、协议事实和排障方法见 [docs/importer.md](docs/importer.md)。

## 系统要求

- **桌面版:Windows 10 及以上**(64 位)。不支持 Windows 7、8、8.1:桌面外壳使用的 Electron 版本已不再支持这些系统,在上面无法启动。
- 安装包没有代码签名,首次运行时 Windows SmartScreen 可能会提示"未知发布者",选择"更多信息 → 仍要运行"即可。
- 运行时大约占用 400 MB 内存(4 个进程);可用内存太小的电脑可能启动失败。
- **安卓版:Android 7.0 及以上**(见 [docs/android/README.md](docs/android/README.md))。

## 打不开怎么办

便携版第一次启动要先解压,可能要等十几秒。仍然打不开时,按顺序试:

1. **核对文件**:在命令提示符里运行 `certutil -hashfile "文件名.exe" SHA256`,结果要和 Releases 里的 `SHA256SUMS.txt` 一致,不一致就是下载不完整,请重新下载。
2. **先解压再运行**:压缩包版要先完整解压到一个普通文件夹(比如 `D:\mcsim`),不要在压缩包里直接运行。
3. **看环境变量**:命令提示符里运行 `set ELECTRON_RUN_AS_NODE`。如果显示 `ELECTRON_RUN_AS_NODE=1`,先运行 `set ELECTRON_RUN_AS_NODE=` 再在同一个窗口里启动程序,并到"系统属性 → 环境变量"里删掉它。
4. **从命令提示符启动**:进到程序所在目录,输入 `"MC Command Simulator.exe"`,看窗口里有没有报错,再输入 `echo %errorlevel%` 看返回码。
5. **看安全软件**:临时关掉杀毒软件,或看它的隔离区有没有这个程序;Windows 11 还要看"智能应用控制"是否拦截了没有签名的程序。
6. **看内存**:任务管理器里看可用内存;事件查看器 → Windows 日志 → 系统,有没有"资源耗尽"(Resource-Exhaustion-Detector)的记录。
7. **导出诊断信息**:程序能打开时,菜单"帮助 → 导出诊断信息"生成一个文本文件,里面只有版本、系统、内存、显卡状态和最近的错误,没有脚本、API key 和设置,可以发给开发者。

## 从源码运行

需要 Node.js（能直接运行 TypeScript 的新版本）和 npm。

```bash
npm install
node node_modules/electron/install.js   # npm 默认跳过安装脚本，需手动下载 Electron
npm run desktop                          # 构建界面并启动桌面应用
```

如果从 GitHub 下载 Electron 很慢，可以先设置镜像：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
```

PowerShell 中如果 `npm` 被执行策略拦截，请改用 `npm.cmd`。

在 macOS 或 Linux 上开发和测试没有问题（`npm test`、`npm run desktop`），但不能直接构建 Windows 安装包：用 GitHub Actions 的 **Build Windows installer** 工作流（手动运行，或推送 `v*` 标签），产物在运行页面的 `windows-release` 里。每次推送和 PR 还会自动运行 **CI**（类型检查、测试、VS Code 扩展的冒烟测试）。两项只在 Windows 上成立的测试（路径查找）在其他系统上会失败，这是已知的。

## 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm test` | 运行全部测试 |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm run desktop` | 构建并启动桌面应用 |
| `npm run desktop:dir` | 构建免安装目录到 `release/win-unpacked` |
| `npm run desktop:dist` | 打包安装版和便携版到 `release/` |
| `npm run demo` | 用命令行运行示例脚本 |
| `npm run cli:build` | 生成单文件命令行工具 `dist-cli/mcsim.mjs` |

命令行(适合自动化和让 AI agent 使用,文件名写 `-` 表示从标准输入读脚本):

```bash
node src/cli.ts check  file.mcsim [--json]    # 只检查不运行,输出和编辑器一致的诊断
node src/cli.ts run    file.mcsim [chain...] [--all] [--ticks N] [--command "/cmd"] [--state] [--json]
node src/cli.ts test   file.mcsim [--only a,b] [--json]
node src/cli.ts export file.mcsim [chain...] [--all] [--format commands|manifest]
npm run cli:build                             # 生成单文件 dist-cli/mcsim.mjs,只需要 Node 就能运行
```

退出码:0 一切正常;1 有诊断、指令报错或测试失败;2 用法错误或找不到文件。测试里的 `/指令` 步骤执行失败也算测试失败。旧的 `node src/cli.ts file.mcsim [chain] [--ticks N] [--test]` 写法仍然可用。详见语法教学第 11 章。

## 目录结构

| 目录 | 内容 |
| --- | --- |
| `src/language` | 解析器、语法表、补全、提示、测试块解析 |
| `src/engine` | 世界模型、指令实现、调度器 |
| `src/plugins` | 插件宿主、视图（命令链图和场景）、粒子、FMBE、性能剖析、计分板、nx 树等面板 |
| `src/nbt`、`src/bdx`、`src/convert` | NBT、BDX、结构转换 |
| `src/ai`、`src/acp` | AI 助手：提示词、消息、ACP 客户端 |
| `src/ui` | React 界面与编辑器 |
| `src/cli.ts`、`src/diagnose.ts`、`src/eventlog.ts` | 命令行工具，以及和 VS Code 扩展共用的诊断与日志格式 |
| `vscode` | VS Code 扩展 |
| `electron` | Electron 主进程与预加载脚本 |
| `.github/workflows` | CI 和 Windows 安装包构建 |
| `tests` | 测试用例与夹具 |
| `docs`、`examples`、`design` | 文档、示例、图标源文件 |

## 许可证

[MIT](LICENSE)

## 说明

模拟结果以网易中国版的实际行为为目标。部分行为（如 `/give` 的槽位填充顺序、游戏规则默认值与反馈文本等）来自基岩版的通用知识，尚未在游戏内逐项验证，详见语法教学中的“已验证与未验证行为”。
