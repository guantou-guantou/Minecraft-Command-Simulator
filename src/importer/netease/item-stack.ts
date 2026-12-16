/**
 * `ItemStackRequest(147)` —— 物品栈事务。
 *
 * 要把带 NBT 的物品（附魔、自定义名、`SkullOwner`、旗帜图案）放进容器，命令（`replaceitem`）做不到，
 * 候选通道是这个包。**网易租赁服上的实测只确认了两件事**：包 id 是 147，外层的请求数组结构对
 * （空请求被接受）。单个请求，哪怕没有动作，服务器也回 `read() incomplete` 并断开，
 * 说明下面的请求体布局不对，**至今没有网易客户端的抓包可以对照**。
 *
 * 下面的字段顺序是按通用协议资料写的草稿，没有在网易服务器上验证过，不要当成已知事实：
 *   packet 147 | varint(requests) | 每个请求：
 *     zigzag request_id | varint(actions) | 每个动作：
 *       u8 type | 按类型分支（本次只实现 place / take / destroy）
 *
 * 槽位 `StackRequestSlotInfo`（同样未验证）：
 *   FullContainerName{ u8 container_id, option<u32> dynamic_container_id } | u8 slot | zigzag stack_id
 */
import { Writer } from '../net/bytes.ts';

/** 容器槽位类型（协议里的 `ContainerSlotType`）。 */
export const SlotType = {
  inventory: 12,      // hotbar_and_inventory
  container: 7,       // 方块容器（箱子、潜影盒等）
  hotbar: 12,
  armor: 6,
  offhand: 11,
  creativeOutput: 15,
} as const;

export interface SlotRef {
  /** `SlotType` 之一 */
  container: number;
  /** 槽位下标 */
  slot: number;
  /** 服务端为该物品栈分配的 network id；空槽为 0 */
  stackId?: number;
  /** 动态容器 id（一般不用） */
  dynamicId?: number;
}

/** `ItemStackResponse(148)` 里返回的一个槽位快照。 */
export interface StackResponseItem {
  container: number;
  slot: number;
  count: number;
  stackId: number;
  customName: string;
}

/**
 * 从 148 响应里取出改名后的背包物品。
 *
 * 请求里写背包用 container 12，而服务端响应实际回来的是 29（主背包），所以两者都认。
 * 先按槽位找，再按 `custom_name` 找：铁砧测过把结果放回源槽时请求才被接受，
 * 但响应可能只列出真正发生变化的容器。
 */
export function pickRenamedInventoryStack(
  items: StackResponseItem[],
  slot: number,
  name?: string,
): StackResponseItem | null {
  const inventory = items.filter((item) => (item.container === 12 || item.container === 29) && item.count > 0);
  return inventory.find((item) => item.slot === slot && (name === undefined || item.customName === name))
    ?? inventory.find((item) => item.slot === slot)
    ?? (name === undefined ? undefined : inventory.find((item) => item.customName === name))
    ?? null;
}

export const ActionType = {
  take: 0,
  place: 1,
  swap: 2,
  drop: 3,
  destroy: 4,
  consume: 5,
  create: 6,
  placeInContainer: 7,
  craftRecipe: 12,
  optional: 15,
} as const;

function writeSlot(w: Writer, s: SlotRef): void {
  w.u8(s.container);
  if (s.dynamicId === undefined) w.u8(0);   // option = none
  else {
    w.u8(1);
    w.u32le(s.dynamicId);
  }
  w.u8(s.slot);
  w.zigzag(s.stackId ?? 0);
}

/** 一次物品栈请求：若干个动作，服务端要么整条接受，要么整条拒绝（返回 `ItemStackResponse`）。 */
export class StackRequest {
  private readonly w = new Writer();
  private actions = 0;
  private readonly customNames: string[] = [];

  private readonly requestId: number;

  constructor(requestId: number) {
    this.requestId = requestId;
  }

  /** 把 `count` 个物品从 `source` 移到 `destination`。 */
  place(count: number, source: SlotRef, destination: SlotRef): this {
    this.w.u8(ActionType.place);
    this.w.u8(count);
    writeSlot(this.w, source);
    writeSlot(this.w, destination);
    this.actions += 1;
    return this;
  }

  /** 从槽位取走 `count` 个（丢弃到脚下时服务端会生成掉落物）。 */
  take(count: number, source: SlotRef, destination: SlotRef): this {
    this.w.u8(ActionType.take);
    this.w.u8(count);
    writeSlot(this.w, source);
    writeSlot(this.w, destination);
    this.actions += 1;
    return this;
  }

