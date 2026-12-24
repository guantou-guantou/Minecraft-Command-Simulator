import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { Simulation } from '../src/engine/simulation.ts';
import { DebugController, type Action } from '../src/debug/controller.ts';
import { readWatch } from '../src/debug/watch.ts';

function activated(text:string) {
  const program=parse(text);
  assert.deepEqual(program.diagnostics,[]);
  const s=new Simulation(program);
  for(const c of program.chains) s.activate(c.name);
  return s;
}

function drive(d:DebugController,action:Action,lines:number[]=[]){
  const stops=new Set(lines);
  d.resume(action);
  for(let i=0;i<1000;i++) if(d.advance(stops)) return d.reason;
  throw Error('Did not stop');
}

const repeat='chain r(pos=(0,0,0)):\n    cb(mode=rep, power=always_on)\n    /say first\n    /say last';
test('first, adjacent and repeated hits are pre-execution, next tick respects breakpoints',()=>{
  const s=activated(repeat),d=new DebugController(s);
  assert.equal(drive(d,'continue',[3,4]),'breakpoint');
  assert.equal(d.candidate?.line,3);
  assert.equal(s.events.length,0);
  assert.equal(drive(d,'tick',[3,4]),'breakpoint');
  assert.equal(d.candidate?.line,4);
  assert.equal(d.last?.command,'say first');
  assert.equal(drive(d,'continue',[3]),'breakpoint');
  assert.equal(d.candidate?.tick,1);
  assert.equal(drive(d,'tick'),'tick');
  assert.equal(s.tick,2);
  const normal=activated(repeat);
  normal.advance(2);
  assert.deepEqual(s.events,normal.events);
  assert.deepEqual(s.world.scores,normal.world.scores);
});

test('virtual chain, entry, last command and read-only score, tag and block watches',()=>{
  const s=activated('a = ent(type=player, name=Alice, pos=(0,0,0))\n/scoreboard objectives add points dummy\n/scoreboard players set Alice points 0\n/scoreboard players add Alice points 1\n/tag @a add ready\n/setblock 0 0 0 stone');
  const d=new DebugController(s);
  assert.equal(drive(d,'entry'),'entry');
  assert.equal(d.candidate?.pos,null);
  assert.equal(drive(d,'continue',[4]),'breakpoint');
  const score=()=>readWatch(s,{type:'score',holder:'Alice',objective:'points'});
  assert.equal(score(),'0');
  assert.equal(drive(d,'next'),'step');
  assert.equal(score(),'1');
  assert.equal(drive(d,'continue',[6]),'breakpoint');
  assert.equal(readWatch(s,{type:'tags',id:s.world.entities[0].id}),'ready');
  const block=()=>readWatch(s,{type:'block',cell:'0,0,0',dim:'overworld'});
  assert.equal(block(),'air');
  assert.equal(drive(d,'continue'),'end');
  assert.match(block(),/stone/);
  assert.equal(score(),'1');
});

test('step and tick budgets, pause and delayed entry do not skip a candidate',()=>{
  const s=activated('chain d(pos=(0,0,0)):\n    cb(delay=3)\n    /say hi\n    /say bye');
  const d=new DebugController(s,Infinity,{ticks:2,steps:1});
  assert.equal(drive(d,'continue',[3]),'ticks');
  assert.equal(drive(d,'continue',[3]),'breakpoint');
  assert.equal(d.candidate?.tick,2);
  assert.equal(drive(d,'continue'),'steps');
  assert.equal(drive(d,'continue',[4]),'breakpoint');
  d.resume('continue');
  d.pause();
  assert.equal(d.advance(new Set()),'pause');
  assert.equal(drive(d,'continue'),'end');
});

test('same position in different dimensions, copied and rewritten blocks never alias',()=>{
  const s=activated('chain a(pos=(0,0,0)):\n    /say hi\nchain b(pos=(0,0,0),dm=nether):\n    /say hi');
  const d=new DebugController(s);
  assert.equal(s.sourceAt([0,0,0])?.line,2);
  assert.equal(s.sourceAt([0,0,0],'nether')?.line,4);
  const original=s.world.getBlockData([0,0,0]);
  s.world.setBlockData([1,0,0],original);
  s.world.setBlockData([0,0,0],original);
  assert.equal(s.sourceAt([1,0,0]),undefined);
  assert.equal(s.sourceAt([0,0,0]),undefined);
  assert.equal(drive(d,'continue',[2,4]),'breakpoint');
  assert.equal(d.candidate?.dim,'nether');
  assert.equal(drive(d,'continue'),'end');
  assert.equal(d.last?.dim,'nether');
});

test('a conditional skip is distinct from failure and stepping keeps the prior result',()=>{
  const d=new DebugController(activated('chain a(pos=(0,0,0)):\n    /testfor @a\n    cb(conditional=true)\n    /say skipped\n    /say done'));
  assert.equal(drive(d,'continue',[4]),'breakpoint');
  assert.equal(d.last?.ok,false);
  assert.equal(drive(d,'next'),'step');
  assert.equal(d.last?.skipped,true);
  assert.equal(d.candidate?.command,'say done');
});
