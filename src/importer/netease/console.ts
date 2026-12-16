/**
 * 控制台（console）：在导入目标区域的**正上方**搭一个临时工作区。
 *
 * 约束：
 *  - x/z 与目标区域中心一致，只在 y 上抬高 —— 这样区块一直处于加载状态，clone 也是垂直搬运，不会因区块未加载而失败；
 *  - 铁砧、容器分开放置（不同坐标），互不干扰；
 *  - 所有操作完成后用 `fill … air` 清掉平台。
 *
 * 典型流程（后续接入导入器）：
 *  1. buildConsoleCommands() 搭平台 + 铁砧位 + 容器位
 *  2. 把目标容器方块放到容器位，用 replaceitem 放普通物品
 *  3. 需要 NBT 的物品：容器→背包 → anvilRename 等 → 放回容器
 *  4. cloneCommand(src, dst) 用 `clone … masked move` 搬到目标位（源自动清除）
 *  5. cleanupConsoleCommands() 拆平台
 */

export type Vec3 = [number, number, number];

/** 平台默认材质：非重力方块，且铁砧会稳稳落在它上面。 */
export const CONSOLE_FLOOR_BLOCK = 'minecraft:stone';

export interface ConsoleLayout {
  /** 平台地板所在 y（方块落在 y-1，操作面在 y） */
  floorY: number;
  /** 平台 x/z 范围（含） */
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** 铁砧位置（放在操作面上） */
  anvil: Vec3;
  /** 容器位置（放在操作面上，与铁砧分开放） */
  container: Vec3;
}

/**
 * 在目标区域正上方生成控制台布局。
 * @param targetMin 目标区域最小角
 * @param targetMax 目标区域最大角
 * @param height 抬高多少格（默认 16；需保证目标最高点与平台之间有足够空间）
 */
export function makeConsoleLayout(targetMin: Vec3, targetMax: Vec3, height = 16): ConsoleLayout {
  const cx = Math.floor((targetMin[0] + targetMax[0]) / 2);
  const cz = Math.floor((targetMin[2] + targetMax[2]) / 2);
  const floorY = Math.max(targetMin[1], targetMax[1]) + height;
  const y = floorY + 1;               // 操作面：平台地板上一格
  return {
    floorY,
    minX: cx - 3,
    maxX: cx + 3,
    minZ: cz - 2,
    maxZ: cz + 2,
    anvil: [cx - 2, y, cz],
    container: [cx + 2, y, cz],
  };
}

/** 搭建平台的命令（地板 + 清空上方 + 铁砧 + 空容器位）。 */
export function buildConsoleCommands(l: ConsoleLayout, floorBlock = CONSOLE_FLOOR_BLOCK): string[] {
  if (!/^[a-z0-9_:.-]+$/.test(floorBlock)) throw new Error('控制台地板材质必须是单个方块 id');
  const cmds: string[] = [];
  // 平台地板
  cmds.push(`fill ${l.minX} ${l.floorY} ${l.minZ} ${l.maxX} ${l.floorY} ${l.maxZ} ${floorBlock}`);
  // 清空操作面及其上方（避免旧方块干扰）
  cmds.push(`fill ${l.minX} ${l.floorY + 1} ${l.minZ} ${l.maxX} ${l.floorY + 2} ${l.maxZ} air`);
  // 铁砧和容器正下方各再补一块支撑，避免 fill 的某一段没生效时铁砧因重力下落。
  cmds.push(`setblock ${l.anvil[0]} ${l.anvil[1] - 1} ${l.anvil[2]} ${floorBlock}`);
  cmds.push(`setblock ${l.container[0]} ${l.container[1] - 1} ${l.container[2]} ${floorBlock}`);
  // 铁砧位
  cmds.push(`setblock ${l.anvil.join(' ')} anvil`);
  // 容器位
  cmds.push(`setblock ${l.container.join(' ')} chest`);
  return cmds;
}

/** 拆平台的命令（把整个平台范围清成空气）。 */
export function cleanupConsoleCommands(l: ConsoleLayout): string[] {
  return [
    `fill ${l.minX} ${l.floorY} ${l.minZ} ${l.maxX} ${l.floorY + 2} ${l.maxZ} air`,
  ];
}

