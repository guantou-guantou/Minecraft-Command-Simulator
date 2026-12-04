// 多尺寸自适应体检：给每套屏幕配置量关键布局指标，找出溢出/压缩问题
// 用法: pwsh 里先切 wm size/density 再跑 node scripts/adapt-metrics.mjs
// 输出: 一行 JSON（viewport、各行高度、溢出标记、导航条位置、编辑器可见高度）
const sql = `
(() => {
  const r = (sel) => { const e = document.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); const cs = getComputedStyle(e); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), disp: cs.display, of: cs.overflow, ofY: cs.overflowY }; };
  const cm = document.querySelector('.cm-editor'); const cmb = cm ? cm.getBoundingClientRect() : null;
  const editable = document.querySelector('.cm-content');
  const tb = document.querySelector('.toolbar');
  const nav = document.querySelector('.mobile-nav, .mnav');
  const actions = document.querySelector('.mactions');
  const tools = document.querySelector('.pane h3');
  const term = document.querySelector('.terminal');
  const over = [];
  document.querySelectorAll('.app *').forEach((e) => {
    const b = e.getBoundingClientRect();
    if (b.width === 0 || b.height === 0) return;
    if (b.right > innerWidth + 1 && getComputedStyle(e).position !== 'fixed') {
      const p = e.closest('.toolbar, .mactions, .pane h3, .tabbar, .scroll, .chainlist');
      if (!p) over.push((e.className || e.tagName).toString().slice(0, 40));
    }
  });
  return {
    vp: [innerWidth, innerHeight], dpr: window.devicePixelRatio,
    mobileClass: document.documentElement.classList.contains('mobile'),
    app: r('.app'), docview: r('.docview'), mainrow: r('.mainrow'), main: r('.main'),
    tabbar: r('.tabbar'), toolbar: r('.toolbar'), actions: r('.mactions'), tools: r('.pane h3'),
    nav: r('.mobile-nav, .mnav'), term: r('.terminal'),
    editor: cmb ? { y: Math.round(cmb.y), h: Math.round(cmb.height) } : null,
    editable: editable ? Math.round(editable.getBoundingClientRect().height) : null,
    scroll: { docH: document.documentElement.scrollHeight, clientH: document.documentElement.clientHeight },
    outside: over.slice(0, 8), navCount: document.querySelectorAll('.mobile-nav button, .mnav button').length,
    paneCount: document.querySelectorAll('.pane').length,
    visiblePanes: [...document.querySelectorAll('.pane')].filter((e) => e.offsetParent !== null).length,
  };
})()
`;
const res = await (async () => {
  const targets = await (await fetch('http://127.0.0.1:9222/json')).json();
  const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools://')) ?? targets[0];
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
  const id = 1;
  const out = await new Promise((resolve, reject) => {
    ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.id === id) resolve(m); };
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: sql, returnByValue: true } }));
    setTimeout(() => reject(new Error('timeout')), 15000);
  });
  ws.close();
  return out.result?.result?.value;
})();
console.log(JSON.stringify(res));
