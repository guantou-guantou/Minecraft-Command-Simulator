# 探测包 11：瞬间效果、幼年事件、分散、骑乘和未实现的命令 · 核对清单

脚本：[11-entities.mcsim](11-entities.mcsim)。对应 `docs/游戏内验证清单.md` 的 1、2、3、25、26 项。

> 状态：**第一版，还没有在游戏里测**。「模拟器现在」是 2026-12-25 用脚本在模拟器里跑出来的。

## 导入前

1. **必须粘贴到 `-1 0 -1`**，C 组要比较绝对高度。
2. 粘贴前先清空旧方块：

```text
/fill -1 0 -1 36 12 64 air
```

```text
/fill -1 0 65 36 12 116 air
```

3. **难度不能是和平**，否则僵尸会消失。自己用创造模式，B 组有敌对生物。最好在平坦、周围没有生物的地方测。
4. 站在按钮旁边（平台西侧）。结构占地 38×117 格，超过 64 格，不能导出成 `.mcstructure`，请用在线导入或 `.bdx`。

**会改动的东西**：平台范围内的同类生物会被清掉，包括你自己的。D 组会在平台上长一棵树，结束时清掉。

## 怎么测

从北往南 5 个按钮：**A、B、清理、C、D**（「清理」在中间，清掉 A、B 组的生物；C、D 组自己会清）。按一次后等聊天栏出现「结束」再按下一个，中途不要重复按。每组结束后往上翻，把「开始」到「结束」都截到。

A 组约 15 秒，C 组约 10 秒，D 组约 8 秒。A 组卡顿时请重按一次。

## A 组：瞬间治疗和瞬间伤害

基岩版不能用指令看血量，所以每项用 8 只一样的生物，最后各扣不同的血，数还活着几只，换算成血量。

| 编号 | 情况 | 模拟器现在：还活着 | 换算成血量 | 想知道什么 |
|---|---|---|---|---|
| A01 | 村民 20 点，瞬间伤害 I，1 刻 | 2 个，血量 14 | 12 + 个数 | 瞬间伤害 I 对活物扣 6 |
| A02 | 村民剩 8 点，瞬间治疗 I，1 刻 | 3 个，血量 12 | 9 + 个数 | 瞬间治疗 I 对活物回 4 |
| A03 | 僵尸 20 点，瞬间治疗 I，1 刻 | 4 个，血量 16 | 12 + 个数 | **清单第 3 项**：扣血还是回血，扣多少 |
| A04 | 僵尸剩 8 点，瞬间伤害 I，1 刻 | 5 个，血量 14 | 9 + 个数 | 亡灵被瞬间伤害治疗，回多少 |
| A05 | 村民 20 点，瞬间伤害 II，1 刻 | 3 个，血量 8 | 5 + 个数 | 每级翻倍 |
| A06 | 村民剩 4 点，瞬间治疗 I，3 刻 | 6 个，血量 16 | 大约 4 + 2 × 个数 | 治疗是不是每刻都生效 |
| A07 | 村民 20 点，瞬间伤害 I，20 刻 | 4 个，血量 8 | 大约 0 + 2 × 个数 | **清单第 2 项**：20 刻里扣几次 |
| A08 | 僵尸 20 点，瞬间治疗 I，20 刻 | 6 个，血量 12 | 大约 0 + 2 × 个数 | 同上，对亡灵 |

结果是 0 个或 8 个时，血量在能测的范围以外，请告诉我，我调整数字再测。

| 编号 | 情况 | 模拟器现在 | 说明 |
|---|---|---|---|
| A09 | 直接杀死，到实体消失 | 0 刻 | 对照：死亡动画的时间。A10、A11 要减掉它 |
| A10 | 村民，一直受瞬间伤害 I | 28 刻 | 减去 A09 是第 4 次生效的时间。每 10 刻一次约 30，每刻一次约 3 |
| A11 | 僵尸，一直受瞬间治疗 I | 38 刻 | 同上，按 A03 的扣血量换算 |

**猜测**：村民和僵尸都是 20 点血，`/damage … override` 不受护甲影响，`/effect` 的时间对瞬间效果按刻算。A01 不是 2 个时先怀疑这几条。

## B 组：幼年生物的生成事件

每种生物召唤两只：1 号用模拟器导出 BDX 时写的事件，2 号用另一个事件。生物先被传送进一条矮缝，进得去的打印「幼年」，然后放回围栏，**请飞到围栏上方再看一眼、截图**。看着某只生物时，头顶会显示名字，如 `cow_1`。

模拟器不模拟这些事件，它打印的「幼年」没有意义，不用对比。

