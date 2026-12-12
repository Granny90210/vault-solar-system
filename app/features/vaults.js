// Star systems: every vault you've opened is a distant glowing sun in the sky. Click one (or use Go > Star systems)
// to warp there. The Star Systems dialog adds and removes vaults.
const $ = s => document.querySelector(s);

export function init(api) {
  if (window.VSS_HOST) return;   // inside Obsidian the plugin shows one vault: the one you have open
  const { THREE } = api;
  const group = new THREE.Group();
  api.scene.add(group);
  const labels = $('#system-labels');
  let list = [], current = '', stars = [], warping = false;

  // a soft round glow texture for the distant suns
  const tex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'), grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.12, 'rgba(255,230,250,0.95)');
    grd.addColorStop(0.35, 'rgba(255,120,210,0.35)'); grd.addColorStop(1, 'rgba(120,40,255,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
    return new THREE.CanvasTexture(c);
  })();
  const hash = s => { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296; };
  const TINTS = ['#ff71ce', '#01cdfe', '#fffb96', '#b967ff', '#05ffa1', '#ff9e5e'];

  async function refresh() {
    try {
      const r = await (await fetch('/api/vaults')).json();
      list = r.list; current = r.current;
    } catch { return; }
    for (const st of stars) { group.remove(st.sprite); st.sprite.material.dispose(); st.label.remove(); }
    stars = list.filter(v => v.path !== current).map(v => {
      // on the far side of the system, just above the horizon, so they're in view from the home camera
      const h = hash(v.path.toLowerCase()), az = (h - 0.5) * 2.0, el = hash(v.path + 'e');
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, color: TINTS[Math.floor(h * 97) % TINTS.length], blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, transparent: true }));
      sprite.renderOrder = 5;
      sprite.userData.dir = new THREE.Vector3(Math.sin(az), 0, -Math.cos(az));
      sprite.userData.el = el;
      group.add(sprite);
      const label = document.createElement('div');
      label.className = 'system-label';
      label.innerHTML = `<b></b><small></small>`;
      label.querySelector('b').textContent = '✦ ' + v.name;
      label.querySelector('small').textContent = v.exists ? `${v.notes} notes · click to travel` : 'folder missing';
      label.onclick = () => travel(v.path);
      labels.append(label);
      return { v, sprite, label };
    });
    buildGo();
    if (!$('#win-systems').classList.contains('hidden')) renderDialog();
  }

  // keep the suns far out on the sky dome, centred on the camera so they never get closer
  const _p = new THREE.Vector3();
  api.onFrame.push(() => {
    const k = api.HOME_VIEW.pos.z / 900;               // grows with the system, like the scenery
    for (const st of stars) {
      st.sprite.position.copy(st.sprite.userData.dir).multiplyScalar(2050 * k);
      st.sprite.position.y = (120 + st.sprite.userData.el * 160) * k;
      st.sprite.scale.setScalar((90 + Math.sin(performance.now() / 700 + st.sprite.userData.el * 9) * 6) * k);
      const p = api.project(_p.copy(st.sprite.position));
      const show = p.front && !api.saver && api.state.labels && p.x > 0 && p.x < api.canvas.clientWidth && p.y > 0 && p.y < api.canvas.clientHeight;
      st.label.style.display = show ? '' : 'none';
      if (show) { st.label.style.left = p.x + 'px'; st.label.style.top = p.y + 14 + 'px'; }
    }
  });

  function buildGo() {
    const go = $('#go-menu');
    go.querySelectorAll('.sys-item, .sys-sep').forEach(x => x.remove());
    const sep = document.createElement('hr'); sep.className = 'sys-sep'; go.append(sep);
    for (const v of list) {
      const d = document.createElement('div');
      d.className = 'sys-item' + (v.path === current ? ' check radio on' : '');
      d.textContent = `✦ ${v.name}`;
      d.title = v.path;
      if (v.path !== current) d.onclick = () => travel(v.path);
      go.append(d);
    }
    const more = document.createElement('div'); more.className = 'sys-item'; more.textContent = 'Star systems…';
    more.onclick = () => openDialog();
    go.append(more);
  }

  async function travel(path) {
    if (warping || path === current) return;
    if (api.confirmLeave && !(await api.confirmLeave())) return;
    warping = true;
    api.ship?.on && api.ship.leave();
    api.timeline?.on && api.timeline.close();
    const st = stars.find(s => s.v.path === path);
    const warp = $('#warp');
    warp.classList.remove('hidden', 'out'); void warp.offsetWidth; warp.classList.add('in');
    api.sfx.launch();
    // fly towards that star while the streaks build
    if (st) {
      const target = st.sprite.position.clone();
      api.flyTo(() => target, 200);
    }
    api.follow = null;
    await new Promise(r => setTimeout(r, 1100));
    const r = await fetch('/api/vaults', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'switch', path }) });
    if (!r.ok) {
      const res = await r.json().catch(() => ({}));
      warp.classList.remove('in'); warp.classList.add('hidden'); warping = false;
      return window.WM.message(`Can't travel there.\n\n${res.error || r.statusText}`, { title: 'Star systems' });
    }
    window.WM.close('win-note');
    api.forget();
    await api.load({ quiet: true });
    // arrive from deep space
    api.camera.position.copy(api.HOME_VIEW.pos).multiplyScalar(3.2);
    api.controls.target.copy(api.HOME_VIEW.target);
    api.resetView();
    warp.classList.remove('in'); warp.classList.add('out');
    setTimeout(() => { warp.classList.add('hidden'); warping = false; }, 900);
    window.WM.balloon('Arrived', `Welcome to ${api.data.vault}: ${api.notes.length} notes in ${api.worlds.length} planets.`);
  }

  // ---------------------------------------------------------------- Star Systems dialog
  const box = $('#sys-list');
  let selPath = null;
  function renderDialog() {
    box.innerHTML = '';
    for (const v of list) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><i class="ico ico-sun"></i><span></span></td><td>${v.exists ? v.notes : '—'}</td><td class="path"></td>`;
      tr.querySelector('span').textContent = v.name + (v.path === current ? '  (you are here)' : '');
      tr.querySelector('.path').textContent = v.path;
      tr.classList.toggle('sel', v.path === selPath);
      tr.onclick = () => { selPath = v.path; renderDialog(); };
      tr.ondblclick = () => travel(v.path);
      box.append(tr);
    }
    $('#sys-travel').disabled = !selPath || selPath === current;
    $('#sys-remove').disabled = !selPath || selPath === current;
  }
  async function openDialog() { window.WM.open('win-systems'); await refresh(); renderDialog(); }
  $('#sys-travel').onclick = () => selPath && travel(selPath);
  $('#sys-remove').onclick = async () => {
    if (!selPath) return;
    const v = list.find(x => x.path === selPath);
    const a = await window.WM.ask(`Remove ${v.name} from your star systems?\n\nThis only takes it off the map. The vault folder and its notes are not touched.`, { title: 'Star systems', buttons: ['Remove', 'Cancel'], icon: 'warn' });
    if (a.button !== 'Remove') return;
    await fetch('/api/vaults', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'remove', path: selPath }) });
    selPath = null; refresh();
  };
  $('#sys-add').onclick = async () => {
    const a = await window.WM.ask('Folder of the Obsidian vault to add (the folder that contains .obsidian):', { title: 'Add a star system', input: '', buttons: ['Add', 'Cancel'], icon: 'info' });
    if (a.button !== 'Add' || !a.value.trim()) return;
    const r = await fetch('/api/vaults', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add', path: a.value.trim().replace(/^"|"$/g, '') }) });
    const res = await r.json().catch(() => ({}));
    if (!r.ok) return window.WM.message(`Couldn't add that vault.\n\n${res.error || r.statusText}`, { title: 'Star systems' });
    window.WM.balloon('New star system', 'It now shines in your sky. Click it to travel there.');
    refresh();
  };

  api.onBuild.push(() => refresh());
  addEventListener('app:action', e => { if (e.detail === 'systems') openDialog(); });
  api.spaceMenu.push(() => [{ label: 'Star systems…', run: openDialog }]);
  api.travel = travel;
}
