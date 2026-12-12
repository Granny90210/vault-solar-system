// Tools: the timeline (replay how the vault grew), the path finder (shortest chain of links between two notes),
// the Vault Task Manager (statistics), and keyboard navigation (arrows / Tab / Enter).
const $ = s => document.querySelector(s);
const DAY = 864e5;

export function init(api) {
  const { THREE } = api;
  timeline(api, THREE);
  pathFinder(api, THREE);
  taskManager(api);
  keyboard(api);
}

// ================================================================= timeline
function timeline(api, THREE) {
  const bar = $('#timeline'), slider = $('#tl-slider'), dateEl = $('#tl-date'), playBtn = $('#tl-play'), hist = $('#tl-hist'), countEl = $('#tl-count');
  const tl = { on: false, playing: false, t0: 0, t1: 1, cut: 0, lastLaunch: 0, visibleCount: -1 };
  const bodies = () => [...api.notes.filter(n => n.kind !== 'sun')];
  const created = n => n.created || n.ctime || n.mtime;

  function range() {
    const ts = bodies().map(created).filter(Number.isFinite);
    tl.t0 = ts.length ? Math.min(...ts) : Date.now() - DAY;
    tl.t1 = Math.max(Date.now(), ...ts);
    if (tl.t1 - tl.t0 < DAY) tl.t0 = tl.t1 - DAY;      // everything born on one day: still give the slider some room
    // histogram of births along the slider
    const N = 60, counts = new Array(N).fill(0);
    for (const t of ts) counts[Math.min(N - 1, Math.floor(((t - tl.t0) / (tl.t1 - tl.t0)) * N))]++;
    const max = Math.max(1, ...counts);
    hist.innerHTML = counts.map(c => `<i style="height:${c ? 2 + (c / max) * 18 : 0}px"></i>`).join('');
  }
  const fmt = t => new Date(t).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' }) + (tl.t1 - tl.t0 < 3 * DAY ? ' ' + new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  function setCut(t, fromSlider) {
    tl.cut = Math.min(tl.t1, Math.max(tl.t0, t));
    if (!fromSlider) slider.value = Math.round(((tl.cut - tl.t0) / (tl.t1 - tl.t0)) * 1000);
    dateEl.textContent = fmt(tl.cut);
  }
  const visible = n => !tl.on || n.kind === 'sun' || created(n) <= tl.cut;

  function open() {
    if (tl.on) return close();
    tl.on = true;
    api.resetView();                 // watch the whole system grow
    range();
    setCut(tl.t0 + (tl.t1 - tl.t0) * 0.001);
    bar.classList.remove('hidden');
    for (const n of api.notes) n.tScale = visible(n) ? 1 : 0;
    for (const W of api.worlds) W.tScale = W.notes.some(visible) ? 1 : 0;
    api.pickFilter = o => (o.isWorld ? (o.tScale ?? 1) > 0.3 : visible(o));
    api.linkFilter = (A, B) => visible(A) && visible(B);
    api.beamFilter = (P, Q) => (P.tScale ?? 1) > 0.5 && (Q.tScale ?? 1) > 0.5;
    document.querySelectorAll('[data-action="timeline"]').forEach(el => el.classList.add('on'));
    play(true);
  }
  function close() {
    tl.on = false; tl.playing = false;
    bar.classList.add('hidden');
    for (const n of api.notes) delete n.tScale;
    for (const W of api.worlds) delete W.tScale;
    api.pickFilter = api.linkFilter = api.beamFilter = null;
    document.querySelectorAll('[data-action="timeline"]').forEach(el => el.classList.remove('on'));
    api.paint();
  }
  function play(on = !tl.playing) {
    tl.playing = on;
    if (on && tl.cut >= tl.t1 - 1) setCut(tl.t0);
    playBtn.classList.toggle('pressed', on);
    playBtn.title = on ? 'Pause' : 'Play';
    playBtn.querySelector('i').className = on ? 'tl-ico pause' : 'tl-ico play';
  }
  playBtn.onclick = () => play();
  $('#tl-start').onclick = () => { play(false); setCut(tl.t0); };
  $('#tl-end').onclick = () => { play(false); setCut(tl.t1); };
  $('#tl-close').onclick = close;
  slider.oninput = () => { play(false); setCut(tl.t0 + (slider.value / 1000) * (tl.t1 - tl.t0), true); };
  $('#tl-speed').onchange = () => {};

  api.onFrame.push(dt => {
    if (!tl.on) return;
    if (tl.playing) {
      const secs = +$('#tl-speed').value || 30;            // the whole history plays in this many seconds
      setCut(tl.cut + ((tl.t1 - tl.t0) / secs) * dt);
      if (tl.cut >= tl.t1) play(false);
    }
    let count = 0, changed = false;
    for (const n of api.notes) {
      const want = visible(n) ? 1 : 0;
      if (want) count++;
      const was = n.tScale ?? 1;
      if (want && was < 0.01 && n.kind !== 'sun') {
        n.launch = 0;                                       // newly born: fly out of the sun
        if (tl.playing && performance.now() - tl.lastLaunch > 350) { tl.lastLaunch = performance.now(); api.sfx.launch(); }
      }
      n.tScale = want ? 1 : Math.max(0, was - dt * 4);
      if ((was >= 0.5) !== (n.tScale >= 0.5)) changed = true;
    }
    for (const W of api.worlds) {
      const want = W.notes.some(visible) ? 1 : 0, was = W.tScale ?? 1;
      W.tScale = was + (want - was) * Math.min(1, dt * 5);
      if ((was >= 0.5) !== (W.tScale >= 0.5)) changed = true;
    }
    if (count !== tl.visibleCount) { tl.visibleCount = count; countEl.textContent = `${count - (api.data.home >= 0 ? 1 : 0)} of ${api.notes.length - (api.data.home >= 0 ? 1 : 0)} notes`; changed = true; }
    if (changed) api.paint();
  });
  api.onBuild.push(() => { if (tl.on) { range(); for (const n of api.notes) n.tScale = visible(n) ? 1 : 0; for (const W of api.worlds) W.tScale = W.notes.some(visible) ? 1 : 0; } });
  addEventListener('app:action', e => { if (e.detail === 'timeline') open(); });
  api.timeline = { open, close, get on() { return tl.on; } };
}

