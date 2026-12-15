const fs = require('node:fs');
const path = require('node:path');
const { decodeText, encodeText, atomicWrite } = require('./lib.cjs');

// Project operations only use paths relative to the directory picked by the user.
// Links are not traversed, including in the parent of a newly created file.
const ignored = (part) => ['.git', 'node_modules', '.svn'].includes(part.toLowerCase());
function target(root, name, mkdir = false, any = false) {
  if (typeof name !== 'string' || (!any && !/\.mcsim$/i.test(name) && name !== 'mcsim.json') || /[\\:"\r\n\0]/.test(name))
    throw Error('Invalid project file');
  let here = root;
  if (fs.realpathSync(root) !== root) throw Error('Project directory changed');
  const parts = name.split('/');
  for (const [i, part] of parts.entries()) {
    if (!part || part === '.' || part === '..' || ignored(part)) throw Error('Invalid relative path');
    here = path.join(here, part);
    const stat = fs.lstatSync(here, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw Error('Symbolic link in project path: ' + name);
    if (i < parts.length - 1 && !stat && mkdir) fs.mkdirSync(here);
    if (i === parts.length - 1 && stat && !any && !stat.isFile()) throw Error('Not a file: ' + name);
  }
  return here;
}

function snapshot(root, entry) {
  const files = [], directories = [];
  function walk(dir, prefix) {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + item.name;
      if (item.isDirectory() && !ignored(item.name) && !item.name.startsWith('.mcsim-stage-')) {
        directories.push(name);
        walk(path.join(dir, item.name), name + '/');
      }
      if (item.isFile() && /\.mcsim$/i.test(name)) {
        const file = target(root, name);
        files.push({ name, path: file, ...decodeText(fs.readFileSync(file, 'utf8')) });
      }
    }
  }
  walk(root, '');
  const config = target(root, 'mcsim.json');
  const raw = !entry && fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : null;
  const revision = require('node:crypto').createHash('sha256').update(JSON.stringify([directories,raw,files])).digest('hex');
  return { root, entry, raw, files, directories, revision };
}

function create(root, name, content = '') {
  fs.writeFileSync(target(root, name, true), content, { flag: 'wx' });
}

function rename(root, action) {
  require('./project-actions.cjs').transfer(root,action,target);
}

function register({ ipcMain, dialog, window, tr, remember, recent }) {
  const roots = new Set();
  let watch, timer;
  require('./project-actions.cjs').register(ipcMain, roots, target, snapshot);
  ipcMain.handle('project:choose-output', async (_event, root) => {
    if (!roots.has(root) || fs.realpathSync(root) !== root) throw Error('Open the project folder first');
    const result = await dialog.showOpenDialog(window(), { defaultPath: root, properties: ['openDirectory'] });
    if (result.canceled) return null;
    const name = path.relative(root, fs.realpathSync(result.filePaths[0])).split(path.sep).join('/');
    if (!name || name.startsWith('../') || name === '..' || path.isAbsolute(name))
      throw Error(tr('outputInside'));
    target(root, name, false, true);
    return name;
  });
  ipcMain.handle('project:open', async (_event, kind, known) => {
    const choose = async (options) => {
      const r = await dialog.showOpenDialog(window(), options);
      return r.canceled ? null : r.filePaths[0];
    };
    const dir = known && recent().includes(known) ? known :
      await choose({ properties: ['openDirectory', 'createDirectory'], title: tr(kind === 'new' ? 'newProject' : 'openProject') });
    if (!dir) return null;
    const root = fs.realpathSync(dir);
    let entry;
    const config = target(root, 'mcsim.json');
    if (!fs.existsSync(config)) {
      const choice = dialog.showMessageBoxSync(window(), {
        message: tr('noConfig'), detail: root, buttons: [tr('selectEntry'), tr('createConfig'), tr('cancel')], cancelId: 2, defaultId: kind === 'new' ? 1 : 0,
      });
      if (choice === 2) return null;
      if (choice === 0) {
        const picked = await choose({ defaultPath: root, properties: ['openFile'], filters: [{ name: 'MC Simulator', extensions: ['mcsim'] }] });
        if (!picked) return null;
        entry = path.relative(root, picked).split(path.sep).join('/');
        target(root, entry);
      } else {
        if (!fs.existsSync(target(root, 'main.mcsim'))) create(root, 'main.mcsim', 'chain start:\n    /say Hello\n');
        const build = kind === 'new' ? { targets: ['bdx', 'commands', 'functions'] } : undefined;
        create(root, 'mcsim.json', JSON.stringify({ version: 1, name: path.basename(root), entry: 'main.mcsim', tests: [], build }, null, 2) + '\n');
      }
    }
    const data = snapshot(root, entry);
    roots.add(root);
    watch?.close();
    try {
      watch = fs.watch(root,{recursive:true,persistent:false},() => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const win = window();
          if (win && !win.isDestroyed()) win.webContents.send('project:changed',root);
        },250);
      });
      watch.on('error', () => watch.close());
    } catch { /* Focus refresh and manual refresh are still available. */ }
    if (!entry) remember(root);
    return data;
  });
  ipcMain.handle('project:dependency', (_event, owner, relative) => {
    if (!/\.mcsim$/i.test(relative)) throw Error('Expected .mcsim');
    const file = target(fs.realpathSync(path.dirname(owner)), relative);
    return { name: relative, path: file, ...decodeText(fs.readFileSync(file, 'utf8')) };
  });
}
module.exports = { register, target, create, rename, snapshot };
