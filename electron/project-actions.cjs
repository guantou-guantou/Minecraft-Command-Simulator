const fs = require('node:fs');
const path = require('node:path');
const { decodeText, encodeText, atomicWrite } = require('./lib.cjs');

function write(file, edit) {
  const raw = fs.readFileSync(file, 'utf8');
  const {content,eol} = decodeText(raw);
  if (content !== edit.before) throw Error('File changed: ' + edit.name);
  atomicWrite(fs,file,(raw.startsWith('\uFEFF') ? '\uFEFF' : '') + encodeText(edit.after,eol));
  return () => atomicWrite(fs,file,raw);
}

// Only move directories whose entire contents were visible in the project tree.
function inspect(file) {
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) throw Error('Symbolic link: ' + file);
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(file)) {
      if (name === '.DS_Store' && fs.lstatSync(path.join(file,name)).isFile()) continue;
      if (['.git','.svn','node_modules'].includes(name.toLowerCase())) throw Error('Reserved folder: '+name);
      inspect(path.join(file,name));
    }
  } else if (!stat.isFile() || !/\.mcsim$/i.test(file)) throw Error('Folder contains non-project files: '+file);
  return stat;
}

function transfer(root, action, target) {
  const {moves, edits, copy} = action;
  const under = (s, dir) => s === dir || s.startsWith(dir+'/');
  const destinations = new Set();
  const pairs = moves.map(({from,to}) => {
    const a = target(root,from,false,true), b = target(root,to,false,true);
    if (fs.existsSync(b) || destinations.has(b.toLowerCase()) ||
        moves.some(m => under(to.toLowerCase(),m.from.toLowerCase()) || (m.from !== from && under(from,m.from))))
      throw Error('Invalid or occupied destination: '+to);
    destinations.add(b.toLowerCase());
    if (inspect(a).isFile() && !/\.mcsim$/i.test(to)) throw Error('Expected .mcsim');
    return {a,b,to};
  });
  const undo = [];
  try {
    for (const {a,b,to} of pairs) {
      target(root,to,true,true);
      if (copy) {
        undo.push(() => fs.rmSync(b,{recursive:true,force:true}));
        fs.cpSync(a,b,{recursive:true,force:false,errorOnExist:true});
      } else {
        fs.renameSync(a,b);
        undo.push(() => fs.renameSync(b,a));
      }
    }
    for (const e of edits) {
      const m = moves.find(m => under(e.name,m.from));
      if (copy && !m) throw Error('Invalid copy edit');
      const file = target(root,m ? m.to + e.name.slice(m.from.length) : e.name);
      undo.push(write(file,e));
    }
  } catch (e) {
    for (const restore of undo.reverse()) restore();
    throw e;
  }
}

// Ask the OS to trash a selection in one operation. Preserve relative paths
// inside the bundle, including when several scripts share a basename.
async function trashSelection(root, names, target, trashItem) {
  const files = names.map(name => target(root,name,false,true));
  for (const f of files) inspect(f);
  if (files.length === 0) return;
  if (files.length === 1) return trashItem(files[0]);
  const stage = fs.mkdtempSync(path.join(root,'.mcsim-stage-'));
  const bundle = path.join(stage,path.basename(root)+'-selection');
  const moved = [];
  try {
    for (const file of files) {
      const dest = path.join(bundle,path.relative(root,file));
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.renameSync(file,dest);
      moved.push([file,dest]);
    }
    await trashItem(bundle);
  } catch (error) {
    const failed = [];
    for (const [file,dest] of moved.reverse()) {
      try {
        if (fs.lstatSync(file,{throwIfNoEntry:false})) throw Error('File was recreated');
        fs.renameSync(dest,file);
      } catch { failed.push(file); }
    }
    if (failed.length) throw Error('请从以下备份目录手动还原 ' + bundle + '\n' + failed.join('\n'));
    throw error;
  } finally {
    // Remove only empty directories. Never erase files left by a failed restore.
    for (const [,dest] of moved) {
      for (let dir=path.dirname(dest); dir!==stage; dir=path.dirname(dir)) {
        try { fs.rmdirSync(dir); } catch { break; }
      }
    }
    try { fs.rmdirSync(stage); } catch { /* backups remain */ }
  }
}

