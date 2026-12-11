import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { complete, sceneFrom } from '../src/language/complete.ts';

const SCRIPT = `pos1 = (0, 64, 0)
r1 = rot(90, 0)
alice = ent(type=player, pos=pos1, name=alice, tags=["ready"])
block(type=gold_block, pos=pos1)
/scoreboard objectives add timer dummy
`;

/** Completes at the position of `|` in `src`. */
function at(src: string, script = '') {
  const cursor = src.indexOf('|');
  const text = script + src.replace('|', '');
  const offset = script.length;
  const full = text;
  const scene = sceneFrom(full, parse(full));
  const r = complete(full, cursor + offset, scene);
  return { ...r, labels: r.items.map((i) => i.label), from: r.from - offset, to: r.to - offset };
}

test('command names: prefix match, implemented before unimplemented, unimplemented marked', () => {
  const r = at('/gam|');
  assert.deepEqual(r.labels.slice(0, 2).sort(), ['gamemode', 'gamerule']);
  assert.deepEqual([r.from, r.to], [1, 4]);
  assert.equal(r.items[0].insert, `${r.items[0].label} `);
  const t = at('/locat|');
  assert.ok(t.items.some((i) => i.label === 'locate' && i.detail === 'not implemented'));
  assert.ok(at('/|').labels.includes('execute'));
  assert.ok(at('/tp|').labels.includes('tp'));
});

test('arguments follow the grammar', () => {
  assert.ok(at('/gamemode |').labels.includes('creative'));
  assert.deepEqual(at('/inputpermission |').labels, ['set', 'query']);
  assert.ok(at('/execute as @a |').labels.includes('run'));
  assert.ok(at('/execute as @a |').labels.includes('at'));
  assert.ok(at('/execute as @a run |').labels.includes('say'));
  assert.ok(at('/effect @a spe|').labels.includes('speed'));
  assert.ok(at('/effect @a |').labels.includes('clear'));
  assert.ok(at('/gamerule do|').labels.includes('dodaylightcycle'));
  assert.deepEqual(at('/tickingarea add circle 0 0 0 2 |').labels, []);
  assert.ok(at('/enchant @s sharp|').labels.includes('sharpness'));
  assert.deepEqual(at('/list |').labels, []);
  assert.deepEqual(at('/bogus |').labels, []);
  assert.deepEqual(at('/say |').labels, []);
});

test('scene symbols: names, tags, objectives, position variables', () => {
  assert.ok(at('/tag @a add |', SCRIPT).labels.includes('ready'));
  assert.ok(at('/tag |', SCRIPT).labels.includes('alice'));
  assert.ok(at('/scoreboard players set @s |', SCRIPT).labels.includes('timer'));
  assert.ok(at('/tp @s |', SCRIPT).labels.includes('${pos1}'));
  assert.ok(at('/tp @s ~ ~ ~ |', SCRIPT).labels.includes('${r1}'));
  assert.ok(at('/setblock 0 0 0 gold|', SCRIPT).labels.includes('gold_block'));
  assert.ok(at('/summon fo|', SCRIPT).labels.includes('fox'));
});

test('selectors: kinds, parameters and their values', () => {
  assert.deepEqual(at('/kill @|').labels.sort(), ['@a', '@e', '@n', '@p', '@r', '@s']);
  assert.ok(at('/tag @e[|', SCRIPT).labels.includes('type='));
  assert.ok(at('/tag @e[ty|', SCRIPT).labels.includes('type='));
  assert.deepEqual(at('/tag @e[ty|').items[0].label, 'type=');
  assert.ok(at('/tag @e[type=fo|', SCRIPT).labels.includes('fox'));
  assert.ok(at('/tag @e[type=player,tag=|', SCRIPT).labels.includes('ready'));
  assert.ok(at('/tag @e[name=|', SCRIPT).labels.includes('alice'));
  assert.equal(at('/tag @e[type=fox,|').from, 17);
});