| 名字 | 生物 | 1 号的事件 | 2 号的事件 | 1 号是幼年吗 | 2 号是幼年吗 |
|---|---|---|---|---|---|
| cow | 牛 | `ageable_set_baby` | `entity_born` | | |
| pig | 猪 | `ageable_set_baby` | `entity_born` | | |
| sheep | 羊 | `ageable_set_baby` | `entity_born` | | |
| chicken | 鸡 | `ageable_set_baby` | `entity_born` | | |
| horse | 马 | `ageable_set_baby` | `entity_born` | | |
| donkey | 驴 | `ageable_set_baby` | `entity_born` | | |
| mule | 骡 | `ageable_set_baby` | `entity_born` | | |
| llama | 羊驼 | `ageable_set_baby` | `entity_born` | | |
| mooshroom | 哞菇 | `ageable_set_baby` | `entity_born` | | |
| rabbit | 兔子 | `ageable_set_baby` | `entity_born` | | |
| goat | 山羊 | `ageable_set_baby` | `entity_born` | | |
| ocelot | 豹猫 | `ageable_set_baby` | `entity_born` | | |
| cat | 猫 | `ageable_set_baby` | `entity_born` | | |
| wolf | 狼 | `ageable_set_baby` | `entity_born` | | |
| panda | 熊猫 | `ageable_set_baby` | `entity_born` | | |
| polar_bear | 北极熊 | `ageable_set_baby` | `entity_born` | | |
| turtle | 海龟 | `ageable_set_baby` | `entity_born` | | |
| camel | 骆驼 | `ageable_set_baby` | `entity_born` | | |
| sniffer | 嗅探兽 | `ageable_set_baby` | `entity_born` | | |
| zombie | 僵尸 | `as_baby` | `as_adult`（对照，应该是成年） | | |
| husk | 尸壳 | `as_baby` | `as_adult`（对照，应该是成年） | | |
| drowned | 溺尸 | `as_baby` | `as_adult`（对照，应该是成年） | | |
| zombie_villager | 僵尸村民 | `as_baby` | `entity_born` | | |
| zombie_pigman | 僵尸猪灵 | `as_baby` | `entity_born` | | |
| fox | 狐狸 | `as_baby` | `entity_born` | | |

**这里很可能有错**：我查了 Mojang 公开的行为包（bedrock-samples，2026-12-25 的 main），`minecraft:ageable_set_baby` 只有狼有；牛、猪、羊等都是 `minecraft:entity_born`。`zombie_villager` 和 `fox` 也没有 `as_baby`。网易版的版本旧一些，可能不同，所以两个事件都测，等结果出来再改导出。

- 「没有召唤出来」表示事件不存在时整条 `summon` 失败。
- 海龟成年也很矮，骆驼幼年可能高过 1 格，这两种只看画面。
- 普通召唤有很小的机会直接是幼年，结果奇怪时请重按一次。
- 白天僵尸和溺尸会着火，不影响判断。

## C 组：spreadplayers

用盔甲架代替玩家，落点打印高度。平台表面是 y=1。

| 编号 | 做法 | 模拟器现在 | 想知道什么 | 方块坐标 |
|---|---|---|---|---|
| C01 | 上方 3 格有石头屋顶 | Spread 4 player(s) around 4.5, 79.5 (1 blocks apart on average)；成功；屋顶上（y=5） | 落在屋顶上，还是屋顶下面的地上 | 12 1 73 |
| C02 | 上方 3 格有树叶 | Spread 4 player(s) around 16.5, 79.5 (1 blocks apart on average)；成功；树叶上（y=5） | 树叶算不算地面 | 24 1 73 |
| C03 | 一格深的水 | Spread 4 player(s) around 28.5, 79.5 (1 blocks apart on average)；成功；水面（y=2） | 水面、水底，还是找不到位置而失败 | 35 1 72 |
| C04 | 台阶（下半） | Spread 4 player(s) around 4.5, 90.5 (1 blocks apart on average)；成功；整格高度（y=2） | 贴着台阶，还是抬高到整格 | 23 1 72 |
| C05 | 地毯 | Spread 4 player(s) around 16.5, 90.5 (1 blocks apart on average)；成功；整格高度（y=2） | 同上 | 10 1 72 |
| C06 | 平地 | Spread 4 player(s) around 28.5, 90.5 (1 blocks apart on average)；成功；地面（y=1） | 对照 | 2 1 71 |
| C07 | 间距 3、范围 4，4 个盔甲架 | Spread 4 player(s) around 28.5, 90.5 (3 blocks apart on average)；成功 | 间距有没有遵守 | 13 1 71 |
| C08 | 间距 5、范围 6，16 个盔甲架：放不下 | Spread 16 player(s) around 28.5, 90.5 (5 blocks apart on average)；成功 | **猜测**：游戏会报错。模拟器从不失败 | 29 1 71 |
| C09 | 范围等于间距（3 和 3） | 失败 | 范围必须比间距大多少 | 32 1 71 |

