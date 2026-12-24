import type { Lang } from './i18n.ts';

/** Chinese names of common items for the "gave" messages; other items keep their English name. */
const ITEMS_ZH: Record<string, string> = {
  air: '空气', diamond: '钻石', iron_ingot: '铁锭', gold_ingot: '金锭', emerald: '绿宝石', stone: '石头', dirt: '泥土', cobblestone: '圆石',
  oak_planks: '橡木木板', apple: '苹果', golden_apple: '金苹果', bread: '面包', stick: '木棍', diamond_sword: '钻石剑', diamond_pickaxe: '钻石镐',
  iron_sword: '铁剑', bow: '弓', arrow: '箭', ender_pearl: '末影珍珠', command_block: '命令方块', redstone: '红石粉', torch: '火把', coal: '煤炭',
  chest: '箱子', crafting_table: '工作台', snowball: '雪球', egg: '鸡蛋', water_bucket: '水桶', lava_bucket: '熔岩桶', tnt: 'TNT', glass: '玻璃',
  sand: '沙子', gravel: '沙砾', obsidian: '黑曜石', netherite_ingot: '下界合金锭', elytra: '鞘翅', shield: '盾牌', totem_of_undying: '不死图腾',
};
const ENTITIES_ZH: Record<string, string> = { 'Armor Stand': '盔甲架', Minecart: '矿车' };
const entityZh = (shown: string) => (/^\d+ entities$/.test(shown) ? shown.replace(' entities', '个实体') : ENTITIES_ZH[shown] ?? shown);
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
  [/^Toggled downfall$/, () => '天气已切换'],
  [/^Function (.+) not found\.$/, (_, name) => `未找到${name}函数。`],
  [/^Target data:([\s\S]*)$/, (_, rest) => `目标数据:${rest}`],
  [/^Game rule (\w+) has been updated to (.+)$/, (_, rule, value) => `游戏规则${rule}已更新为${value}`],
  [/^Added tag '(.+)' to (.+)$/, (_, tag, who) => `已为${entityZh(who)}添加了标签“${tag}”`],
  [/^Added new objective '(.+)' successfully$/, (_, name) => `已成功添加新记分项“${name}”`],
  [/^Removed objective '(.+)' successfully$/, (_, name) => `已成功移除记分项“${name}”`],
  [/^Set \[(.+)\] for (.+) to (-?\d+)$/, (_, objective, who, n) => `将${who.replace(/^(\d+) entities$/, '$1')}的[${objective}]设定为${n}`],
  [/^Added (-?\d+) to \[(.+)\] for (.+?)(?: \(now (-?\d+)\))?$/, (_, n, objective, who, now) => `已为${entityZh(who)}添加${n}到[${objective}]${now === undefined ? '' : `(现在为${now})`}`],
  [/^Removed (-?\d+) from \[(.+)\] for (.+?)(?: \(now (-?\d+)\))?$/, (_, n, objective, who, now) => `已为${entityZh(who)}从[${objective}]中移除${n}${now === undefined ? '' : `(现在为${now})`}`],
  [/^Updated \[(.+)\] for (\d+) entities$/, (_, objective, n) => `已为${n}项目更新[${objective}]`],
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
  [/^No targets matched selector$/, () => '没有与选择器匹配的目标'],
  [/^Too many targets matched selector$/, () => '与选择器匹配的目标过多'],
  [/^Score (-?\d+) is in range (-?\d+) to (-?\d+)$/, (_, v, lo, hi) => `分数${v}在${lo}到${hi}范围内`],
  [/^Killed (.+)$/, (_, who) => `移除了 ${who.split(', ').map(entityZh).join(', ')}`],
  [/^Command permission level error: (\w+)\..*$/, (_, name) => `命令权限级别错误:${name}。`],
  [/^Gave (\d+) (.+) to (.+)$/, (_, n, item, who) => `已将${n}个${itemZh(item)}给予${who}`],
  [/^You were given (\d+) (.+)$/, (_, n, item) => `你被给予${n}个${itemZh(item)}`],
  [/^Unknown command: \/?(.+)$/, (_, name) => `未知的命令:${name}。请检查命令是否存在,以及您是否有权限使用它。`],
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