  /** 配方合成动作（`CraftRecipe`）；锻造台纹饰与工作台配方共用。 */
  craftRecipe(recipeNetworkId: number, numberOfRequestedCrafts = 1): this {
    this.w.u8(ActionType.craftRecipe);
    this.w.varint(recipeNetworkId);
    this.w.u8(numberOfRequestedCrafts);
    this.actions += 1;
    return this;
  }

  /** 铁砧/制图台之类的可选配方动作（`CraftRecipeOptional`）。`filteredStringIndex` 指向 `custom_names`。 */
  optional(recipeNetworkId: number, filteredStringIndex: number): this {
    this.w.u8(ActionType.optional);
    this.w.varint(recipeNetworkId);
    this.w.u32le(filteredStringIndex >>> 0);
    this.actions += 1;
    return this;
  }

  /** 消耗槽位里的 `count` 个（合成/铁砧输入）。 */
  consume(count: number, source: SlotRef): this {
    this.w.u8(ActionType.consume);
    this.w.u8(count);
    writeSlot(this.w, source);
    this.actions += 1;
    return this;
  }

  /** 销毁槽位里的 `count` 个（清空用）。 */
  destroy(count: number, source: SlotRef): this {
    this.w.u8(ActionType.destroy);
    this.w.u8(count);
    writeSlot(this.w, source);
    this.actions += 1;
    return this;
  }

  /** `cause` 取值：0 聊天 / 2 告示牌文字 / 6 方块实体文字 …… */
  private cause = 0;

  /** 自定义名称列表（`custom_names`）；铁砧改名用 `string[0]` + `filteredStringIndex=0`。 */
  name(value: string): this {
    this.customNames.push(value);
    return this;
  }

  /** 设置 `cause`。写方块实体文字时客户端用的是 `sign_text`(2) / `block_actor_data_text`(6)。 */
  withCause(cause: number): this {
    this.cause = cause;
    return this;
  }

  /** 只发包头 + `requests=0`：用来判定包 id 是否正确（空请求应当合法）。 */
  static empty(): Uint8Array {
    const out = new Writer();
    out.varint(Number(process.env.NC_STACK_ID ?? 147));
    out.varint(0);
    return out.end();
  }

  /** 单条 `ItemStackRequest` 本体：`request_id | actions | custom_names | cause`（不含 147 包头、不含数组计数）。 */
  buildObject(): Uint8Array {
    const w = new Writer();
    // 实测服务端要求 request_id 的 varint 低两位为 01（客户端抓到的请求全是 4k+1：
    // 433, 437, ...）。zigzag(1)=0x02 会被判 BinaryStream incomplete。
    w.varint(this.requestId * 4 + 1);
    w.varint(this.actions);
    w.bytes(this.w.end());
    w.varint(this.customNames.length);
    for (const n of this.customNames) {
      const b = new TextEncoder().encode(n);
      w.varint(b.length);
      w.bytes(b);
    }
    w.u32le(this.cause >>> 0);
    return w.end();
  }

  build(): Uint8Array {
    const body = this.w.end();
    const out = new Writer();
    out.varint(Number(process.env.NC_STACK_ID ?? 147));   // ItemStackRequest（各版本 id 有位移，可扫）
    // requests 数量：NC_STACK_COUNT_ZIGZAG=1 用 zigzag（服务端若按有符号读，varint 的 1 会被当成 -1）
    if (process.env.NC_STACK_COUNT_ZIGZAG === '1') out.zigzag(1);
    else out.varint(1);
    out.varint(this.requestId * 4 + 1);
    out.varint(this.actions);
    out.bytes(body);
    // 少了这两个字段，服务端会读到流末尾并报 "BinaryStream read ..." 错误（实测）。
    out.varint(this.customNames.length);
    for (const n of this.customNames) {
      const b = new TextEncoder().encode(n);
      out.varint(b.length);
      out.bytes(b);
    }
    out.u32le(this.cause >>> 0);  // cause：32 位整数（枚举）
    // 探测用：服务端报"读越界"说明它期望的字段比我们写的多，追加 N 个 0 字节试探。
    const pad = Number(process.env.NC_STACK_PAD ?? 0);
    for (let i = 0; i < pad; i += 1) out.u8(0);
    return out.end();
  }
}
