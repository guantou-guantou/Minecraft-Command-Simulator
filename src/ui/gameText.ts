import type { Lang } from './i18n.ts';

/** Chinese names of common items for the "gave" messages; other items keep their English name. */
const ITEMS_ZH: Record<string, string> = {
  air: '空气', diamond: '钻石', iron_ingot: '铁锭', gold_ingot: '金锭', emerald: '绿宝石', stone: '石头', dirt: '泥土', cobblestone: '圆石',
  oak_planks: '橡木木板', apple: '苹果', golden_apple: '金苹果', bread: '面包', stick: '木棍', diamond_sword: '钻石剑', diamond_pickaxe: '钻石镐',
  iron_sword: '铁剑', bow: '弓', arrow: '箭', ender_pearl: '末影珍珠', command_block: '命令方块', redstone: '红石粉', torch: '火把', coal: '煤炭',
  chest: '箱子', crafting_table: '工作台', snowball: '雪球', egg: '鸡蛋', water_bucket: '水桶', lava_bucket: '熔岩桶', tnt: 'TNT', glass: '玻璃',
  iron_helmet: '铁头盔', iron_boots: '铁靴子', iron_ore: '铁矿石', sand: '沙子', gravel: '沙砾', obsidian: '黑曜石', netherite_ingot: '下界合金锭', elytra: '鞘翅', shield: '盾牌', totem_of_undying: '不死图腾',
};
/** Only 锋利 is seen in the game's output; the others are the game's names for the enchantments. */
const ENCHANTS_ZH: Record<string, string> = {
  protection: '保护', fire_protection: '火焰保护', feather_falling: '摔落缓冲', blast_protection: '爆炸保护', projectile_protection: '弹射物保护', thorns: '荆棘', respiration: '水下呼吸', depth_strider: '深海探索者', aqua_affinity: '水下速掘', sharpness: '锋利', smite: '亡灵杀手', bane_of_arthropods: '节肢杀手', knockback: '击退', fire_aspect: '火焰附加', looting: '抢夺', efficiency: '效率', silk_touch: '精准采集', unbreaking: '耐久', fortune: '时运', power: '力量', punch: '冲击', flame: '火矢', infinity: '无限', luck_of_the_sea: '海之眷顾', lure: '饵钓', frost_walker: '冰霜行者', mending: '经验修补', binding: '绑定诅咒', vanishing: '消失诅咒', impaling: '穿刺', riptide: '激流', loyalty: '忠诚', channeling: '引雷', multishot: '多重射击', piercing: '穿透', quick_charge: '快速装填', soul_speed: '灵魂疾行', swift_sneak: '迅捷潜行', wind_burst: '风爆', density: '致密', breach: '破甲', lunge: '突进',
};
const WEATHER_ZH: Record<string, string> = { clear: '晴天', rain: '雨天', thunder: '雷雨' };
/** Only 迅捷 is seen in the game's output; the others are the game's names for the effects. */
const EFFECTS_ZH: Record<string, string> = {
  speed: '迅捷', slowness: '缓慢', haste: '急迫', mining_fatigue: '挖掘疲劳', strength: '力量', jump_boost: '跳跃提升', nausea: '反胃', regeneration: '生命恢复',
  resistance: '抗性提升', fire_resistance: '抗火', water_breathing: '水下呼吸', invisibility: '隐身', blindness: '失明', night_vision: '夜视', hunger: '饥饿',
  weakness: '虚弱', poison: '中毒', wither: '凋零', health_boost: '生命提升', absorption: '伤害吸收', saturation: '饱和', levitation: '飘浮', slow_falling: '缓降',
};
const effectZh = (shown: string) => EFFECTS_ZH[shown.toLowerCase().replace(/ /g, '_')] ?? shown;
const ENTITIES_ZH: Record<string, string> = { 'Armor Stand': '盔甲架', Minecart: '矿车', Boat: '船', 'Chest Boat': '运输船', Villager: '村民', 'Villager V2': '村民' };
const entityZh = (shown: string) => (/^\d+ entities$/.test(shown) ? shown.replace(' entities', '个实体') : ENTITIES_ZH[shown] ?? shown);
const namesZh = (shown: string) => shown.split(', ').map(entityZh).join(', ');
const itemZh = (shown: string) => ITEMS_ZH[shown.toLowerCase().replace(/ /g, '_')] ?? shown;