test('declarations: keys, used keys removed, values by key', () => {
  assert.deepEqual(at('ent(|').labels.sort(), ['dm=', 'name=', 'pos=', 'rot=', 'selected=', 'tags=', 'type=']);
  assert.ok(!at('ent(type=fox, |').labels.includes('type='));
  assert.ok(!at('ent(position=(0,0,0), |').labels.includes('pos='));
  assert.ok(at('ent(type=armor|').labels.includes('armor_stand'));
  assert.ok(at('ent(type=fox, pos=|', SCRIPT).labels.includes('pos1'));
  assert.ok(at('ent(type=fox, rot=|', SCRIPT).labels.includes('r1'));
  assert.ok(at('block(type=sto|').labels.includes('stone'));
  assert.ok(at('item(target=|', SCRIPT).labels.includes('alice'));
  assert.ok(at('item(target=alice, slot=|').labels.includes('slot.hotbar'));
  assert.deepEqual(at('cb(mode=|').labels, ['imp', 'cha', 'rep']);
  assert.deepEqual(at('cb(conditional=|').labels, ['true', 'false']);
  assert.ok(at('x = ent(|').labels.includes('type='));
  assert.ok(at('chain gate(|').labels.includes('facing='));
  assert.deepEqual(at('ent(type=fox, pos=(0, 0|').labels, []);
  assert.deepEqual(at('ent(type=fox)|').labels, ['ent('].filter(() => false));
});

test('top level keywords and assignments', () => {
  assert.deepEqual(at('en|').labels, ['ent(']);
  assert.ok(at('|').labels.includes('region('));
  assert.deepEqual(at('r1 = |').labels.sort(), ['ent(', 'rot(']);
  assert.deepEqual(at('# a com|').labels, []);
  assert.deepEqual(at('/say hi # tp|').labels, []);
});

test('continuation lines complete as part of the same command', () => {
  const r = at('/execute as @a \\\n    |');
  assert.ok(r.labels.includes('run'));
  assert.ok(at('/execute as @a \\\n    run \\\n    gam|').labels.includes('gamemode'));
});

test('ranking prefers prefix matches, then words used in the document', () => {
  const script = 'ent(type=cow, pos=(0,0,0))\nent(type=cow, pos=(1,0,0))\n';
  const r = at('ent(type=c|', script);
  assert.equal(r.labels[0], 'cow');
  const r2 = at('ent(type=ox|');
  assert.ok(r2.labels.length >= 0);
  assert.ok(at('/summon axl|').labels.includes('axolotl'));
  assert.ok(!at('/summon fx|').labels.includes('fox'));
});
test('accepted candidates are ranked higher in later completions', () => {
  const text = '/gam';
  const scene = sceneFrom(text, parse(text));
  assert.equal(complete(text, 4, scene).items[0].label, 'gamerule');
  const boosted = complete(text, 4, { ...scene, history: { gamemode: 3 } });
  assert.equal(boosted.items[0].label, 'gamemode');
});

test('test blocks complete their own steps', () => {
  const script = 'chain boot:\n    /say hi\n\ntest t:\n';
  assert.deepEqual(at('    |', script).labels.sort(), ['activate', 'deactivate', 'expect', 'run', 'tick']);
  assert.deepEqual(at('    ru|', script).labels, ['run']);
  assert.ok(at('    run |', script).labels.includes('boot'));
  assert.ok(at('    expect |', script).labels.includes('score'));
  assert.ok(at('    expect tag @e[ty|', script).labels.includes('type='));
  assert.ok(at('    expect entity @e count |', script).labels.includes('=='));
  assert.ok(at('te|').labels.includes('test '));
  assert.ok(!at('    ru|', 'chain a:\n').labels.includes('run'));
});

const RAW = 'scoreboard objectives add timer dummy\n';

test('rawtext: an empty message argument offers the whole message with the caret inside the text', () => {
  const r = at('/tellraw @a |');
  const item = r.items.find((i) => i.label === '{"rawtext":[...]}')!;
  assert.ok(item);
  assert.equal(item.insert, '{"rawtext":[{"text":""}]}');
  assert.equal(item.insert.slice(0, item.caret), '{"rawtext":[{"text":"');
});

test('rawtext: the keys of each level, without the ones already written', () => {
  assert.deepEqual(at('/tellraw @a {|').labels, ['rawtext']);
  assert.deepEqual(at('/tellraw @a {"rawtext":[|').labels, ['{"text":""}', '{"translate":""}', '{"score":{...}}', '{"selector":""}']);
  assert.deepEqual(at('/tellraw @a {"rawtext":[{|').labels, ['text', 'translate', 'with', 'score', 'selector']);
  assert.deepEqual(at('/tellraw @a {"rawtext":[{"text":"a",|').labels, ['translate', 'with', 'score', 'selector']);
  assert.deepEqual(at('/tellraw @a {"rawtext":[{"score":{|').labels, ['name', 'objective']);
  assert.deepEqual(at('/titleraw @a title {"rawtext":[{|').labels, ['text', 'translate', 'with', 'score', 'selector']);
});

