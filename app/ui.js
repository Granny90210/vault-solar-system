// Vault98 window manager: dragging, focus, min/max/close, taskbar, start menu, menus, dialogs, tray.
import { store, ready } from './store.js';
import { sfx } from './audio.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const desktop = $('#desktop');
const tasks = $('#tasks');
let z = 20;

// ---------------------------------------------------------------- window state (remembered between launches)
const REMEMBER = ['win-galaxy', 'win-note'];
let restored = false; // never save before the saved layout has been applied
function saveWindows() {
  if (!restored) return;
  const out = {};
  for (const id of REMEMBER) {
    const w = document.getElementById(id);
    out[id] = {
      left: w.style.left, top: w.style.top, width: w.style.width, height: w.style.height,
      maximized: w.classList.contains('maximized'), minimized: w.classList.contains('minimized'),
      hidden: w.classList.contains('hidden'),
    };
  }
  store.set('windows', out);
}
ready.then(() => {
  const saved = store.data.windows || {};
  for (const id of REMEMBER) {
    const s = saved[id], w = document.getElementById(id);
    if (!s || !w) continue;
    for (const k of ['left', 'top', 'width', 'height']) if (s[k]) w.style[k] = s[k];
    if (s.left) w.style.right = 'auto';
    w.classList.toggle('maximized', !!s.maximized);
    if (id === 'win-galaxy') w.classList.toggle('minimized', !!s.minimized);
  }
  // inside an Obsidian tab the main window starts maximized, so the solar system fills the tab
  if (window.VSS_HOST && !saved['win-galaxy']) document.getElementById('win-galaxy')?.classList.add('maximized');
  window.dispatchEvent(new Event('resize'));
  syncTaskbar();
  restored = true;
});
let resizeSave = null;
const ro = new ResizeObserver(() => { clearTimeout(resizeSave); resizeSave = setTimeout(saveWindows, 400); });
REMEMBER.forEach(id => ro.observe(document.getElementById(id)));

// ---------------------------------------------------------------- focus / open / close
function focus(win) {
  $$('.window').forEach(w => w.classList.toggle('active', w === win));
  if (win) win.style.zIndex = ++z + (win.classList.contains('dialog') ? 1000 : 0); // dialogs stay above normal windows
  syncTaskbar();
}
function open(id) {
  const w = document.getElementById(id);
  if (!w) return;
  const wasHidden = w.classList.contains('hidden');
  w.classList.remove('hidden', 'minimized');
  focus(w);
  if (wasHidden && w.classList.contains('dialog')) sfx.open();
  window.dispatchEvent(new Event('resize'));
  w.dispatchEvent(new CustomEvent('wm:open'));
  saveWindows();
}
function close(id) {
  const w = typeof id === 'string' ? document.getElementById(id) : id;
  w.classList.add('hidden');
  w.classList.remove('active');
  w.dispatchEvent(new CustomEvent('wm:close'));
  focusTop();
  saveWindows();
}
function minimize(w) { w.classList.add('minimized'); w.classList.remove('active'); focusTop(); saveWindows(); }
function focusTop() {
  const vis = $$('.window').filter(w => !w.classList.contains('hidden') && !w.classList.contains('minimized'));
  vis.sort((a, b) => (+b.style.zIndex || 0) - (+a.style.zIndex || 0));
  focus(vis[0] || null);
}

// ---------------------------------------------------------------- message box, balloon, context menu
function message(text, { title = 'Vault Solar System', icon = 'error' } = {}) {
  $('#msg-title').textContent = title;
  $('#msg-text').textContent = text;
  $('#msg-icon').className = 'msg-icon' + (icon === 'info' ? ' info' : '');
  if (icon === 'error') sfx.error(); else sfx.ding();
  open('win-msg');
  $('#msg-ok').focus();
}
let balloonTimer = null;
function balloon(title, text) {
  const b = $('#balloon');
  $('#balloon-title').textContent = title;
  $('#balloon-text').textContent = text;
  b.classList.remove('hidden');
  b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
  clearTimeout(balloonTimer);
  balloonTimer = setTimeout(() => b.classList.add('hidden'), 5000);
}
$('#balloon').onclick = () => $('#balloon').classList.add('hidden');