/**
 * Translates the output the game prints (command feedback and errors) when the interface is Chinese, like the game does.
 * The texts of the messages the game's own players confirmed are exact; the rest are marked in docs/游戏内验证清单.md.
 * A message that has no entry stays as it is; add entries here.
 */
const RULES: [RegExp, (...m: string[]) => string][] = [
  [/^Applied damage to (\d+) entities$/, (_, n) => `已将伤害施加于${n}个实体`],
  [/^Applied damage to (.+)$/, (_, who) => `已将伤害施加于${who}`],
  [/^Unable to apply damage to (.+)$/, (_, who) => `无法将伤害施加于${who}`],
  [/^The game time is (\d+)$/, (_, n) => `游戏时间为${n}`],
  [/^Daytime is (\d+)$/, (_, n) => `当前时间为${n}`],
  [/^Day is (\d+)$/, (_, n) => `天数为${n}`],
  [/^Set the time to (\d+)$/, (_, n) => `已将时间设为${n}`],
  [/^Added (-?\d+) to the time$/, (_, n) => `将时间调快了${n}`],
  [/^Weather state is: (clear|rain|thunder)$/, (_, w) => `天气状态是:${WEATHER_ZH[w]}`],
  [/^Changing to clear weather$/, () => '天气已设为晴天'],
  [/^Changing to rainy weather$/, () => '天气已设为雨天'],
  [/^Changing to rain and thunder$/, () => '天气已设为雷雨'],
  [/^The following riders were successfully added to the ride: (.+)$/, (_, who) => `以下骑手已成功添加至坐骑:${namesZh(who)}`],
  [/^The following riders have successfully stopped riding: (.+)$/, (_, who) => `以下骑手已成功停止骑乘:${namesZh(who)}`],
  [/^The following rides have successfully evicted their riders: (.+)$/, (_, who) => `以下坐骑已成功驱逐骑手:${namesZh(who)}`],
  [/^The following riders have successfully summoned a ride: (.+)$/, (_, who) => `以下骑手已成功召唤坐骑:${namesZh(who)}`],
  [/^Ride not summoned, because the following entities already have a ride: (.+)$/, (_, who) => `坐骑未召唤,由于以下实体已拥有坐骑:${namesZh(who)}`],
  [/^The following rides have successfully summoned a rider: (.+)$/, (_, who) => `以下坐骑已成功召唤骑手:${namesZh(who)}`],
  [/^The following rides could not be ridden because they are full: (.+)$/, (_, who) => `以下坐骑因被坐满而无法骑乘:${namesZh(who)}`],
  [/^The group of riders does not fit on the ride\.$/, () => '这组骑手不适合骑乘。'],
  [/^Too many riders were specified\. Only one is allowed at a time for teleport_ride\.$/, () => '指定的骑手太多。一次只允许一个用于teleport_ride。'],
  [/^Successfully executed (\S+) on: (.+)$/, (_, event, types) => `已成功执行${event}于:${types}`],
  [/^Successfully spread (\d+) players around (.+)$/, (_, n, at) => `已将${n}个玩家成功扩散至 ${at} 周围`],
  [/^Could not spread (\d+) players around (.+) \(too many players for space - try using spread of at most (.+)\)$/, (_, n, at, max) => `无法将${n}个玩家扩散至 ${at} 周围(玩家数量过多 - 最大玩家数为 ${max})`],
  [/^Set game difficulty to (\w+)$/, (_, d) => `已将游戏难度设置为${d}`],
  [/^Set (.+)'s spawn point to \((.+)\)$/, (_, who, pos) => `已将${who}的出生点设置为${pos}`],
  [/^Set world spawn point to \((.+)\)$/, (_, pos) => `已将世界的出生点设置为${pos}`],
  [/^Cleared spawn point for (.+)$/, (_, who) => `已移除${who}的出生点`],
  [/^Gave (.+) \* \d+ to (.+) for (\d+) seconds$/, (_, name, who, n) => `已将时长为${n}秒的${effectZh(name)}效果应用于${entityZh(who)}`],
  [/^Took all effects from (.+)$/, (_, who) => `已移除${entityZh(who)}的所有效果`],
  [/^Gave (\d+) experience to (.+)$/, (_, n, who) => `已给予${who} ${n}点经验`],
  [/^Played sound '(.+?)' to (.+)$/, (_, sound, who) => `已将声音“${sound}”播放给${who}`],
  [/^Stopped all sounds for (.+)$/, (_, who) => `已停止给${who}播放所有声音`],
  [/^Sent a request to create (.+) to all players\.$/, (_, id) => `已将创建${id}的请求发送给所有玩家。`],
  [/^Title command successfully executed$/, () => '标题命令执行成功'],
  [/^Titleraw command successfully executed$/, () => 'Titleraw命令执行成功'],
  [/^Added ticking area from (.+) to (.+)\.$/, (_, from, to) => `已添加${from}与${to}之间的常加载区域。`],
  [/^(\d+)\/(\d+) ticking areas in use\.$/, (_, n, max) => `${n}/${max}个常加载区域正在使用。`],
  [/^Successfully found the block at (.+)\.$/, (_, pos) => `已成功找到位于${pos}的方块。`],
  [/^(\d+) blocks compared$/, (_, n) => `已比较${n}个方块`],
  [/^There are (\d+)\/(\d+) players online:$/, (_, n, max) => `目前有${n}/${max}名玩家在线:`],
  [/^<(\w+)>: (\d+) enabled \| (\d+) disabled$/, (_, perm, on, off) => `<${perm === 'jump' ? '跳跃' : perm}>:${on}个已启用 | ${off}个已禁用`],
  [/^Stopped camera shake for the following players: (.+)$/, (_, who) => `已停止以下玩家的视角震动:${who}`],
  [/^Toggled downfall$/, () => '天气已切换'],
  [/^Function (.+) not found\.$/, (_, name) => `未找到${name}函数。`],
  [/^Target data:([\s\S]*)$/, (_, rest) => `目标数据:${rest}`],
  [/^Game rule (\w+) has been updated to (.+)$/, (_, rule, value) => `游戏规则${rule}已更新为${value}`],
  [/^Added tag '(.+)' to (.+)$/, (_, tag, who) => `已为${entityZh(who)}添加了标签“${tag}”`],
  [/^Removed tag '(.+)' from (.+)$/, (_, tag, who) => `已移除${entityZh(who)}的标签“${tag}”`],
  [/^Added new objective '(.+)' successfully$/, (_, name) => `已成功添加新记分项“${name}”`],
  [/^Removed objective '(.+)' successfully$/, (_, name) => `已成功移除记分项“${name}”`],
  [/^Set \[(.+)\] for (.+) to (-?\d+)$/, (_, objective, who, n) => `将${who.replace(/^(\d+) entities$/, '$1')}的[${objective}]设定为${n}`],
  [/^Added (-?\d+) to \[(.+)\] for (.+?)(?: \(now (-?\d+)\))?$/, (_, n, objective, who, now) => `已为${entityZh(who)}添加${n}到[${objective}]${now === undefined ? '' : `(现在为${now})`}`],
  [/^Removed (-?\d+) from \[(.+)\] for (.+?)(?: \(now (-?\d+)\))?$/, (_, n, objective, who, now) => `已为${entityZh(who)}从[${objective}]中移除${n}${now === undefined ? '' : `(现在为${now})`}`],
  [/^Updated \[(.+)\] for (\d+) entities$/, (_, objective, n) => `已为${n}项目更新[${objective}]`],
  [/^Reset scores for player (.+)$/, (_, who) => `已重置玩家${who}的分数`],
  [/^Execute subcommand (if|unless) (\w+) test failed\.$/, (_, sub, kind) => `执行子命令${sub} ${kind}测试失败。`],
  [/^Reset score (.+) for player (.+)$/, (_, objective, who) => `已重置玩家${who}的${objective}分数`],
  [/^Player (.+) has no scores recorded$/, (_, who) => `玩家${who}没有分数记录`],
  [/^(\u00a7a)Showing (\d+) tracked objective\(s\) for (.+):$/, (_, color, n, who) => `${color}正在为${who}显示${n}个追踪记分项:`],
  [/^- ([\s\S]+): (-?\d+) \(([^()]+)\)$/, (_, shown, n, name) => `- ${shown}:${n}(${name})`],
  [/^(\u00a7a)Showing (\d+) objective\(s\) on scoreboard$/, (_, color, n) => `${color}记分板正在显示${n}个记分项`],
  [/^- (.+): displays as '([\s\S]*)' and is type 'dummy'$/, (_, name, shown) => `- ${name}:显示为“${shown}”,类型为“dummy”`],
  [/^'(-?\d+)' is not a valid number$/, (_, n) => `“${n}”不是有效的数字`],
  [/^Operation would cause an integer overflow$/, () => '操作导致整数溢出'],
  [/^No matching objects found$/, () => '没有匹配的对象'],
  [/^Teleported (.+) to (\S+, \S+, \S+|.+?)$/, (_, who, where) => `已将${who.split(', ').map(entityZh).join(', ')}传送至${entityZh(where)}`],
  [/^You have been teleported to (.+)$/, (_, where) => `你已被传送至${entityZh(where)}`],
  [/^Unable to teleport (.+) to (\S+, \S+, \S+) because the area isn't clear of blocks$/, (_, who, pos) => `无法将${who.split(', ').map(entityZh).join(', ')}传送到${pos}，因为该区域有障碍物。`],
  [/^Block placed$/, () => '方块已放置'],
  [/^The block couldn't be placed$/, () => '该方块无法放置'],
  [/^(\d+) blocks filled$/, (_, n) => `已填充${n}个方块`],
  [/^(\d+) blocks cloned$/, (_, n) => `已复制${n}个方块`],
  [/^No blocks cloned$/, () => '未复制任何方块'],
  [/^Cannot place blocks outside of the world$/, () => '无法在世界外放置方块'],
  [/^Cannot access blocks outside of the world$/, () => '无法访问世界外的方块'],
  [/^Source and destination can not overlap$/, () => '源区域与目标区域不能重叠'],
  [/^Too many blocks in the specified area \((\d+) > (\d+)\)$/, (_, n, max) => `指定区域的方块太多（${n} > ${max}）`],
  [/^Saved structure with name (.+)$/, (_, name) => `已保存名为${name}的结构`],
  [/^Loaded structure with name (.+)$/, (_, name) => `已加载名为${name}的结构`],
  [/^Deleted structure (.+)$/, (_, name) => `已删除结构${name}。`],
  [/^Cannot find structure (.+)\. Check that the name is correct and try again\.$/, (_, name) => `找不到结构${name}。请确保名称填写正确后重试。`],
  [/^Integrity must be between 0 and 100$/, () => '完整性必须在0到100之间取值'],
  [/^The size of a structure cannot be larger than \((.+)\), this structure is \((.+)\)$/, (_, max, size) => `结构的大小不能大于（${max.replace(/, /g, '，')}），此结构为（${size.replace(/, /g, '，')}）`],
  [/^Cannot place blocks outside of the world\. Try a Y (greater|less) than (-?\d+) in <to: x y z>\.$/, (_, way, y) => `无法在世界外放置方块。请尝试为<to: x y z>中的Y输入${way === 'less' ? '小于' : '大于'}${y}的数值。`],
  [/^Cleared the inventory of (.+), removing (\d+) items$/, (_, who, n) => `已移除玩家${who}的${n}个物品`],
  [/^(.+) has (\d+) items that match the criteria$/, (_, who, n) => `已在玩家${who}身上找到${n}个匹配的物品`],
  [/^Could not clear the inventory of (.+), no items to remove$/, (_, who) => `未能从玩家${who}找到任何物品`],
  [/^Replaced (slot\.\S+) slot (\d+) of (.+) with (\d+) \* (.+)$/, (_, slot, i, who, n, item) => `已用${itemZh(item)}个${n}替换了${entityZh(who)}的${slot}的第${i}个槽位`],
  [/^Replaced (slot\.\S+) slot (\d+) with (\d+) \* (.+)$/, (_, slot, i, n, item) => `已用${itemZh(item)}个${n}替换了${slot}的第${i}个槽位`],
  [/^Could not replace slot (-?\d+), must be a value between (\d+) and (\d+)\.$/, (_, i, lo, hi) => `无法替换第${i}个槽位，必须是介于${lo}和${hi}之间的值。`],
  [/^Could not replace (slot\.\S+) slot (\d+) with (\d+) \* (.+)$/, (_, slot, i, n, item) => `无法用${itemZh(item)}个${n}替换${slot}的第${i}个槽位`],
  [/^(.+) is not holding an item$/, (_, who) => `${entityZh(who)}未手持任何物品`],
  [/^There is no (\S+) with that data value$/, (_, item) => `命令语法无效：不存在具有该数值的${item}`],
  [/^Enchanting succeeded for (.+)$/, (_, who) => `已将魔咒应用于${entityZh(who)}的物品上`],
  [/^The selected enchantment can't be added to the target item: (.+)$/, (_, who) => `无法向${entityZh(who)}指定的目标物品添加选定魔咒`],
  [/^(.+) does not support level (-?\d+)$/, (_, name, n) => `${ENCHANTS_ZH[name.toLowerCase().replace(/ /g, '_')] ?? name}不支持等级${n}`],
  [/^The number you have entered \((-?\d+)\) is too big, it must be at most (-?\d+)$/, (_, n, max) => `你输入的数字(${n})太大了，至多为${max}`],
  [/^Found (.+)$/, (_, who) => `发现${who.split(', ').map(entityZh).join(', ')}`],
  [/^The number you have entered \((-?[\d.]+)\) is too small, it must be at least (-?[\d.]+)$/, (_, n, min) => `你输入的数字(${n})太小了，至少为${min}`],
  [/^No targets matched selector$/, () => '没有与选择器匹配的目标'],
  [/^Too many targets matched selector$/, () => '与选择器匹配的目标过多'],
  [/^Score (-?\d+) is in range (-?\d+) to (-?\d+)$/, (_, v, lo, hi) => `分数${v}在${lo}到${hi}范围内`],
  [/^Killed (.+)$/, (_, who) => `移除了 ${who.split(', ').map(entityZh).join(', ')}`],
  [/^Command permission level error: (\w+)\..*$/, (_, name) => `命令权限级别错误:${name}。`],
  [/^Gave (\d+) (.+) to (.+)$/, (_, n, item, who) => `已将${n}个${itemZh(item)}给予${who}`],
  [/^You were given (\d+) (.+)$/, (_, n, item) => `你已被给予${n}个${itemZh(item)}`],
  [/^Unknown command: \/?(.+)$/, (_, name) => `未知的命令:${name}。请检查命令是否存在,以及你对它是否拥有使用权限。`],
];

export function gameText(text: string, lang: Lang): string {
  if (lang !== 'zh') return text;
  const wrapped = /^(\u00a77\u00a7o\[[^:\]]*: )([\s\S]*)(\]\u00a7r)$/.exec(text);
  if (wrapped) return wrapped[1] + gameText(wrapped[2], lang) + wrapped[3];
  for (const [re, f] of RULES) {
    const m = re.exec(text);
    if (m) return f(...m);
  }
  return text;
}