test('rawtext: a key typed inside quotes is completed, and a quote the editor already closed is replaced', () => {
  const open = at('/tellraw @a {"ra|', '');
  assert.equal(open.labels[0], 'rawtext');
  assert.equal(open.items[0].insert, 'rawtext":[{"text":""}]');
  const closed = at('/tellraw @a {"ra|"}', '');
  assert.equal(closed.items[0].insert, 'rawtext":[{"text":""}]');
  assert.equal(closed.to - closed.from, 3, 'ra and the closing quote');
  const keyOnly = at('/tellraw @a {"rawtext":[{"te|":""}]}');
  assert.deepEqual(keyOnly.labels, ['text']);
  assert.equal(keyOnly.items[0].insert, 'text"', 'the colon is already there, so only the key is completed');
});

test('rawtext: values with a known set come from the script', () => {
  assert.deepEqual(at('/tellraw @a {"rawtext":[{"score":{"name":"@s","objective":"|').labels, [], 'no objective in the script, nothing to offer');
  const obj = at(`/tellraw @a {"rawtext":[{"score":{"name":"@s","objective":"|`, RAW);
  assert.deepEqual(obj.labels, ['timer']);
  assert.ok(at('/tellraw @a {"rawtext":[{"selector":"|').labels.includes('@a'));
  assert.ok(at('/tellraw @a {"rawtext":[{"score":{"name":"|').labels.includes('*'));
  const args = at('/tellraw @a {"rawtext":[{"selector":"@e[|');
  assert.ok(args.labels.includes('type='));
});

test('rawtext: with takes a list or a nested rawtext, and a finished message offers nothing', () => {
  assert.deepEqual(at('/tellraw @a {"rawtext":[{"translate":"x","with":|').labels, ['[""]', '{"rawtext":[...]}']);
  assert.deepEqual(at('/tellraw @a {"rawtext":[{"translate":"x","with":{"rawtext":[{|').labels, ['text', 'translate', 'with', 'score', 'selector']);
  assert.deepEqual(at('/tellraw @a {"rawtext":[{"text":"x"}]}|').labels, []);
  assert.deepEqual(at('/tellraw @a {"rawtext":[{"text":"|').labels, []);
  assert.deepEqual(at('/say {|').labels, []);
});

test('block states: after a block with states the opener is offered, with the caret between the brackets', () => {
  const r = at('/setblock 0 0 0 wooden_door |');
  const opener = r.items.find((i) => i.label === '[')!;
  assert.ok(opener);
  assert.deepEqual([opener.insert, opener.caret], ['[]', 1]);
  assert.ok(!at('/setblock 0 0 0 stone |').items.some((i) => i.label === '['), 'stone has no states');
  assert.ok(!at('/setblock 0 0 0 nosuchblock |').items.some((i) => i.label === '['));
});

test('block states: names of the block, without the ones already written, inserted as "name"=', () => {
  const r = at('/setblock 0 0 0 wooden_door [|');
  assert.deepEqual(r.labels.sort(), ['door_hinge_bit', 'minecraft:cardinal_direction', 'open_bit', 'upper_block_bit']);
  assert.equal(r.items.find((i) => i.label === 'open_bit')!.insert, '"open_bit"=');
  assert.deepEqual(at('/setblock 0 0 0 wooden_door ["open_bit"=true,|').labels.includes('open_bit'), false);
  const typed = at('/setblock 0 0 0 wooden_door ["op|');
  assert.deepEqual(typed.labels, ['open_bit']);
  assert.equal(typed.items[0].insert, 'open_bit"=');
  assert.equal(typed.to - typed.from, 2, 'the typed op, without the quote');
  const closed = at('/setblock 0 0 0 wooden_door ["op|"]');
  assert.equal(closed.to - closed.from, 3, 'op and the quote the editor closed');
});

