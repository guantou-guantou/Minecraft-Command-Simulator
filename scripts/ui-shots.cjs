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
  if (process.env.SHOT_ZOOM) win.webContents.setZoomFactor(Number(process.env.SHOT_ZOOM));
  if (process.env.SHOT_LANG) {
    await js("document.querySelector('.starthelp button:last-child')?.click()");
    await js(`document.querySelector('[data-lang="${process.env.SHOT_LANG}"]')?.click()`);
    await js("document.querySelector('.startsettings')?.close()");
    await sleep(500);
  }
  const snap = async (name) => { const img = await win.webContents.capturePage(); fs.writeFileSync(`${out}/${prefix}-${name}.png`, img.toPNG()); console.log('SHOT', name); };
  // example script in the editor
  if (process.env.SHOT_IMPORT_FILE) {
    const { safeStorage } = require('electron');
    const core = require(require('node:path').join(process.cwd(), 'electron', 'importer-core.cjs'));
    const ctx = { userData: app.getPath('userData'), crypto: { isAvailable: () => safeStorage.isEncryptionAvailable(), encrypt: (x) => safeStorage.encryptString(x), decrypt: (b) => safeStorage.decryptString(b) } };
    core.acceptConsent(ctx);
    core.setEnabled(ctx, true);
    core.saveSession(ctx, { uid: '1', token: 't', displayName: 'tester' });
  }
  await snap('start');
  // Use an isolated --user-data-dir. Read only the bundled examples to populate Recent.
  if (process.env.SHOT_WELCOME) {
    const examples = ['demo', 'demo-android', 'entity-models'].map((n) => require('node:path').join(process.cwd(), 'examples', n + '.mcsim'));
    await js(`(async () => { for (const path of ${JSON.stringify(examples)}) await window.desktop.readFile(path); })()`);
    await js("document.querySelector('.tabnew').click()");
    await sleep(400);
    await snap('with-script');
    await js("document.querySelector('.tab[data-kind=welcome]').click()");
    await sleep(350);
    await snap('recent');
    win.setMinimumSize(480, 480);
    win.setSize(640, 640);
    await sleep(400);
    await snap('narrow');
    app.exit(0);
    return;
  }
  await js(`document.querySelector('.tabnew').click()`);
  await sleep(500);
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
  await clickText('.pane h3 .tools button', '编辑器选项|Editor options');
  await sleep(300);
  await js(`[...document.querySelectorAll('.docview[style*="flex"] .optpop label')].find((l) => /行尾标记|line end/i.test(l.textContent))?.querySelector('input')?.click()`);
  await sleep(300);
  await click('.centerbar');
  await sleep(300);
  await snap('eol');
  await js(`[...document.querySelectorAll('.docview[style*="flex"] .optpop label')].find((l) => /行尾标记|line end/i.test(l.textContent))?.querySelector('input')?.click()`);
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
  if (process.env.SHOT_IMPORT_FILE) {
    const setInput = (q, v) => js(`(() => { const el = document.querySelector('.docview[style*="flex"] ${q}'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, ${JSON.stringify(v)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await js(`(() => { const b = document.querySelector('.docview[style*="flex"] .activitybar [data-cat="deliver"]'); if (b.getAttribute('aria-pressed') !== 'true') b.click(); })()`);
    await sleep(300);
    await clickText('.sidetabs button', '导入到游戏|Import to game');
    await sleep(800);
    await setInput('.importer label:nth-of-type(2) input', '12345678');
    await setInput('input[placeholder="*.bdx / *.mcstructure"]', process.env.SHOT_IMPORT_FILE);
    await sleep(300);
    await snap('import-form');
    await clickText('.importer button.primary', '开始导入|Start|Import');
    await sleep(1500);
    await snap('import-confirm');
  }
  for (const [name, key] of [['both', 'End,ArrowLeft'], ['view', 'End'], ['write', 'Home']]) {
    for (const k of key.split(',')) await js(`document.querySelector('.docview[style*="flex"] .panetoggle').dispatchEvent(new KeyboardEvent('keydown', { key: '${k}', bubbles: true, cancelable: true }))`);
    await sleep(900);
    await snap(`split-${name}`);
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
  await click('.activitybar [data-cat="ai"]');
  await sleep(600);
  await snap('ai');
  app.exit(0);
});
