// Settings + remembered UI state. Saved to the server (config.json) so it survives restarts in the app or a browser.
export const DEFAULTS = {
  toggles: { spin: true, links: true, labels: true, comets: true, grid: true, activity: true, landmarks: true, scanlines: true, rogues: true },
  hiddenWorlds: [],   // planets (folder keys) taken off the map with Hide planet; notes are untouched
  worldSeed: 0,        // 0 = the classic look; File → Regenerate picks another
  moonMax: 6,          // a folder keeps this many best-connected notes as moons...
  beltMin: 13,         // ...once it has at least this many notes; the rest form an asteroid belt
  orbitSpeed: 1,
  bloom: 0.7,
  floor: 'grid',       // 'grid' | 'ocean'
  screensaver: { enabled: true, minutes: 3 },
  sound: { enabled: true, ambient: false, volume: 0.6, pitchFollow: true },
  tag: '',
  windows: {},
  camera: null,
};

const clone = o => JSON.parse(JSON.stringify(o));
function merge(dst, src) {
  for (const k of Object.keys(src || {})) {
    if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k]) && dst[k] && typeof dst[k] === 'object') merge(dst[k], src[k]);
    else dst[k] = src[k];
  }
  return dst;
}

const listeners = new Set();
let saveTimer = null;
export const store = {
  data: clone(DEFAULTS),
  get(path) { return path.split('.').reduce((o, k) => o?.[k], this.data); },
  set(path, value, { silent = false } = {}) {
    const keys = path.split('.'), last = keys.pop();
    const obj = keys.reduce((o, k) => (o[k] ??= {}), this.data);
    if (JSON.stringify(obj[last]) === JSON.stringify(value)) return;
    obj[last] = value;
    if (!silent) listeners.forEach(fn => fn(path, value));
    this.save();
  },
  on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const body = JSON.stringify(this.data);
      if (!window.VSS_HOST) try { localStorage.setItem('vss-state', body); } catch {}
      fetch('/api/state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).catch(() => {});
    }, 500);
  },
  async load() {
    let saved = null;
    try { saved = await (await fetch('/api/state')).json(); } catch {}
    if ((!saved || !Object.keys(saved).length) && !window.VSS_HOST) { try { saved = JSON.parse(localStorage.getItem('vss-state') || 'null'); } catch {} }
    if (saved) merge(this.data, saved);
    return this.data;
  },
  reset(path) { this.set(path, clone(path.split('.').reduce((o, k) => o?.[k], DEFAULTS))); },
};
export const ready = store.load();