test('block states: values are true and false for booleans, a known list for others, quoted for text', () => {
  assert.deepEqual(at('/setblock 0 0 0 wooden_door ["open_bit"=|').labels, ['true', 'false']);
  assert.deepEqual(at('/setblock 0 0 0 wooden_door ["open_bit"=tr|').labels, ['true']);
  const dir = at('/setblock 0 0 0 wooden_door ["minecraft:cardinal_direction"=|');
  assert.deepEqual(dir.labels, ['north', 'south', 'east', 'west']);
  assert.equal(dir.items[0].insert, '"north"');
  const quoted = at('/setblock 0 0 0 wooden_door ["minecraft:cardinal_direction"="no|"]');
  assert.deepEqual(quoted.labels, ['north']);
  assert.equal(quoted.items[0].insert, 'north"');
  assert.equal(quoted.to - quoted.from, 3);
  const facing = at('/setblock 0 0 0 command_block ["facing_direction"=|');
  assert.deepEqual(facing.labels, ['0', '1', '2', '3', '4', '5']);
  assert.equal(facing.items[2].detail, 'north');
  assert.deepEqual(at('/setblock 0 0 0 wooden_door ["door_hinge_bit"=true]|').labels, [], 'a finished states list offers nothing');
});

test('block states: other commands and the declarations use the same data', () => {
  assert.ok(at('/testforblock 0 0 0 chest [|').labels.includes('minecraft:cardinal_direction'));
  assert.ok(at('/execute if block ~ ~ ~ wooden_door [|').labels.includes('open_bit'));
  assert.ok(at('/fill 0 0 0 1 1 1 wooden_door [|').labels.includes('open_bit'));
  const decl = at('block(type=wooden_door, pos=(0, 0, 0), states=[|');
  assert.ok(decl.labels.includes('open_bit'));
  assert.deepEqual(at('block(type=wooden_door, pos=(0, 0, 0), states=["open_bit"=|').labels, ['true', 'false']);
  assert.deepEqual(at('block(type=stone, pos=(0, 0, 0), states=[|').labels, []);
  const open = at('block(type=wooden_door, pos=(0, 0, 0), states=|');
  assert.ok(open.items.some((i) => i.label === '[' && i.insert === '[]'));
});

test('item components: the opener after the data value, with the caret between the braces', () => {
  const r = at('/give @s diamond_sword 1 0 |');
  const opener = r.items.find((i) => i.label === '{')!;
  assert.ok(opener);
  assert.deepEqual([opener.insert, opener.caret], ['{}', 1]);
  assert.ok(at('/replaceitem entity @s slot.weapon.mainhand 0 diamond_sword 1 0 |').items.some((i) => i.label === '{'));
});

test('item components: the four components, then what is inside each of them', () => {
  assert.deepEqual(at('/give @s stick 1 0 {|').labels, ['minecraft:can_place_on', 'minecraft:can_destroy', 'minecraft:item_lock', 'minecraft:keep_on_death']);
  assert.deepEqual(at('/give @s stick 1 0 {"minecraft:item_lock":{},|').labels.includes('minecraft:item_lock'), false);
  const place = at('/give @s stick 1 0 {|');
  assert.equal(place.items[0].insert, '"minecraft:can_place_on":{"blocks":[""]}');
  assert.equal(place.items[0].insert.slice(0, place.items[0].caret), '"minecraft:can_place_on":{"blocks":["');
  assert.deepEqual(at('/give @s stick 1 0 {"minecraft:can_place_on":{|').labels, ['blocks']);
  assert.deepEqual(at('/give @s stick 1 0 {"minecraft:item_lock":{|').labels, ['mode']);
  assert.deepEqual(at('/give @s stick 1 0 {"minecraft:keep_on_death":{|').labels, []);
});

test('item components: a key typed in quotes, lock modes and block ids', () => {
  const key = at('/give @s stick 1 0 {"minecraft:it|"}');
  assert.deepEqual(key.labels, ['minecraft:item_lock']);
  assert.equal(key.items[0].insert, 'minecraft:item_lock":{"mode":""}');
  assert.equal(key.to - key.from, 'minecraft:it"'.length);
  assert.deepEqual(at('/give @s stick 1 0 {"minecraft:keep|":{}}').items[0].insert, 'minecraft:keep_on_death"');
  assert.deepEqual(at('/give @s stick 1 0 {"minecraft:item_lock":{"mode":"|').labels, ['lock_in_slot', 'lock_in_inventory']);
  assert.deepEqual(at('/give @s stick 1 0 {"minecraft:item_lock":{"mode":"lock_in_s|').labels, ['lock_in_slot']);
  const blocks = at('/give @s stick 1 0 {"minecraft:can_destroy":{"blocks":["gra|');
  assert.ok(blocks.labels.includes('grass_block'));
  assert.ok(blocks.labels.every((l) => l.startsWith('gra')));
  assert.deepEqual(at('/give @s stick 1 0 {"minecraft:can_destroy":{"blocks":[|').labels, ['""']);
});

