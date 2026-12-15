import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/language/parser.ts';
import { resolveProject } from '../src/project/project.ts';
import { binding, breakpointIndex, pointAt } from '../src/debug/breakpoints.ts';

const single=(s:string)=>breakpointIndex(parse(s))('',s);
test('bind main and chain commands on their first physical line, including function calls',()=>{
  const index=single(['# intro','/say main','chain go:', '    cb(mode=cha)','    /say one '+String.fromCharCode(92),
    '      more','    /function util','function util:','    /say body','test smoke:', '    run go'].join('\n'));
  const line=(n:number)=>index.lines.get(n)!;
  assert.deepEqual([...index.lines.values()].map(x=>x.count),[0,1,0,0,1,1,1,0,0,0,0]);
  assert.equal(line(6),line(5));
  assert.equal(pointAt('',line(6),index).line,5);
  assert.equal(line(7).virtual,6);
  assert.deepEqual([1,3,4,9,11].map(n=>line(n).reason),['empty','chain','cb','function','test']);
});

test('one source location can bind several generated command blocks',()=>{
  const index=single('chain a(pos=(0, 0, 0)):\n    while loop_1 tmp < 8:\n        /say aaa');
  assert.equal(index.lines.get(2)?.count,4);
  assert.equal(index.lines.get(3)?.count,1);
});

test('same basename and physical line have separate project node identities',()=>{
  const files:Record<string,string>={'main.mcsim':'include "a/lib.mcsim"\ninclude "b/lib.mcsim"',
    'a/lib.mcsim':'chain a:\n    /say shared','b/lib.mcsim':'chain b:\n    /say shared'};
  const project=resolveProject({version:1,entry:'main.mcsim'},f=>files[f]);
  const make=breakpointIndex(project.program,project);
  for(const [file,text] of Object.entries(files).slice(1)){
    const index=make(file,text);
    const site=index.lines.get(2)!;
    assert.equal(site.count,1);
    assert.equal(project.locate(site.virtual)?.file,file);
    assert.equal(project.nodes.get(site.virtual)?.[0].chain,file[0]);
  }
  assert.equal(make('unused.mcsim','/say unused').lines.get(1)?.count,0);
});

test('exact duplicates are unambiguous only with a matching revision or tracked edit',()=>{
  const text='/say first\n/say here';
  const src=single(text);
  const point=pointAt('',src.lines.get(2)!,src);
  assert.equal(binding(point,single('# moved\n'+text))?.physical,3);
  assert.equal(binding(point,single('/say first\n/say other')),undefined);
  const repeated=single(text+'\n/say here');
  assert.equal(binding(point,repeated),undefined);
  const second=pointAt('',repeated.lines.get(3)!,repeated);
  assert.equal(binding(second,repeated)?.physical,3);
  assert.equal(binding(second,src),undefined);
  assert.equal(binding({...point,deleted:true},single('/say here')),undefined);
  assert.equal(binding({...point,deleted:true},src)?.physical,2);
  assert.equal(binding(point,undefined),undefined);
});