const ctx = $('#ctxmenu');
function contextMenu(x, y, items) {
  ctx.innerHTML = '';
  for (const it of items) {
    if (it === '-') { ctx.append(document.createElement('hr')); continue; }
    const d = document.createElement('div');
    if (it.bold) { const b = document.createElement('b'); b.textContent = it.label; d.append(b); } else d.textContent = it.label;
    if (it.disabled) d.className = 'disabled';
    else d.onclick = () => { hideContext(); sfx.click(); it.run(); };
    ctx.append(d);
  }
  ctx.classList.add('open');
  const r = ctx.getBoundingClientRect();
  ctx.style.left = Math.min(x, innerWidth - r.width - 4) + 'px';
  ctx.style.top = Math.min(y, innerHeight - r.height - 4) + 'px';
}
function hideContext() { ctx.classList.remove('open'); }

// Question box: ask(text, { title, input: 'default value' | undefined, buttons: ['OK', 'Cancel'] }) -> Promise<{ button, value }>
let askDone = null;
function ask(text, { title = 'Vault Solar System', input, buttons = ['OK', 'Cancel'], icon = 'question' } = {}) {
  askDone?.({ button: null });
  $('#ask-title').textContent = title;
  $('#ask-text').textContent = text;
  $('#ask-icon').className = 'msg-icon ' + icon;
  const field = $('#ask-input');
  field.classList.toggle('hidden', input === undefined);
  field.value = input ?? '';
  const row = $('#ask-buttons');
  row.innerHTML = '';
  return new Promise(resolve => {
    askDone = r => { askDone = null; resolve(r); };
    buttons.forEach((label, k) => {
      const b = document.createElement('button');
      b.className = 'btn'; b.textContent = label;
      b.onclick = () => { const r = { button: label, value: field.value }; askDone = null; close('win-ask'); resolve(r); };
      row.append(b);
      if (k === 0) b.dataset.default = '1';
    });
    sfx.ding();
    open('win-ask');
    if (input !== undefined) { field.focus(); field.select(); } else row.firstChild.focus();
  });
}
$('#ask-input').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#ask-buttons [data-default]')?.click(); } });
$('#win-ask').addEventListener('wm:close', () => askDone?.({ button: null }));

window.WM = { open, close, focus, message, balloon, contextMenu, hideContext, ask };

// ---------------------------------------------------------------- taskbar
function syncTaskbar() {
  tasks.innerHTML = '';
  for (const w of $$('.window')) {
    if (w.classList.contains('hidden') || w.classList.contains('dialog')) continue;
    const b = document.createElement('button');
    b.className = 'btn' + (w.classList.contains('active') ? ' pressed' : '');
    const label = w.querySelector('.title-bar-text span')?.textContent || w.dataset.task;
    b.innerHTML = `<i class="ico ${w.dataset.ico || ''}"></i>`;
    b.append(label);
    b.onclick = () => {
      if (w.classList.contains('minimized')) { w.classList.remove('minimized'); focus(w); window.dispatchEvent(new Event('resize')); saveWindows(); }
      else if (w.classList.contains('active')) minimize(w);
      else focus(w);
    };
    tasks.append(b);
  }
}
new MutationObserver(syncTaskbar).observe(desktop, { subtree: true, attributes: true, attributeFilter: ['class'], characterData: true, childList: true });

// ---------------------------------------------------------------- dragging by the title bar
desktop.addEventListener('pointerdown', e => {
  const win = e.target.closest('.window');
  if (win) focus(win);
  const bar = e.target.closest('.title-bar');
  if (!bar || e.target.closest('button') || win.classList.contains('maximized')) return;
  const r = win.getBoundingClientRect(), d = desktop.getBoundingClientRect();
  const ox = e.clientX - r.left, oy = e.clientY - r.top;
  win.style.right = 'auto';
  const move = ev => {
    win.style.left = Math.min(Math.max(ev.clientX - ox - d.left, -r.width + 60), d.width - 60) + 'px';
    win.style.top = Math.min(Math.max(ev.clientY - oy - d.top, 0), d.height - 24) + 'px';
  };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); saveWindows(); };
  addEventListener('pointermove', move); addEventListener('pointerup', up);
});
desktop.addEventListener('dblclick', e => {
  const bar = e.target.closest('.title-bar');
  if (bar && !e.target.closest('button')) {
    const w = bar.closest('.window');
    if (!w.classList.contains('dialog')) { w.classList.toggle('maximized'); window.dispatchEvent(new Event('resize')); saveWindows(); }
  }
  const icon = e.target.closest('.icon');
  if (icon) activate(icon);
});

function activate(el) {
  if (el.dataset.open) open(el.dataset.open);
  if (el.dataset.action) window.dispatchEvent(new CustomEvent('app:action', { detail: el.dataset.action }));
  if (el.dataset.toggle) window.dispatchEvent(new CustomEvent('app:toggle', { detail: el.dataset.toggle }));
  if (el.dataset.floor) store.set('floor', el.dataset.floor);
  if (el.dataset.winClose) close(el.dataset.winClose);
}

