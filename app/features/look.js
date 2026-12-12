// Look: colour schemes (recolour both the 3D scene and the Vault98 windows), performance mode (laptops, battery),
// and File > Save picture (a clean high-resolution render saved to Pictures\Vault Solar System).
const $ = s => document.querySelector(s);

// hue: rotate every colour (radians) · mix: blend towards a 3-stop gradient map by brightness · sat: saturation after
export const SCHEMES = {
  vaporwave: { name: 'Vaporwave', hue: 0, mix: 0, sat: 1, stops: ['#000000', '#808080', '#ffffff'] },
  outrun: { name: 'Outrun', hue: 0.75, mix: 0.3, sat: 1.15, stops: ['#0a1a24', '#ff4f1f', '#ffe08a'] },
  miami: { name: 'Miami', hue: -0.35, mix: 0.3, sat: 1.1, stops: ['#061a3a', '#ff4fa3', '#7ff7ea'] },
  midnight: { name: 'Midnight', hue: 2.2, mix: 0.6, sat: 0.9, stops: ['#01020c', '#2338a8', '#a9c8ff'] },
  mono: { name: 'Monochrome CRT', hue: 0, mix: 1, sat: 1, stops: ['#000a02', '#14a03a', '#c8ffbe'] },
};

export function init(api) {
  const { THREE, composer, renderer, store } = api;
  const hex = c => new THREE.Color(c);

  // ---------------------------------------------------------------- colour schemes
  const grade = new api.ShaderPass({
    uniforms: { tDiffuse: { value: null }, uHue: { value: 0 }, uMix: { value: 0 }, uSat: { value: 1 },
      uS: { value: hex('#000') }, uM: { value: hex('#888') }, uH: { value: hex('#fff') } },
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uHue, uMix, uSat; uniform vec3 uS, uM, uH; varying vec2 vUv;
      vec3 hueRot(vec3 c, float a){ const vec3 k = vec3(.57735); float ca = cos(a), sa = sin(a); return c*ca + cross(k, c)*sa + k*dot(k, c)*(1. - ca); }
      void main(){
        vec4 c = texture2D(tDiffuse, vUv);
        vec3 col = max(hueRot(c.rgb, uHue), 0.);
        float l = clamp(dot(col, vec3(.299, .587, .114)), 0., 1.);
        vec3 g = l < .5 ? mix(uS, uM, l*2.) : mix(uM, uH, (l - .5)*2.);
        col = mix(col, g, uMix);
        col = mix(vec3(dot(col, vec3(.299, .587, .114))), col, uSat);
        gl_FragColor = vec4(col, c.a); }`,
  });
  composer.addPass(grade);
  function applyScheme(key = store.data.scheme || 'vaporwave') {
    const s = SCHEMES[key] || SCHEMES.vaporwave;
    const u = grade.uniforms;
    u.uHue.value = s.hue; u.uMix.value = s.mix; u.uSat.value = s.sat;
    u.uS.value.set(s.stops[0]); u.uM.value.set(s.stops[1]); u.uH.value.set(s.stops[2]);
    grade.enabled = key !== 'vaporwave';
    document.body.dataset.scheme = key;
    document.querySelectorAll('[data-scheme]').forEach(el => el.classList.toggle('on', el.dataset.scheme === key));
  }
  applyScheme();
  store.on(p => { if (p === 'scheme') applyScheme(); });
  addEventListener('app:scheme', e => store.set('scheme', e.detail));
  document.addEventListener('click', e => { const el = e.target.closest('.dropdown [data-scheme]'); if (el) store.set('scheme', el.dataset.scheme); });

  // ---------------------------------------------------------------- performance mode
  const PR = api.PR;
  let onBattery = false;
  function applyPerf() {
    const mode = store.data.perf || 'auto';
    const on = mode === 'on' || (mode === 'auto' && onBattery);
    if (on === api.perfActive) return;
    api.perfActive = on;
    renderer.setPixelRatio(on ? 1 : PR);
    composer.setPixelRatio(on ? 0.75 : PR);
    api.frameCap = on ? 1000 / 30 : 0;
    api.applySettings();          // floor: mirror ocean off while saving power
    api.resize();
    $('#tray-perf').classList.toggle('hidden', !on);
    $('#tray-perf').title = on ? (mode === 'on' ? 'Performance mode is on' : 'On battery: performance mode is on') : '';
    document.querySelectorAll('[data-perf]').forEach(el => el.classList.toggle('on', el.dataset.perf === mode));
    if (on && mode === 'auto') window.WM.balloon('Performance mode', 'Running on battery, so Vault Solar System is saving power: 30 fps, lighter glow, grid floor.');
  }
  navigator.getBattery?.().then(b => {
    const upd = () => { onBattery = !b.charging; applyPerf(); };
    b.addEventListener('chargingchange', upd);
    upd();
  }).catch(() => {});
  api.perfActive = false;
  applyPerf();
  store.on(p => { if (p === 'perf') applyPerf(); });
  document.addEventListener('click', e => { const el = e.target.closest('.dropdown [data-perf]'); if (el) store.set('perf', el.dataset.perf); });
  $('#tray-perf').onclick = () => window.dispatchEvent(new CustomEvent('app:action', { detail: 'settings-look' }));

  // settings dialog: Appearance tab
  const S = id => document.getElementById(id);
  $('#win-settings').addEventListener('wm:open', () => {
    S('set-scheme').value = store.data.scheme || 'vaporwave';
    S('set-perf').value = store.data.perf || 'auto';
    S('set-battery').textContent = navigator.getBattery ? (onBattery ? 'Running on battery now.' : 'Plugged in now.') : '';
  });
  const applyDlg = () => { store.set('scheme', S('set-scheme').value); store.set('perf', S('set-perf').value); };
  S('set-apply').addEventListener('click', applyDlg);
  S('set-ok').addEventListener('click', applyDlg);
  addEventListener('app:action', e => {
    if (e.detail !== 'settings-look') return;
    window.dispatchEvent(new CustomEvent('app:action', { detail: 'settings' }));
    setTimeout(() => document.querySelector('#settings-tabs [data-tab="t-look"]')?.click(), 0);
  });

  // ---------------------------------------------------------------- save picture
  async function savePicture() {
    const size = document.querySelector('input[name="pic-size"]:checked')?.value || 'x2';
    const cw = api.canvas.clientWidth, ch = api.canvas.clientHeight;
    let w, h;
    if (size === 'x2') { const k = Math.min(2, 3840 / cw, 2160 / ch); w = Math.round(cw * k); h = Math.round(ch * k); }
    else [w, h] = size.split('x').map(Number);
    window.WM.close('win-picture');
    $('#status-main').textContent = `Rendering a ${w}×${h} picture…`;
    await new Promise(r => setTimeout(r, 30));

    const k = h / Math.max(1, ch * renderer.getPixelRatio());    // point sprites are sized in pixels: scale them with the picture
    const touched = [];
    api.scene.traverse(o => { const u = o.material?.uniforms?.uPR; if (u && !touched.includes(u)) { touched.push(u); u._was = u.value; u.value *= k; } });
    const hideUi = $('#pic-clean').checked;
    const wasLinks = api.state.links;
    if (hideUi && wasLinks) api.setToggle('links', false);
    const prevPR = renderer.getPixelRatio();
    let url = null;
    try {
      renderer.setPixelRatio(1);
      composer.setPixelRatio(1);
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      api.camera.aspect = w / h; api.camera.updateProjectionMatrix();
      composer.render();
      url = renderer.domElement.toDataURL('image/png');
    } finally {
      touched.forEach(u => (u.value = u._was));
      renderer.setPixelRatio(api.perfActive ? 1 : prevPR);
      composer.setPixelRatio(api.perfActive ? 0.75 : prevPR);
      if (hideUi && wasLinks) api.setToggle('links', true);
      api.resize();
    }
    const r = await fetch('/api/picture', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ png: url }) });
    const res = await r.json().catch(() => ({}));
    if (!r.ok) return window.WM.message(`Could not save the picture.\n\n${res.error || r.statusText}`);
    $('#status-main').textContent = `Saved ${res.file}`;
    api.sfx.ding();
    const SHOW = window.VSS_HOST ? 'Open picture' : 'Show in Explorer';
    const a = await window.WM.ask(`Saved a ${w}×${h} picture to:\n\n${res.file}`, { title: 'Save picture', buttons: ['OK', SHOW], icon: 'info' });
    if (a.button === SHOW) fetch('/api/showfile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ file: res.file }) });
  }
  $('#pic-save').onclick = savePicture;
  addEventListener('app:action', e => { if (e.detail === 'picture') window.WM.open('win-picture'); });
  api.spaceMenu.push(() => [{ label: 'Save picture…', run: () => window.WM.open('win-picture') }]);
}
