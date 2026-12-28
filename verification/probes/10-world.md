# 探测包 10：时间、天气、游戏规则、回执 · 核对清单

脚本：[10-world.mcsim](10-world.mcsim)。对应 `docs/游戏内验证清单.md` 的 4、12、13、14、15、19 项。

> 状态：**2026-12-28 已测，模拟器已按结果修改，有几项要补测**，见后面的「结果」和「补测」。表格里的「模拟器现在」是 2026-12-25（修改之前）跑出来的。

## 导入前

1. **请用一个新建的、没有改过游戏规则的世界**。A 组查的是默认值，旧世界里改过的规则会混进来。其他组在哪里测都行。
2. 粘贴到哪里都能测。建议粘贴到 `-1 0 -1`，这样下面的方块坐标就是游戏里的坐标。
3. 粘贴前先清空旧方块：

```text
/fill -1 0 -1 36 4 28 air
```

4. 站在按钮旁边（平台西侧），自己站得离按钮最近。结构占地 38×29 格。

**会改动的东西**：B、C 组改世界的时间和天气，结束时设成白天、晴天，并把 `dodaylightcycle`、`doweathercycle` 设成 true。D 组把难度设成普通，**清掉最近玩家的出生点和所有状态效果**。

## 怎么测

从北往南 5 个按钮：**A、B、C、D、清理**。按一次后等聊天栏出现「结束」再按下一个，中途不要重复按。每组结束后往上翻，把「开始」到「结束」都截到。

- **A 组第一个按**，而且要在你手动改任何规则之前。在线导入器在导入时可能会关掉指令反馈，结束后把 `sendcommandfeedback` 设成 true，所以用在线导入时这一条不算数；用结构方块放进去就没有这个问题。
- A 组如果只有「开始」「结束」，没有中间的内容，说明 `commandblockoutput` 是 false。请记下来，执行 `/gamerule commandblockoutput true` 后再按一次。
- B 组约 6 秒，C 组约 22 秒。C 组跑的时候不要睡觉，也不要手动改天气。

## A 组：游戏规则默认值

和模拟器相同的不用填。聊天栏里**没有出现**的规则，在网易版里不存在，也请记下。

| 规则 | 模拟器现在 | 游戏里（不同才填） |
|---|---|---|
| commandblockoutput | true | |
| dodaylightcycle | true | |
| doentitydrops | true | |
| dofiretick | true | |
| recipesunlock | true | |
| dolimitedcrafting | false | |
| domobloot | true | |
| domobspawning | true | |
| dotiledrops | true | |
| doweathercycle | true | |
| drowningdamage | true | |
| falldamage | true | |
| firedamage | true | |
| keepinventory | false | |
| mobgriefing | true | |
| pvp | true | |
| showcoordinates | false | |
| showdaysplayed | false | |
| naturalregeneration | true | |
| tntexplodes | true | |
| sendcommandfeedback | true | |
| doinsomnia | true | |
| commandblocksenabled | true | |
| doimmediaterespawn | false | |
| showdeathmessages | true | |
| showtags | true | |
| freezedamage | true | |
| respawnblocksexplode | true | |
| showbordereffect | true | |
| showrecipemessages | true | |
| projectilescanbreakblocks | true | |
| tntexplosiondropdecay | false | |
| maxcommandchainlength | 65535 | |
| randomtickspeed | 1 | |
| functioncommandlimit | 10000 | |
| spawnradius | 10 | |
| playerssleepingpercentage | 100 | |

模拟器的默认值大多来自 Wiki 和通行知识。英文 Wiki 上 `showcoordinates` 是 true、`maxcommandchainlength` 是 65536，和模拟器不同，请特别看这两条。

模拟器不知道的规则，用聊天栏部分的 `/gamerule` 看完整列表。

## B 组：时间