document.addEventListener('click', e => {
  if (!e.target.closest('#ctxmenu')) hideContext();
  if (!e.target.closest('#volume-pop') && !e.target.closest('#tray-sound')) $('#volume-pop').classList.add('hidden');
  const ctl = e.target.closest('[data-win]');
  if (ctl) {
    sfx.click();
    const w = ctl.closest('.window'), a = ctl.dataset.win;
    if (a === 'min') minimize(w);
    if (a === 'max') { w.classList.toggle('maximized'); window.dispatchEvent(new Event('resize')); saveWindows(); }
    if (a === 'close') close(w);
    return;
  }
  // Menus: click to open, hover to switch while one is open
  const menuHead = e.target.closest('.menu > span');
  const openMenu = $('.menu.open');
  if (menuHead) {
    const m = menuHead.parentElement, was = m.classList.contains('open');
    $$('.menu.open').forEach(x => x.classList.remove('open'));
    if (!was) { m.classList.add('open'); sfx.click(); }
    return;
  }
  if (openMenu) openMenu.classList.remove('open');

  const sm = $('#startmenu');
  if (e.target.closest('#start')) { sm.classList.toggle('hidden'); $('#start').classList.toggle('pressed', !sm.classList.contains('hidden')); sfx.click(); return; }
  if (!e.target.closest('#startmenu')) { sm.classList.add('hidden'); $('#start').classList.remove('pressed'); }

  const act = e.target.closest('[data-open],[data-action],[data-toggle],[data-win-close],[data-floor]');
  if (act && !act.classList.contains('icon') && !act.classList.contains('disabled')) {
    if (act.tagName !== 'BUTTON' || !act.classList.contains('tb')) sfx.click();
    activate(act);
    sm.classList.add('hidden'); $('#start').classList.remove('pressed');
  }
  const icon = e.target.closest('.icon');
  $$('.icon').forEach(i => i.classList.toggle('sel', i === icon));
});
document.addEventListener('mouseover', e => {
  const head = e.target.closest('.menu > span');
  const cur = $('.menu.open');
  if (head && cur && cur !== head.parentElement) { cur.classList.remove('open'); head.parentElement.classList.add('open'); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && document.activeElement?.classList.contains('icon')) activate(document.activeElement);
  if (e.key === 'Escape') {
    $$('.menu.open').forEach(x => x.classList.remove('open'));
    $('#startmenu').classList.add('hidden'); hideContext();
    const dlg = $$('.window.dialog').find(w => !w.classList.contains('hidden') && w.classList.contains('active'));
    if (dlg) close(dlg);
  }
});

// ---------------------------------------------------------------- tabs inside dialogs
document.addEventListener('click', e => {
  const tab = e.target.closest('.tab[data-tab]');
  if (!tab) return;
  const strip = tab.parentElement;
  $$('.tab', strip).forEach(t => t.classList.toggle('on', t === tab));
  $$('.tab[data-tab]', strip).forEach(t => document.getElementById(t.dataset.tab).classList.toggle('hidden', t !== tab));
});

// ---------------------------------------------------------------- tray volume pop-up
const trayBtn = $('#tray-sound');
function syncTray() {
  const s = store.data.sound;
  trayBtn.classList.toggle('muted', !s.enabled);
  $('#pop-volume').value = s.volume;
  $('#pop-ambient').checked = s.ambient;
  $('#pop-mute').checked = !s.enabled;
}
trayBtn.onclick = () => { syncTray(); $('#volume-pop').classList.toggle('hidden'); };
$('#pop-volume').oninput = e => store.set('sound.volume', +e.target.value);
$('#pop-ambient').onchange = e => store.set('sound.ambient', e.target.checked);
$('#pop-mute').onchange = e => store.set('sound.enabled', !e.target.checked);
ready.then(syncTray);
store.on(p => p.startsWith('sound') && syncTray());

// ---------------------------------------------------------------- shut down / exit
window.addEventListener('app:action', e => {
  if (e.detail === 'shutdown') $('#shutdown').classList.remove('hidden');
  if (e.detail === 'exit') { saveWindows(); store.save(); setTimeout(() => window.close(), 150); }
});
$('#shutdown').onclick = () => $('#shutdown').classList.add('hidden');

// Clock
const clock = $('#clock');
const tick = () => (clock.textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
tick(); setInterval(tick, 10000);

syncTaskbar();

export {};   // marks this file as an ES module (it shares nothing; it sets up window.WM)