function register(ipcMain, roots, target, snapshot) {
  const {shell,clipboard} = require('electron');
  const builder = () => import('../dist-project/build.mjs');
  const check = root => {
    if (!roots.has(root) || fs.realpathSync(root)!==root) throw Error('Open the project folder first');
  };
  function previewFile(preview) {
    const { Worker } = require('node:worker_threads');
    return new Promise((resolve,reject) => {
      const worker = new Worker(path.join(__dirname,'project-worker.cjs'),{workerData:{preview},execArgv:[]});
      worker.once('message',resolve);
      worker.once('error',reject);
      worker.once('exit',code=>reject(Error('Preview worker exited '+code)));
    });
  }
  ipcMain.handle('structure:preview', (_,file,digest) => {
    if (typeof file!=='string' || !path.isAbsolute(file) || !/\.(bdx|mcstructure)$/i.test(file))
      throw Error('请选择 BDX 或 MCStructure 文件的完整路径');
    return previewFile({file,digest});
  });
  const busy = new Set();
  const jobs = new Map();
  ipcMain.handle('project:cancel', (event, root, id) => {
    const job = jobs.get(root);
    if (!job || job.id !== id || job.sender !== event.sender) return false;
    // 0 computing, 1 publishing (never interrupt), 2 cancelled.
    if (Atomics.compareExchange(job.gate, 0, 0, 2) !== 0) return false;
    void job.worker.terminate();
    return true;
  });
  ipcMain.handle('project:build', async ({sender}, root, expected, id) => {
    check(root);
    if (busy.has(root)) throw Error('正在构建');
    busy.add(root);
    try {
      const { Worker } = require('node:worker_threads');
      const gate = new Int32Array(new SharedArrayBuffer(4));
      const start = Date.now();
      const worker = new Worker(path.join(__dirname,'project-worker.cjs'),{workerData:{root, expected, gate},execArgv:[]});
      jobs.set(root, {sender, worker, gate, id});
      return await new Promise((resolve,reject) => {
        worker.on('message', ({progress, result}) => {
          if (Atomics.load(gate, 0) === 2) return;
          if (result) resolve(result);
          else if (!sender.isDestroyed()) sender.send('project:progress', {id, progress});
        });
        worker.once('error',reject);
        worker.once('exit',code=>{
          if (Atomics.load(gate, 0) === 2)
            resolve({ok:false, cancelled:true, outDir:'', ms:Date.now()-start, problems:[], tests:[], warnings:[]});
          else reject(Error('Build worker exited '+code));
        });
      });
    } finally { jobs.delete(root); busy.delete(root); }
  });
  ipcMain.handle('project:command',async (_,root,op,name) => {
    check(root);
    if (op === 'copyPath') { clipboard.writeText(name); return ''; }
    if (busy.has(root) && op==='clean') throw Error('正在构建');
    const file = name ? target(root,name,false,true) : root;
    if (op === 'reveal') {
      if (fs.statSync(file).isDirectory()) return shell.openPath(file);
      shell.showItemInFolder(file);
      return '';
    }
    const api = await builder();
    const out = api.configOf(fs.readFileSync(target(root,'mcsim.json'),'utf8')).build?.outDir ?? 'build';
    const receipt = api.readReceipt(root,out);
    if (op === 'clean' && out===name) { api.publish(root,out,new Map()); return ''; }
    const key = name.slice(out.length+1);
    if (!name.startsWith(out+'/') || !receipt || !Object.hasOwn(receipt.files,key)) throw Error('Not a build output');
    if (op === 'scene' || op === 'handoff') {
      const scene = receipt.scenes.find(s => key === 'scene.' + s.target);
      if (!scene || !/^scene\.(bdx|mcstructure)$/.test(key)) throw Error('Unknown structure');
      if (op === 'handoff') {
        const digest = receipt.files[key];
        if (!fs.statSync(file).isFile()) throw Error('结构文件不可用');
        const hash = require('node:crypto').createHash('sha256');
        for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
        if (hash.digest('hex') !== digest) throw Error('构建产物已修改，请重新构建');
        return {file,digest,scene};
      }
      return previewFile({file,digest:receipt.files[key],scene});
    }
    const size = fs.statSync(file).size;
    if (op === 'copyFile') { clipboard.writeText(file); return ''; }
    if (/\.(bdx|mcstructure)$/.test(name)) return size+' bytes\n'+JSON.stringify(receipt.scenes.find(s=>name.endsWith('.'+s.target)),null,2);
    const fd = fs.openSync(file,'r');
    try {
      const bytes = Buffer.alloc(Math.min(size,131072));
      fs.readSync(fd,bytes);
      return bytes.toString()+(size>bytes.length ? '\n…' : '');
    } finally { fs.closeSync(fd); }
  });
  ipcMain.handle('project:files',async (_,root,entry,action,revision) => {
    check(root);
    if (action) {
      if (busy.has(root)) throw Error('正在构建');
      const before = snapshot(root,entry);
      if (revision !== before.revision) throw Error('磁盘文件有变化，请刷新后重试');
      if (action.kind==='create') fs.writeFileSync(target(root,action.name,true),'',{flag:'wx'});
      else if (action.kind==='mkdir') fs.mkdirSync(target(root,action.name,true,true));
      else if (action.kind==='rename') transfer(root,action,target);
      else if (action.kind==='edit') {
        const file = target(root,action.name);
        if (action.name==='mcsim.json' && !fs.existsSync(file) && !action.before)
          fs.writeFileSync(file,action.after,{flag:'wx'});
        else write(file,action);
      }
      else if (action.kind==='trash') {
        busy.add(root);
        try { await trashSelection(root,action.names,target,file=>shell.trashItem(file)); }
        finally { busy.delete(root); }
      }
    }
    const data = snapshot(root,entry);
    try {
      const api = await builder();
      const out = api.configOf(data.raw).build?.outDir ?? 'build';
      const receipt = api.readReceipt(root,out);
      if (receipt) {
        const inputs = new Map(data.files.map(f=>[f.name, encodeText(f.content,f.eol)]));
        inputs.set('mcsim.json',data.raw);
        data.receipt = receipt;
        data.outdated = Object.entries(receipt.inputs).some(([name,digest])=>
          !inputs.has(name) || api.hash(inputs.get(name))!==digest)
          || Object.keys(receipt.files).some(n=>!fs.existsSync(api.safeJoin(root,out+'/'+n)));
      }
    } catch { /* A broken configuration is still editable. */ }
    return data;
  });
}
module.exports = { register, transfer, trashSelection };