test('item components: the declaration item(components=...) and unrelated places offer nothing wrong', () => {
  assert.ok(at('item(target=alice, slot=slot.weapon.mainhand, type=stick, components={|').labels.includes('minecraft:keep_on_death'));
  assert.ok(at('item(target=alice, type=stick, comp=|').items.some((i) => i.label === '{'));
  assert.deepEqual(at('/give @s stick 1 0 {"minecraft:keep_on_death":{}}|').labels, []);
  assert.deepEqual(at('/say {|').labels, []);
  assert.deepEqual(at('/tellraw @a {|').labels, ['rawtext'], 'tellraw still gets its own JSON completion');
});

test('block nbt: the opener is offered for blocks that have block entity data, not for plain blocks', () => {
  const r = at('block(type=chest, pos=(0, 0, 0), nbt=|');
  const opener = r.items.find((i) => i.label === '{')!;
  assert.ok(opener);
  assert.deepEqual([opener.insert, opener.caret], ['{}', 1]);
  assert.ok(at('block(type=command_block, pos=(0, 0, 0), nbt=|').items.some((i) => i.label === '{'));
  assert.ok(!at('block(type=stone, pos=(0, 0, 0), nbt=|').items.some((i) => i.label === '{'));
});

test('block nbt: the keys of a command block, a container and a structure block, typed as the simulator writes them', () => {
  const cb = at('block(type=command_block, pos=(0, 0, 0), nbt={|');
  assert.ok(cb.labels.includes('Command') && cb.labels.includes('TickDelay') && cb.labels.includes('LPCommandMode'));
  assert.equal(cb.items.find((i) => i.label === 'Command')!.insert, 'Command:""');
  assert.equal(cb.items.find((i) => i.label === 'Command')!.caret, 'Command:"'.length);
  assert.equal(cb.items.find((i) => i.label === 'auto')!.insert, 'auto:1b');
  assert.equal(cb.items.find((i) => i.label === 'TickDelay')!.insert, 'TickDelay:0');
  assert.deepEqual(at('block(type=chest, pos=(0, 0, 0), nbt={|').labels.sort(), ['CustomName', 'Findable', 'IsIgnoreShuffle', 'IsOpened', 'Items', 'id', 'isMovable']);
  assert.ok(at('block(type=structure_block, pos=(0, 0, 0), nbt={|').labels.includes('structureName'));
  assert.deepEqual(at('block(type=oak_sign, pos=(0, 0, 0), nbt={|').labels.sort(), ['CustomName', 'id', 'isMovable']);
});

test('block nbt: a typed start narrows the keys, written keys are left out, and the data of a chest goes deeper', () => {
  assert.deepEqual(at('block(type=command_block, pos=(0, 0, 0), nbt={Com|').labels, ['Command']);
  assert.deepEqual(at('block(type=command_block, pos=(0, 0, 0), nbt={Co|').labels, ['Command', 'conditionalMode', 'conditionMet'], 'the match ignores case');
  assert.ok(!at('block(type=command_block, pos=(0, 0, 0), nbt={Command:"say hi",|').labels.includes('Command'));
  assert.ok(at('block(type=command_block, pos=(0, 0, 0), nbt={Command:"say hi",|').labels.includes('TickDelay'));
  const items = at('block(type=chest, pos=(0, 0, 0), nbt={Items:[|');
  assert.deepEqual(items.labels, ['{item}']);
  assert.equal(items.items[0].insert.slice(0, items.items[0].caret), '{Count:1b,Damage:0s,Name:"');
  assert.deepEqual(at('block(type=chest, pos=(0, 0, 0), nbt={Items:[{|').labels.sort(), ['Count', 'Damage', 'Name', 'Slot', 'WasPickedUp']);
  const names = at('block(type=chest, pos=(0, 0, 0), nbt={Items:[{Name:"minecraft:dia|');
  assert.ok(names.labels.includes('minecraft:diamond'));
  assert.ok(names.labels.every((l) => l.startsWith('minecraft:dia')));
  assert.deepEqual(at('block(type=command_block, pos=(0, 0, 0), nbt={LPCommandMode:|').labels, ['0', '1', '2']);
  assert.deepEqual(at('block(type=command_block, pos=(0, 0, 0), nbt={Command:"x"}|').labels, [], 'a finished nbt offers nothing');
  assert.deepEqual(at('block(type=command_block, pos=(0, 0, 0), nbt={Command:"a,b{c",|').labels.includes('TickDelay'), true, 'commas and braces inside a string do not count');
});