同一项打印几行就是几个盔甲架。没有打印高度，说明落在了没有预料到的高度，请截图。

**猜测**：`spreadplayers` 对盔甲架和对玩家一样。请再手动对自己执行一次，看站在哪里、文字是什么：

```text
/spreadplayers ~ ~ 5 20 @s
```

## D 组：命令的语法

命令方块里的语法错误只显示在方块的「上一个输出」里。所以**没有打印「成功」的项，请按坐标打开那个方块**，抄下或截图「上一个输出」，才能分清是语法错误还是执行失败。

| 编号 | 做法 | 模拟器现在 | 想知道什么 | 方块坐标 |
|---|---|---|---|---|
| D01 | 3 只鸡骑船，不写规则 | 成功；已将Boat传送至7.50, 1.00, 107.50；移动坐骑后，跟着走的：0 只 | 船坐几个；移动后跟不跟着走 | 24 1 102 |
| D02 | 2 只鸡骑箱船，until_full | 成功；已将Chest Boat传送至7.50, 1.00, 107.50；移动坐骑后，跟着走的：0 只 | 箱船坐几个 | 32 1 101 |
| D03 | 3 只鸡骑船，if_group_fits | 已将Boat传送至7.50, 1.00, 107.50；移动坐骑后，跟着走的：0 只；失败 | 坐不下时一个都不坐，还是坐满 | 16 1 101 |
| D04 | 2 只鸡，teleport_ride | 已将Boat传送至7.50, 1.00, 107.50；移动坐骑后，跟着走的：0 只；失败 | 多个乘客能不能用 teleport_ride | 0 1 100 |
| D05 | start_riding，teleport_ride | 成功 |  | 16 1 100 |
| D06 | stop_riding | 成功 |  | 19 1 100 |
| D07 | 没有骑着时 stop_riding | 失败 | 失败，还是成功 | 22 1 100 |
| D08 | summon_rider | 成功 |  | 25 1 100 |
| D09 | evict_riders | 成功 |  | 28 1 100 |
| D10 | 没有乘客时 evict_riders | 失败 | 失败，还是成功 | 31 1 100 |
| D11 | summon_ride，skip_riders，带事件和名字 | 成功 |  | 35 1 99 |
| D12 | 已经骑着时 summon_ride no_ride_change | 失败 | 应该失败 | 32 1 99 |
| D13 | 已经骑着时 summon_ride，不写规则 | 成功 | 不写规则时等于哪一个 | 29 1 99 |
| D14 | event，存在的事件 | 成功 |  | 26 1 99 |
| D15 | event，不存在的事件 | 成功 | 事件不存在时算不算成功 | 23 1 99 |
| D16 | loot spawn … loot，带引号 | 失败 | 游戏接受哪种写法 | 20 1 99 |
| D17 | loot spawn … loot，不带引号 | 失败 | 同上 | 17 1 99 |
| D18 | loot spawn … kill | 失败 |  | 14 1 99 |
| D19 | loot spawn … mine | 失败 |  | 11 1 99 |
| D20 | loot insert | 失败 |  | 8 1 99 |
| D21 | loot replace block | 失败 |  | 5 1 99 |
| D22 | loot replace entity | 失败 |  | 2 1 99 |
| D23 | loot give | 失败 |  | 0 1 98 |
| D24 | locate structure | 失败 | 超平坦世界里可能找不到，请看「上一个输出」 | 3 1 98 |
| D25 | locate structure，带 true | 失败 | 同上 | 6 1 98 |
| D26 | locate biome | 失败 | 同上 | 9 1 98 |
| D27 | place feature | 失败 |  | 12 1 98 |
| D28 | place structure，名字不存在 | 失败 | 故意写不存在的名字：看报错是「找不到」还是语法错误 | 15 1 98 |
| D29 | place featurerule，名字不存在 | 失败 | 同上 | 18 1 98 |
| D30 | place jigsaw，名字不存在 | 失败 | 同上 | 21 1 98 |

- `loot`、`locate`、`place` 模拟器还没有实现，只检查语法，所以都是「失败」。
- D01 到 D04 的「跟着走的」：模拟器里乘客不跟着坐骑移动，这是已知的缺口，正好借这次测。
- D27 用的 `oak_tree_feature` 是推测的名字，失败时请看报错。

## 填写区

截图能看清的不用抄。

```text
游戏版本：
手机还是电脑：
测试日期：
粘贴到的坐标：
测试时有没有卡顿：
其他想说的：
```

## 图片命名

`11-instant-1.png`、`11-babies-1.png`、`11-spread-1.png`、`11-syntax-1.png`；单个方块用编号，如 `11-syntax-D16.png`。打包成 `11-entities.zip`，不提交到仓库。