/** `clone … masked move`：从控制台上的源位置搬到目标位置（源自动清除）。 */
export function cloneCommand(src: Vec3, dst: Vec3): string {
  return `clone ${src.join(' ')} ${src.join(' ')} ${dst.join(' ')} masked move`;
}

/** `clone … masked`：复制单格，保留源，供目标回读后再单独清源。 */
export function copyCommand(src: Vec3, dst: Vec3): string {
  return `clone ${src.join(' ')} ${src.join(' ')} ${dst.join(' ')} masked`;
}

/**
 * 固定控制台的批量工作台布局。
 *
 * 与 `makeConsoleLayout` 不同，这里所有源位都是固定的：容器一批最多 4 个，
 * 告示牌一批最多 4 块。搬运时用 copy（非 move）保留源，目标回读通过后再清源，
 * 这样任何一步失败都不会把物品/牌子提前销毁。
 */
export interface ConsoleBankLayout extends ConsoleLayout {
  /** 四个工作台容器的源位（互不相邻，避免合并成双箱）。 */
  sources: Vec3[];
  /** 四个告示牌的源位（供 `placeAndWriteSignAt` 真实放置）。 */
  signs: Vec3[];
  /** 放牌时机器人站的位置（脚下方块在 floorY 上）。 */
  signStands: Vec3[];
  /** 寄存热键栏原物品的箱子；只暂存，绝不 clone 到目标。 */
  staging: Vec3;
  /** 附魔/纹饰物品工作台：固定锻造台与相邻站位。 */
  smithing: Vec3;
  smithingStand: Vec3;
}

export function makeConsoleBankLayout(cx: number, floorY: number, cz: number): ConsoleBankLayout {
  const y = floorY + 1;
  const base = makeConsoleLayout([cx, floorY - 1, cz], [cx, floorY - 1, cz], 1);
  // makeConsoleLayout 会自己算中心；上面的调用只是复用平台范围，下面显式覆写坐标。
  base.minX = cx - 3;
  base.maxX = cx + 3;
  base.minZ = cz - 2;
  base.maxZ = cz + 2;
  base.floorY = floorY;
  base.anvil = [cx - 2, y, cz];
  base.container = [cx + 2, y, cz];
  return {
    ...base,
    sources: [
      [cx + 2, y, cz - 2],
      [cx + 2, y, cz],
      [cx + 2, y, cz + 2],
      [cx, y, cz + 2],
    ],
    signs: [
      [cx, y, cz - 2],
      [cx + 2, y, cz - 2],
      [cx, y, cz + 2],
      [cx + 2, y, cz + 2],
    ],
    signStands: [
      [cx + 1, y, cz - 2],
      [cx + 3, y, cz - 2],
      [cx + 1, y, cz + 2],
      [cx + 3, y, cz + 2],
    ],
    staging: [cx - 2, y, cz + 2],
    smithing: [cx - 1, y, cz - 1],
    smithingStand: [cx - 1, y, cz],
  };
}

/** 固定控制台：只建平台和铁砧；源容器/牌按批次现场建，批次之间会清空。 */
export function buildConsoleBankCommands(l: ConsoleBankLayout, floorBlock = CONSOLE_FLOOR_BLOCK): string[] {
  if (!/^[a-z0-9_:.-]+$/.test(floorBlock)) throw new Error('控制台地板材质必须是单个方块 id');
  return [
    `fill ${l.minX} ${l.floorY} ${l.minZ} ${l.maxX} ${l.floorY} ${l.maxZ} ${floorBlock}`,
    `fill ${l.minX} ${l.floorY + 1} ${l.minZ} ${l.maxX} ${l.floorY + 2} ${l.maxZ} air`,
    `setblock ${l.anvil[0]} ${l.anvil[1] - 1} ${l.anvil[2]} ${floorBlock}`,
    `setblock ${l.anvil.join(' ')} anvil`,
    `setblock ${l.smithing[0]} ${l.smithing[1] - 1} ${l.smithing[2]} ${floorBlock}`,
    `setblock ${l.smithing.join(' ')} smithing_table`,
  ];
}
