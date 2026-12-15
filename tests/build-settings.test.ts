import {test} from 'node:test';
import assert from 'node:assert/strict';
import {configOf} from '../src/project/project.ts';
import {checkConfig, settingsOf, withSettings} from '../src/ui/buildSettings.ts';

const raw = {version:1, entry:'main.mcsim', tests:['tests/a.mcsim'], name:'Arena', custom:{key:42}};
const files = [raw.entry, ...raw.tests, 'src/game.mcsim'].map(name=>({name}));

test('BDX defaults include helper and cleanup, visual edits preserve unrelated project data', () => {
  const config = configOf(JSON.stringify(raw));
  const old = settingsOf(config);
  assert.deepEqual(old.targets,['bdx','commands','functions']);
  assert.equal(old.selfDestruct,true);
  assert.equal(old.entityCommands,true);
  const changed = withSettings(config, {...old, entry:'src/game.mcsim', targets:['bdx'], selfDestruct:false});
  assert.deepEqual(config,raw);
  assert.deepEqual(changed, {...raw, entry:'src/game.mcsim', build:{
    outDir:'build', targets:['bdx'], dimension:'overworld', requireTests:false,
    bdx:{entityCommands:true,selfDestruct:false},
  }});
  assert.equal(checkConfig(JSON.stringify(changed),files,true),'');
  assert.equal(settingsOf(configOf(JSON.stringify(changed))).selfDestruct,false);
});

test('both editors reject missing or conflicting sources, empty targets and unsafe output paths', () => {
  for (const change of [
    {entry:'missing.mcsim'}, {entry:raw.tests[0]}, {tests:['absent.mcsim']},
    {build:{targets:[]}}, {build:{targets:['unknown']}}, {build:{dimension:'dm21'}},
    ...['src','SRC','../out','.','/tmp',''].map(outDir=>({build:{outDir}})),
  ]) assert.ok(checkConfig(JSON.stringify({...raw,...change}),files,true));
  assert.equal(checkConfig(JSON.stringify({...raw,build:{outDir:'dist/maps'}}),files,true),'');
});

test('project settings round trip names, entry and test membership without losing extensions',()=>{
  const config=configOf(JSON.stringify(raw));
  const next=withSettings(config,{...settingsOf(config),name:'竞技场',entry:'src/game.mcsim',tests:['main.mcsim']});
  assert.equal(next.name,'竞技场');
  assert.deepEqual(next.tests,['main.mcsim']);
  assert.equal(next.entry,'src/game.mcsim');
  assert.deepEqual(config,raw);
  assert.equal(checkConfig(JSON.stringify(next),files,true),'');
  const minimal=configOf(JSON.stringify({version:1,entry:'main.mcsim'}));
  const saved=JSON.parse(JSON.stringify(withSettings(minimal,settingsOf(minimal))));
  assert.equal(saved.name,undefined);
  assert.equal(saved.tests,undefined);
});