// ================================================================= path finder
function pathFinder(api, THREE) {
  const pf = { from: null, to: null, route: [], beams: [], group: null, dot: null };
  const fromIn = $('#path-from'), toIn = $('#path-to'), list = $('#path-list'), status = $('#path-status');
  combo(fromIn, $('#path-from-list'), n => { pf.from = n; });
  combo(toIn, $('#path-to-list'), n => { pf.to = n; });

  function combo(input, box, onPick) {
    let items = [], idx = 0;
    const show = () => {
      const q = input.value.trim().toLowerCase();
      items = api.notes.filter(n => !q || n.title.toLowerCase().includes(q) || n.rel.toLowerCase().includes(q))
        .sort((a, b) => (b.title.toLowerCase().startsWith(q) - a.title.toLowerCase().startsWith(q)) || b.degree - a.degree).slice(0, 10);
      idx = 0;
      box.innerHTML = '';
      items.forEach((n, k) => {
        const d = document.createElement('div');
        d.textContent = n.title;
        const s = document.createElement('small'); s.textContent = n.world ? n.world.name : 'Home'; d.append(s);
        if (!k) d.classList.add('active');
        d.onmousedown = ev => { ev.preventDefault(); pick(n); };
        box.append(d);
      });
      box.style.display = items.length && document.activeElement === input ? 'block' : 'none';
    };
    const pick = n => { input.value = n.title; onPick(n); box.style.display = 'none'; };
    input.addEventListener('input', () => { onPick(null); show(); });
    input.addEventListener('focus', show);
    input.addEventListener('blur', () => setTimeout(() => (box.style.display = 'none'), 120));
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length); [...box.children].forEach((c, k) => c.classList.toggle('active', k === idx)); }
      if (e.key === 'Enter') { e.preventDefault(); if (items[idx]) pick(items[idx]); else run(); }
    });
    input.setNote = n => { input.value = n ? n.title : ''; onPick(n); };
  }

  function bfs(a, b, avoidHubs) {
    const prev = new Map([[a.id, -1]]), q = [a.id];
    while (q.length) {
      const id = q.shift();
      if (id === b.id) break;
      for (const nb of api.neighbours(id)) {
        if (prev.has(nb)) continue;
        if (avoidHubs && nb !== b.id && api.isHub(api.notes[nb])) continue;
        prev.set(nb, id); q.push(nb);
      }
    }
    if (!prev.has(b.id)) return null;
    const out = [];
    for (let id = b.id; id !== -1; id = prev.get(id)) out.unshift(api.notes[id]);
    return out;
  }

  function run() {
    if (!pf.from || !pf.to) { status.textContent = 'Pick both notes first (type a name, then choose from the list).'; api.sfx.error(); return; }
    if (pf.from === pf.to) { status.textContent = 'Those are the same note.'; return; }
    const avoid = $('#path-avoid').checked;
    let route = bfs(pf.from, pf.to, avoid), viaHub = false;
    if (!route && avoid) { route = bfs(pf.from, pf.to, false); viaHub = !!route; }
    if (!route) {
      clear(false);
      status.textContent = `No chain of links connects these notes.`;
      api.sfx.error();
      return;
    }
    show(route);
    status.textContent = `${route.length - 1} jump${route.length === 2 ? '' : 's'}` + (viaHub ? ' (only possible through an index note)' : '') + '. Click a step to visit it.';
  }

  function show(route) {
    clear(false);
    if (api.timeline?.on) api.timeline.close();
    pf.route = route;
    const set = new Set(route.map(n => n.id));
    list.innerHTML = '';
    route.forEach((n, k) => {
      const li = document.createElement('li');
      li.innerHTML = `<b>${k + 1}.</b> `;
      li.append(n.title);
      const s = document.createElement('small'); s.textContent = n.world ? n.world.name : 'Home'; li.append(s);
      li.onclick = () => api.select(n.id, true);
      list.append(li);
    });
    api.noteOverride = n => (set.has(n.id) ? 2 : 0);
    api.worldOverride = W => (W.notes.some(n => set.has(n.id)) ? 1 : 0);
    api.linkFilter = () => false;
    api.beamFilter = () => false;
    // glowing route: one ribbon per jump, plus a spark that runs the whole way
    pf.group = new THREE.Group();
    api.system.add(pf.group);
    for (let k = 0; k < route.length - 1; k++) {
      const m = new THREE.Mesh(api.beamGeo, new THREE.ShaderMaterial({
        ...api.additive, side: THREE.DoubleSide, vertexShader: api.beamVert, fragmentShader: api.beamFrag,
        uniforms: { uA: { value: new THREE.Vector3() }, uB: { value: new THREE.Vector3() }, uC: { value: new THREE.Vector3() },
          uW: { value: 1.6 }, uK: { value: 2.2 }, uTime: api.uTime, uFocus: api.uFocus,
          uC1: { value: new THREE.Color('#fffb96') }, uC2: { value: new THREE.Color('#ff71ce') } },
      }));
      m.frustumCulled = false;
      pf.group.add(m);
      pf.beams.push({ m, a: route[k], b: route[k + 1] });
    }
    pf.dot = api.glowPoints(1, new Float32Array([1, 0.95, 0.6]), 40);
    pf.group.add(pf.dot);
    update();
    api.paint();
    const R = Math.max(40, ...route.map(n => n.pos.distanceTo(centroid()))) ;
    api.flyTo(centroid, R * 2.4 + 60);
    api.follow = null;
    api.sfx.whoosh();
    document.querySelectorAll('[data-action="pathfinder"]').forEach(el => el.classList.add('on'));
  }
  const _c = new THREE.Vector3();
  const centroid = () => { _c.set(0, 0, 0); for (const n of pf.route) _c.add(n.pos); return _c.multiplyScalar(1 / Math.max(1, pf.route.length)); };

  const _p = new THREE.Vector3();
  function update() {
    if (!pf.group) return;
    for (const bm of pf.beams) {
      const u = bm.m.material.uniforms;
      u.uA.value.copy(bm.a.pos); u.uB.value.copy(bm.b.pos);
      u.uC.value.copy(api.linkCtrl(bm.a.pos, bm.b.pos, bm.a, bm.b));
    }
    const hops = pf.beams.length, t = (api.uTime.value * 0.25) % 1 * hops, k = Math.min(hops - 1, Math.floor(t));
    const u = pf.beams[k].m.material.uniforms;
    api.bez(u.uA.value, u.uC.value, u.uB.value, t - k, _p);
    pf.dot.geometry.attributes.position.setXYZ(0, _p.x, _p.y, _p.z);
    pf.dot.geometry.attributes.position.needsUpdate = true;
  }
  api.onFrame.push(update);

  function clear(repaint = true) {
    if (pf.group) { api.system.remove(pf.group); pf.beams.forEach(b => b.m.material.dispose()); pf.dot.geometry.dispose(); }
    pf.group = null; pf.beams = []; pf.route = []; pf.dot = null;
    if (api.noteOverride) { api.noteOverride = api.worldOverride = null; if (!api.timeline?.on) api.linkFilter = api.beamFilter = null; }
    list.innerHTML = '';
    document.querySelectorAll('[data-action="pathfinder"]').forEach(el => el.classList.remove('on'));
    if (repaint) api.paint();
  }
  api.onBuild.push(() => {
    if (!pf.route.length) return;
    const rels = pf.route.map(n => n.rel);
    const again = rels.map(r => api.notes.find(n => n.rel === r));
    if (again.every(Boolean)) show(again); else clear();
  });

  $('#path-go').onclick = run;
  $('#path-clear').onclick = () => { clear(); status.textContent = 'Pick two notes to find the shortest chain of links between them.'; };
  $('#path-swap').onclick = () => { const a = pf.from, b = pf.to; fromIn.setNote(b); toIn.setNote(a); if (pf.route.length) run(); };
  $('#win-path').addEventListener('wm:close', () => clear());
  const openDlg = () => { window.WM.open('win-path'); if (!pf.from && api.selected >= 0) fromIn.setNote(api.notes[api.selected]); (pf.from ? toIn : fromIn).focus(); };
  addEventListener('app:action', e => { if (e.detail === 'pathfinder') openDlg(); });
  api.noteMenu.push(n => [
    { label: 'Path finder: start here', run: () => { fromIn.setNote(n); openDlg(); if (pf.to) run(); } },
    { label: 'Path finder: end here', run: () => { toIn.setNote(n); openDlg(); if (pf.from) run(); } },
  ]);
}

