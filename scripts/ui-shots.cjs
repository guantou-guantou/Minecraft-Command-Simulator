const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const out = process.env.SHOT_DIR || '/tmp/shots';
const prefix = process.env.SHOT_PREFIX || 'base';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  let win;
  for (let i = 0; i < 100 && !win; i++) { await sleep(200); win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index')); }
  if (!win) { console.log('SHOT no window'); app.exit(1); return; }
  const [sw, sh] = (process.env.SHOT_SIZE || '1600x950').split('x').map(Number); win.setSize(sw, sh);
  await sleep(2500);
  const js = (s) => win.webContents.executeJavaScript(s);
  const snap = async (name) => { const img = await win.webContents.capturePage(); fs.writeFileSync(`${out}/${prefix}-${name}.png`, img.toPNG()); console.log('SHOT', name); };
  // example script in the editor
  const demo = fs.readFileSync(process.env.SHOT_SCRIPT, 'utf8');
  await js(`(() => { const cm = document.querySelector('.docview[style*="flex"] .cm-editor').cmView; cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: ${JSON.stringify(demo)} } }); })()`);
  await sleep(1200);
  const click = (q) => js(`document.querySelector('.docview[style*="flex"] ${q}')?.click()`);
  const clickText = (q, re) => js(`[...document.querySelectorAll('.docview[style*="flex"] ${q}')].find((b) => /${re}/.test(b.textContent.trim()))?.click()`);
  await clickText('.toolbar button', '运行一次|Run once');
  await sleep(500);
  await click('.bottomtabs [data-tab="log"]');
  await sleep(300);
  await snap('main');
  const steps = [
    ['script', null, null, 'script'], ['world-view', 'world', '视图|View', 'world'], ['world-entities', 'world', '实体|Entities', 'world'], ['world-blocks', 'world', '方块|Blocks', 'world'],
    ['tools-fmbe', 'tools', 'FMBE', 'tools'], ['tools-particles', 'tools', '粒子|Particles', 'tools'], ['deliver-export', 'deliver', '导出文件|Export files', 'deliver'], ['deliver-import', 'deliver', '导入到游戏|Import to game', 'deliver'],
  ];
  for (const [name, cat, tab] of steps.map((x) => [x[0], x[1] ?? 'script', x[2]])) {
    await js(`(() => { const b = document.querySelector('.docview[style*="flex"] .activitybar [data-cat="${cat}"]'); if (b.getAttribute('aria-pressed') !== 'true') b.click(); })()`);
    await sleep(300);
    if (tab) await clickText('.sidetabs button', tab);
    await sleep(900);
    await snap(name);
  }
  for (const preset of ['debug', 'scene', 'write']) {
    await click(`.centerbar [data-preset="${preset}"]`);
    await sleep(900);
    await snap(`preset-${preset}`);
  }
  for (const tabId of ['problems', 'tests', 'console']) {
    await click(`.bottomtabs [data-tab="${tabId}"]`);
    await sleep(500);
    if (tabId === 'tests') { await clickText('.bottombody button', '运行全部测试|Run all tests'); await sleep(400); }
    await snap(`bottom-${tabId}`);
  }
  await js(`document.querySelector('.docview[style*="flex"] .activitybar [data-cat="world"]').click()`);
  await sleep(300);
  await clickText('.sidetabs button', '实体|Entities');
  await sleep(400);
  await click('.sidebody tbody tr');
  await sleep(500);
  await snap('inspect-entity');
  await clickText('.sidetabs button', '方块|Blocks');
  await sleep(400);
  await clickText('.sidebody tbody tr', 'command_block');
  await sleep(500);
  await snap('inspect-cmdblock');
  await clickText('.sidebody tbody tr', 'gold_block');
  await sleep(500);
  await snap('inspect-block');
  await clickText('.toolbar button', '^AI$');
  await sleep(600);
  await snap('ai');
  app.exit(0);
});