| 编号 | 做法 | 模拟器现在 | 想知道什么 |
|---|---|---|---|
| B00 | 原来的时间（想改回去就记下） | Daytime is 4；Day is 0 | 只是记录原来的时间 |
| B01 | time set day | Set the time to 1000；成功；Daytime is 1000 | 刻数；回执的原文 |
| B02 | time set noon | Set the time to 6000；成功；Daytime is 6000 | 同上 |
| B03 | time set sunset | Set the time to 12000；成功；Daytime is 12000 | 同上 |
| B04 | time set night | Set the time to 13000；成功；Daytime is 13000 | 同上 |
| B05 | time set midnight | Set the time to 18000；成功；Daytime is 18000 | 同上 |
| B06 | time set sunrise | Set the time to 23000；成功；Daytime is 23000 | 同上 |
| B07 | 先加 48000，再 time set 1000：天数会不会归零 | Added 48000 to the time；成功；Day is 2；Set the time to 1000；Day is 2；Daytime is 1000 | 天数归零，还是留在当天 |
| B08 | 14000 时 time set day：会不会跳到第二天 | Set the time to 14000；成功；Day is 2；Set the time to 1000；Day is 2 | 留在当天，还是跳到下一天的早上 |
| B09 | time set 30000（超过一天） | Set the time to 6000；成功；Day is 2；Daytime is 6000 | 取余数，还是直接变成第 1 天 |
| B10 | time add -1000 | Added -1000 to the time；成功；Day is 2；Daytime is 5000 | 能不能往回调；会不会变成负数 |
| B11 | time add 100 会不会改变 gametime | 游戏时间为4；成功；Added 100 to the time；游戏时间为4 | 两个 gametime 应该相同 |
| B12 | 13000 时 daylock true | Set the time to 13000；成功；Daytime is 13000；dodaylightcycle = false | **猜测**：可能同时把时间改成白天。看查询到的是不是 13000 |
| B13 | 过 40 刻，时间有没有走 | Daytime is 13000 | 锁定后应该不变 |
| B14 | daylock false，再过 40 刻 | 成功；Daytime is 13000；dodaylightcycle = true；Daytime is 13040 | 解锁后会不会跳回去 |
| B15 | 13000 时 alwaysday true | Set the time to 13000；成功；Daytime is 13000 | 同 B12 |
| B16 | 13000 时 daylock 不写参数 | Set the time to 13000；成功；Daytime is 13000；dodaylightcycle = false | 不写参数等于 true，还是切换 |

`daytime is`、`Set the time` 等英文是我们自己写的，这一组也顺便收集中文原文。

## C 组：天气

查询用的是 `/weather query`。下面按顺序是每次查询的结果。

| 编号 | 做法 | 模拟器现在 | 想知道什么 |
|---|---|---|---|
| C01 | weather rain 100：刚下、第 10、90、110、150 刻 | Changing to rainy weather；Weather is rain；Weather is rain；Weather is rain；Weather is clear；Weather is clear | **猜测**：单位是刻（英文 Wiki 也写刻）。第 150 刻还在下，就不是刻 |
| C02 | weather rain 5：刚下、第 20、90、110 刻 | Changing to clear weather；Changing to rainy weather；Weather is rain；Weather is clear；Weather is clear；Weather is clear | 第 90 刻还在下、第 110 刻停了，单位就是秒 |
| C03 | weather thunder 40：第 10、60 刻 | Changing to clear weather；Changing to rain and thunder；Weather is thunder；Weather is clear | 雷暴结束后变成晴天还是下雨 |
| C04 | weather clear 40：第 10、60 刻 | Changing to rainy weather；Changing to clear weather；Weather is clear；Weather is clear | 晴天的时间到了会不会下雨 |
| C05 | weather rain 不写时间：第 60 刻 | Changing to rainy weather；Weather is rain | 不写时间：Wiki 说是 300 到 900 秒的随机值，模拟器是一直下 |
| C06 | 在主世界下雨时，execute in nether 查询 | Weather is rain；成功 | 天气是不是每个维度分开 |
| C07 | weather rain 0 | 失败 | Wiki 说 0 等于不写，模拟器报错 |

**猜测**：假设 `weather query` 在设置后立刻变化。如果「刚下」那一次还是晴天、第 10 刻才变，也请照实截图。

## D 组：回执的文字

这一组只看文字，用来补全模拟器的中文输出。「失败」的项请打开那个方块，看「上一个输出」。

| 编号 | 做法 | 模拟器现在 | 想知道什么 | 方块坐标 |
|---|---|---|---|---|
| D01 | 难度，写名字 | Set game difficulty to Normal；成功 |  | 7 1 19 |
| D02 | 难度，写数字 | Set game difficulty to Normal；成功 |  | 10 1 19 |
| D03 | 出生点，不写坐标 | Set 玩家's spawn point to (-1, 1, 0)；成功 |  | 13 1 19 |
| D04 | 出生点，写坐标 | Set 玩家's spawn point to (16, 2, 19)；成功 |  | 16 1 19 |
| D05 | 清除出生点 | Cleared spawn point for 玩家；成功 |  | 19 1 19 |
| D06 | effect 给予 | 成功 |  | 22 1 19 |
| D07 | effect 清除 | 成功 |  | 25 1 19 |
| D08 | 没有效果时再清除 | 失败 | 失败，还是照样成功 | 28 1 19 |
| D09 | 给 0 点经验 | 成功 | 0 点经验有没有回执 | 31 1 19 |
| D10 | 给 0 级经验 | 成功 |  | 35 1 18 |
| D11 | 播放声音 | 成功 |  | 32 1 18 |
| D12 | 停止声音 | 成功 |  | 29 1 18 |
| D13 | 粒子 | 成功 |  | 26 1 18 |
| D14 | title 清除 | 成功 |  | 23 1 18 |
| D15 | titleraw | 成功 |  | 20 1 18 |
| D16 | 添加常加载区域 | 成功 |  | 17 1 18 |
| D17 | 列出常加载区域 | Ticking areas: vp10 (17 1 18 to 17 1 18)；成功 |  | 14 1 18 |
| D18 | 移除常加载区域 | 成功 |  | 11 1 18 |
| D19 | 检测方块，符合 | 成功 |  | 8 1 18 |
| D20 | 比较区域，相同 | 成功 |  | 5 1 18 |
| D21 | 在线玩家列表 | There are 1 players online: 玩家；成功 |  | 2 1 18 |
| D22 | 查询输入权限 | 成功 |  | 0 1 17 |
| D23 | 停止镜头抖动 | 成功 |  | 3 1 17 |
| D24 | 播放动画 | 成功 |  | 6 1 17 |