// ================================================================= Vault Task Manager
function taskManager(api) {
  const win = $('#win-stats');
  let tab = 'notes', fps = [], frames = 0, lastSample = performance.now();
  const sortState = {};

  api.onFrame.push((dt, now) => {
    frames++;
    if (now - lastSample >= 1000) {
      fps.push(Math.round((frames * 1000) / (now - lastSample)));
      if (fps.length > 60) fps.shift();
      frames = 0; lastSample = now;
      if (!win.classList.contains('hidden') && tab === 'perf') drawPerf();
    }
  });

  const td = v => `<td>${v}</td>`;
  function table(id, cols, rows, onPick) {
    const el = $('#' + id);
    const st = sortState[id] || { k: cols.findIndex(c => c.sort) , dir: -1 };
    sortState[id] = st;
    if (st.k >= 0) rows.sort((a, b) => { const x = a.v[st.k], y = b.v[st.k]; return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * st.dir; });
    el.innerHTML = `<thead><tr>${cols.map((c, k) => `<th data-k="${k}">${c.name}${st.k === k ? (st.dir < 0 ? ' ▼' : ' ▲') : ''}</th>`).join('')}</tr></thead><tbody>` +
      rows.map((r, i) => `<tr data-i="${i}">${r.cells.map(td).join('')}</tr>`).join('') + '</tbody>';
    el.querySelectorAll('th').forEach(th => (th.onclick = () => { const k = +th.dataset.k; st.dir = st.k === k ? -st.dir : -1; st.k = k; render(); }));
    el.querySelectorAll('tbody tr').forEach(tr => {
      tr.onclick = () => { el.querySelectorAll('tr.sel').forEach(x => x.classList.remove('sel')); tr.classList.add('sel'); };
      tr.ondblclick = () => onPick(rows[+tr.dataset.i]);
    });
  }
  const esc = api.esc;
  function render() {
    if (!api.data) return;
    const notes = api.notes.filter(n => n.kind !== 'sun'), worlds = api.worlds;
    const goNote = r => api.select(r.n.id, true), goWorld = r => api.focusOn(r.W);
    const ico = n => `<i class="ico ${n.kind === 'asteroid' ? 'ico-rock' : n.kind === 'rogue' ? 'ico-comet' : 'ico-planet'}" style="--pc:${n.world?.color[0] || '#ffd38a'}"></i>`;
    if (tab === 'notes') table('st-notes', [{ name: 'Note' }, { name: 'Planet' }, { name: 'Links', sort: 1 }, { name: 'Size' }, { name: 'Edited' }],
      notes.map(n => ({ n, v: [n.title, n.world?.name || '', n.degree, n.size, n.mtime], cells: [ico(n) + esc(n.title), esc(n.world?.name || 'Home'), n.degree, (n.size / 1024).toFixed(1) + ' KB', api.ago(n.mtime)] })), goNote);
    if (tab === 'unlinked') table('st-unlinked', [{ name: 'Note' }, { name: 'Planet' }, { name: 'Edited', sort: 1 }],
      notes.filter(n => n.degree === 0).map(n => ({ n, v: [n.title, n.world?.name || '', n.mtime], cells: [ico(n) + esc(n.title), esc(n.world?.name || ''), api.ago(n.mtime)] })), goNote);
    if (tab === 'broken') table('st-broken', [{ name: 'Note' }, { name: 'Links to (missing)', sort: 1 }, { name: 'Planet' }],
      notes.flatMap(n => (n.broken || []).map(b => ({ n, v: [n.title, b, n.world?.name || ''], cells: [ico(n) + esc(n.title), `<span class="broken">[[${esc(b)}]]</span>`, esc(n.world?.name || '')] }))), goNote);
    if (tab === 'planets') {
      const now = Date.now();
      table('st-planets', [{ name: 'Planet' }, { name: 'Type' }, { name: 'Notes', sort: 1 }, { name: 'New (30 days)' }, { name: 'Growth' }, { name: 'Last edit' }],
        worlds.map(W => {
          const fresh = W.notes.filter(n => now - (n.created || n.ctime) < 30 * DAY).length, g = fresh / Math.max(1, W.notes.length);
          return { W, v: [W.name, W.typeName, W.notes.length, fresh, g, W.lastEdit],
            cells: [`<i class="ico ico-world" style="--pc:${W.color[0]};--pc2:${W.color[1]}"></i>${esc(W.name)}`, W.typeName, W.notes.length, fresh, `<span class="meter"><i style="width:${Math.round(g * 100)}%"></i></span> ${Math.round(g * 100)}%`, api.ago(W.lastEdit)] };
        }), goWorld);
    }
    if (tab === 'perf') drawPerf();
    const notesN = notes.length, links = api.data.links.length;
    $('#st-status').innerHTML = `<span>Notes: ${notesN}</span><span>Links: ${links}</span><span>Planets: ${worlds.length}</span><span>Unlinked: ${notes.filter(n => n.degree === 0).length}</span>`;
  }

  // Task Manager style graphs: green lines on a black grid
  function graph(canvas, values, { max, bars = false, color = '#00ff5a' }) {
    const w = (canvas.width = canvas.clientWidth), h = (canvas.height = canvas.clientHeight), g = canvas.getContext('2d');
    g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#008040'; g.lineWidth = 1;
    for (let x = 0.5; x < w; x += 12) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    for (let y = 0.5; y < h; y += 12) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    if (!values.length) return;
    const m = max || Math.max(1, ...values);
    g.strokeStyle = g.fillStyle = color;
    if (bars) {
      const bw = w / values.length;
      values.forEach((v, i) => { const bh = (v / m) * (h - 4); g.fillRect(i * bw + 1, h - bh, Math.max(1, bw - 2), bh); });
    } else {
      g.lineWidth = 1.5; g.beginPath();
      values.forEach((v, i) => { const x = w - (values.length - 1 - i) * (w / 59), y = h - 2 - (v / m) * (h - 6); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.stroke();
    }
  }
  function drawPerf() {
    const notes = api.notes.filter(n => n.kind !== 'sun');
    const weeks = 26, now = Date.now(), per = new Array(weeks).fill(0);
    for (const n of notes) { const k = Math.floor((now - (n.created || n.ctime)) / (7 * DAY)); if (k >= 0 && k < weeks) per[weeks - 1 - k]++; }
    graph($('#st-growth'), per, { bars: true });
    graph($('#st-fps'), fps, { max: Math.max(60, ...fps), color: '#ffe14d' });
    $('#st-growth-v').textContent = `${per[weeks - 1]} this week · ${per.reduce((a, b) => a + b, 0)} in 6 months`;
    $('#st-fps-v').textContent = `${fps[fps.length - 1] || 0} fps`;
    const avg = notes.length ? (2 * api.data.links.length) / notes.length : 0;
    $('#st-counters').innerHTML = [['Notes', notes.length], ['Links', api.data.links.length], ['Links per note', avg.toFixed(1)], ['Planets', api.worlds.length],
      ['Broken links', notes.reduce((s, n) => s + (n.broken?.length || 0), 0)], ['Total size', (notes.reduce((s, n) => s + n.size, 0) / 1024).toFixed(0) + ' KB']]
      .map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
  }

  win.querySelectorAll('.tab[data-st]').forEach(t => t.addEventListener('click', () => {
    tab = t.dataset.st;
    win.querySelectorAll('.tab[data-st]').forEach(x => x.classList.toggle('on', x === t));
    win.querySelectorAll('.st-panel').forEach(p => p.classList.toggle('hidden', p.id !== 'stp-' + tab));
    render();
  }));
  win.addEventListener('wm:open', render);
  api.onBuild.push(() => { if (!win.classList.contains('hidden')) render(); });
  addEventListener('app:action', e => { if (e.detail === 'stats') { window.WM.open('win-stats'); render(); } });
}

// ================================================================= keyboard navigation
function keyboard(api) {
  // order: sun, then each planet followed by its moons, asteroids and rogue comets
  const flat = () => {
    const out = [];
    if (api.data.home >= 0) out.push(api.notes[api.data.home]);
    for (const W of api.worlds) out.push(W, ...W.moons, ...W.rocks, ...W.rogues);
    return out.filter(o => !api.pickFilter || api.pickFilter(o));
  };
  let cursor = null;
  function go(o) {
    if (!o) return;
    cursor = o;
    api.kbCursor = o;
    api.setHover(o);
    if (o.isWorld) { api.focusOn(o); }
    else {
      api.flyTo(() => o.pos, o.kind === 'sun' ? 230 : Math.max(o.kind === 'asteroid' ? 34 : 24, o.radius * 10));
      api.follow = o; api.focusWorld = o.world || null;
      api.sfx.click();
      api.paint();
    }
    document.querySelector('#status-main').textContent = (o.isWorld ? `Planet ${o.name}` : o.title) + '  —  ←/→ next, ↓ into planet, ↑ back out, Enter opens';
  }
  addEventListener('pointermove', () => { if (api.kbCursor) { api.kbCursor = null; } }, { passive: true });

  api.keyHooks.push(e => {
    const t = e.target;
    if (api.shipOn || e.ctrlKey || e.altKey || e.metaKey) return false;
    if (t.closest?.('input, textarea, select, [contenteditable], .window.dialog')) return false;
    if (!api.data || !api.worlds.length) return false;
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab', 'Enter', 'Home'];
    if (!keys.includes(e.key)) return false;
    if (e.key === 'Tab' && t !== document.body && t !== api.canvas && !t.closest?.('#win-galaxy')) return false;
    e.preventDefault();
    const cur = cursor && (cursor.isWorld ? api.worlds.includes(cursor) : api.notes.includes(cursor)) ? cursor : (api.selected >= 0 ? api.notes[api.selected] : api.focusWorld);
    const W = cur?.isWorld ? cur : cur?.world;
    const visibleWorlds = api.worlds.filter(x => !api.pickFilter || api.pickFilter(x));
    if (e.key === 'Home') return go(api.notes[api.data.home]), true;
    if (e.key === 'Enter') {
      if (!cur) return true;
      if (cur.isWorld) { const first = cur.notes.find(n => !api.pickFilter || api.pickFilter(n)); if (first) go(first); }
      else { api.kbCursor = null; api.select(cur.id, true); }
      return true;
    }
    if (e.key === 'Tab') {
      const list = flat(), k = list.indexOf(cur);
      return go(list[(k + (e.shiftKey ? -1 : 1) + list.length) % list.length]), true;
    }
    if (!cur || cur.kind === 'sun') {
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') go(visibleWorlds[0]);
      if (e.key === 'ArrowLeft') go(visibleWorlds[visibleWorlds.length - 1]);
      return true;
    }
    if (cur.isWorld) {
      const k = visibleWorlds.indexOf(cur);
      if (e.key === 'ArrowRight') go(visibleWorlds[(k + 1) % visibleWorlds.length]);
      if (e.key === 'ArrowLeft') go(visibleWorlds[(k - 1 + visibleWorlds.length) % visibleWorlds.length]);
      if (e.key === 'ArrowDown') { const first = [...cur.moons, ...cur.rocks, ...cur.rogues].find(n => !api.pickFilter || api.pickFilter(n)); if (first) go(first); }
      if (e.key === 'ArrowUp' && api.data.home >= 0) go(api.notes[api.data.home]);
      return true;
    }
    const sibs = [...W.moons, ...W.rocks, ...W.rogues].filter(n => !api.pickFilter || api.pickFilter(n)), k = sibs.indexOf(cur);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') go(sibs[(k + 1) % sibs.length]);
    if (e.key === 'ArrowLeft') go(sibs[(k - 1 + sibs.length) % sibs.length]);
    if (e.key === 'ArrowUp') go(W);
    return true;
  });
}
