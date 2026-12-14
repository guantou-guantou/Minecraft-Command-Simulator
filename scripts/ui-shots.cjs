const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const out = process.env.SHOT_DIR || '/tmp/shots';
const prefix = process.env.SHOT_PREFIX || 'base';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  let win;
  for (let i = 0; i < 100 && !win; i++) { await sleep(200); win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('index')); }
  if (!win) { console.log('SHOT no window'); app.exit(1); return; }
  win.setSize(1600, 950);
  await sleep(2500);
  const js = (s) => win.webContents.executeJavaScript(s);
  const snap = async (name) => { const img = await win.webContents.capturePage(); fs.writeFileSync(`${out}/${prefix}-${name}.png`, img.toPNG()); console.log('SHOT', name); };
  // example script in the editor
  const demo = fs.readFileSync(process.env.SHOT_SCRIPT, 'utf8');
  await js(`(() => { const cm = document.querySelector('.docview[style*="flex"] .cm-editor').cmView; cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: ${JSON.stringify(demo)} } }); })()`);
  await sleep(1200);
  await js(`[...document.querySelectorAll('.toolbar button')].find((b) => b.textContent === '运行一次' || b.textContent === 'Run once')?.click()`);
  await sleep(500);
  await snap('main');
  for (const title of ['View', 'Import', 'Tests', 'Structures', 'FMBE']) {
    await js(`[...document.querySelectorAll('.toolbar button')].find((b) => /${title === 'View' ? '视图|View' : title === 'Import' ? '导入|Import' : title === 'Tests' ? '测试|Tests' : title === 'Structures' ? '结构|Structures' : 'FMBE'}/.test(b.textContent))?.click()`);
    await sleep(900);
    await snap(title.toLowerCase());
  }
  app.exit(0);
});