## 聊天栏部分（手动输入）

把界面切到中文，逐条输入，看文字：

```text
/gamerule
```

```text
/give @s diamond
```

```text
/gamerule pvp false
```

```text
/gamerule pvp true
```

```text
/abcdefg
```

```text
/time set day
```

```text
/weather clear
```

模拟器里：`/give` 是「你已被给予1个钻石」「已将1个钻石给予xxx」，`/gamerule pvp false` 是「游戏规则pvp已更新为false」，`/abcdefg` 是「未知的命令:abcdefg。请检查命令是否存在,以及您是否有权限使用它。」。`/gamerule` 不带规则名还没有实现。

## 填写区

截图能看清的不用抄。

```text
游戏版本：3.10.46.304054
手机还是电脑：手机（iOS）
测试日期：2026-12-28
粘贴到的坐标：-1 0 -1
测试时有没有卡顿：没有
其他想说的：
```

## 结果（2026-12-28）

3.10.46.304054，iOS 手机端，粘贴到 `-1 0 -1`，没有卡顿。模拟器已按下面的结果修改，回归测试是 `tests/verified-pack10.test.ts`。上面表格里的「模拟器现在」是修改之前的。

**A 组**：37 条默认值全部和模拟器相同。命令方块查询游戏规则时，结果只进「上一个输出」，不进聊天栏。

**B 组**

- 具名时间的刻数全部相同。
- 具名时间总是往后走到下一次出现：第 8 天 22218 刻时 `time set day` 到第 9 天。模拟器原来留在当天。
- 写数字是设置**总刻数**，会改天数：`time set 1000` 回到第 0 天，`time set 30000` 是第 1 天的 6000 刻。模拟器原来取余数。
- `time set` 的回执是总刻数（「已将时间设为217000」）。`time add` 可以是负数，不影响 gametime。
- `daylock`、`alwaysday` 锁定时（写 `true` 或不写参数）把时间改到 6000（正午），解锁后从那里继续走。模拟器原来只停住时间。

**C 组**

- 时间的单位是刻。时间到了以后：下雨变雷雨，雷雨变晴天，晴天变雷雨。各只测了一次。看起来是「下雨」和「打雷」两个开关一起翻转。模拟器原来一律变晴天。
- `weather rain 0` 可以执行。在下界查询，结果和主世界相同。
- 命令方块设置天气时，聊天栏没有回执；手动输入时有（「天气已设为晴天」）。

**D 组**：成功和失败全部和模拟器相同（D08 失败）。回执原文都写进了测试；模拟器原来有 15 条没有回执。常加载区域的回执写的是整个区块的范围，高度写 0。

**聊天栏**：`/gamerule` 打印所有规则，超过 600 个字符的部分截断成 `...`。多出一条模拟器没有的 `locatorbar`，默认 true。未知命令的后半句是「以及你对它是否拥有使用权限」。

## 补测

1. 锁定昼夜时，天数会不会变；时间正好相同时，会不会跳到第二天。在聊天栏依次输入，截一张图：

```text
/time set 13000
```

```text
/daylock true
```

```text
/time query day
```

```text
/time set noon
```

```text
/daylock false
```

模拟器：天数是 1，`time set noon` 是 30000。都是猜测。

2. 天气到期后的变化是不是固定的：把 C 组再按两次，每次截图。只要有一次和上面不同，就说明是随机的。
3. 天气的文字：手动输入 `/weather rain`、`/weather thunder`，截图后用 `/weather clear` 恢复。
4. （可选）还没见过的回执，在聊天栏各输入一次：`/effect @s speed infinite`、`/effect @s clear speed`、`/effect @s clear`、`/xp 1L @s`、`/xp -1L @s`、`/stopsound @s random.orb`。第三条应该失败，正好能看到 D08 的报错。

## 图片命名

`10-rules-1.png`、`10-clock-1.png`、`10-weather-1.png`、`10-texts-1.png`、`10-chat-1.png`。打包成 `10-world.zip`，不提交到仓库。

## 这个包测不了的

| 项目 | 原因 |
|---|---|
| `/weather rain` 不写时间时到底下多久 | Wiki 说 5 到 15 分钟，而且每次随机，等一次说明不了问题。C05 只确认它不会马上停 |
| `/setworldspawn` 的回执 | 会改世界出生点，而且查不到原来的位置，没法复原。愿意的话可以在测试世界里手动执行一次 |
