// Notepad editing: F2 / Edit > Edit note switches the viewer to a text box, Ctrl+S saves to the vault,
// [[links]] you type are drawn in the sky straight away, and checkboxes in the viewer tick in the file.
// Also: new notes (right-click a planet > New note…, or File > New note…) launch into orbit as fresh moons.
const $ = s => document.querySelector(s);

export function init(api) {
  const view = $('#note-text'), area = $('#note-edit'), title = $('#note-title');
  const ed = { rel: null, base: 0, saved: '', editing: false, preview: [] };

  const cur = () => (api.selected >= 0 ? api.notes[api.selected] : null);
  const dirty = () => ed.editing && area.value !== ed.saved;
  const setTitle = () => { const n = cur(); if (n) title.textContent = `${dirty() ? '*' : ''}${n.base}.md - Notepad${ed.editing ? ' [editing]' : ''}`; };

  // Notepad got a note: keep our edit going if it's the same file, otherwise reset
  api.onNote.push((n, text) => {
    if (ed.rel === n.rel && ed.editing) {
      if (!dirty() && text !== ed.saved) { area.value = ed.saved = text; }     // changed outside, nothing typed: follow it
      ed.base = n.mtime;
      showEditor(true);
    } else {
      ed.rel = n.rel; ed.base = n.mtime; ed.saved = text; ed.editing = false;
      area.value = text;
      showEditor(false);
    }
    setTitle();
  });

  function showEditor(on) {
    view.classList.toggle('hidden', on);
    area.classList.toggle('hidden', !on);
    $('#menu-edit-toggle').textContent = on ? 'View formatted' : 'Edit note';
  }
  function startEdit() {
    const n = cur();
    if (!n) return;
    ed.editing = true;
    showEditor(true);
    setTitle();
    area.focus();
  }
  function stopEdit() {
    const n = cur();
    ed.editing = false;
    showEditor(false);
    if (n) api.renderNote(n, area.value);
    clearPreview();
    setTitle();
  }

  async function save({ force = false } = {}) {
    const n = cur();
    if (!n || !ed.editing) return true;
    const text = area.value;
    const r = await fetch('/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rel: n.rel, text, base: ed.base, force }) });
    const res = await r.json().catch(() => ({}));
    if (r.status === 409) {
      const a = await window.WM.ask(`'${n.base}.md' was changed outside Notepad since you opened it.\n\nSave your version anyway and replace those changes?`, { title: 'Notepad', buttons: ['Overwrite', 'Cancel'], icon: 'warn' });
      return a.button === 'Overwrite' ? save({ force: true }) : false;
    }
    if (!r.ok) { window.WM.message(`Could not save ${n.rel}.\n\n${res.error || r.statusText}`, { title: 'Notepad' }); return false; }
    ed.saved = text; ed.base = res.mtime;
    setTitle();
    $('#status-main').textContent = `Saved ${n.rel}`;
    api.sfx.ding();
    api.load({ quiet: true });          // new links and the moon's size update right away (the file watcher would too)
    return true;
  }

  // Ask before throwing away unsaved typing (closing Notepad or picking another note)
  async function confirmLeave() {
    if (!dirty()) return true;
    const n = cur();
    const a = await window.WM.ask(`Save changes to ${n ? n.base + '.md' : 'this note'}?`, { title: 'Notepad', buttons: ['Yes', 'No', 'Cancel'], icon: 'warn' });
    if (a.button === 'Yes') return save();
    if (a.button === 'No') { area.value = ed.saved; stopEdit(); return true; }
    return false;
  }
  api.confirmLeave = confirmLeave;
  api.beforeSelect = async id => !cur() || api.notes[id]?.rel === ed.rel || confirmLeave();
  addEventListener('beforeunload', e => { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });

  area.addEventListener('input', () => { setTitle(); schedulePreview(); });
  area.addEventListener('keydown', e => {
    if (e.key === 'Tab') { e.preventDefault(); document.execCommand('insertText', false, '\t'); }
    if (e.key === 'Escape') { e.stopPropagation(); if (!dirty()) stopEdit(); }
  });

  // Ticking a checkbox in the formatted view writes it to the file
  view.addEventListener('change', async e => {
    const box = e.target.closest('input[type=checkbox][data-line]');
    const n = cur();
    if (!box || !n) return;
    const lines = ed.saved.replace(/\r\n?/g, '\n').split('\n'), k = +box.dataset.line;
    if (!lines[k]) return;
    lines[k] = lines[k].replace(/\[([ xX\/-])\]/, box.checked ? '[x]' : '[ ]');
    const eol = /\r\n/.test(ed.saved) ? '\r\n' : '\n';
    area.value = lines.join(eol);
    ed.editing = true;
    const ok = await save();
    ed.editing = false;
    if (!ok) { box.checked = !box.checked; area.value = ed.saved; }
    box.closest('li')?.classList.toggle('done', box.checked);
    setTitle();
  });

  // ---------------------------------------------------------------- live link preview while typing
  let previewTimer = null;
  function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(preview, 450); }
  function preview() {
    const n = cur();
    if (!n || !ed.editing) return;
    const targets = new Set();
    for (const m of area.value.matchAll(/\[\[([^\]|#^]+)/g)) {
      const hit = api.resolveLink(n, m[1].trim(), false);
      if (hit && hit !== n) targets.add(hit.id);
    }
    const L = api.data.links;
    const have = new Set(L.filter(([a, b]) => a === n.id || b === n.id).map(([a, b]) => (a === n.id ? b : a)));
    const add = [...targets].filter(t => !have.has(t));
    const prevKey = ed.preview.map(p => p[1]).join(',');
    if (add.join(',') === prevKey) return;
    clearPreview(false);
    ed.preview = add.map(t => [n.id, t]);
    L.push(...ed.preview);
    api.rebuildLinks();
    if (add.length) $('#status-main').textContent = `New link${add.length > 1 ? 's' : ''} drawn: ${add.map(t => api.notes[t].title).join(', ')} (save to keep)`;
  }
  function clearPreview(rebuild = true) {
    if (!ed.preview.length) return;
    const L = api.data.links;
    for (const p of ed.preview) { const k = L.indexOf(p); if (k >= 0) L.splice(k, 1); }
    ed.preview = [];
    if (rebuild) api.rebuildLinks();
  }
  api.onBuild.push(() => { ed.preview = []; });   // a rescan brings the real links

  // ---------------------------------------------------------------- new notes
  async function newNote(W) {
    if (!(await confirmLeave())) return;
    const where = W ? W.name : api.data.vault;
    const folder = W ? W.notes[0]?.folder ?? '' : '';
    const a = await window.WM.ask(`Name for the new note in ${where}:`, { title: 'New note', input: 'Untitled', buttons: ['Create', 'Cancel'], icon: 'info' });
    if (a.button !== 'Create' || !a.value.trim()) return;
    const r = await fetch('/api/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ folder, name: a.value.trim() }) });
    const res = await r.json().catch(() => ({}));
    if (!r.ok) return window.WM.message(`Could not create the note.\n\n${res.error || r.statusText}`, { title: 'New note' });
    await api.load({ quiet: true });
    const n = api.notes.find(x => x.rel === res.rel);
    if (!n) return;
    await api.select(n.id, true);
    startEdit();
    area.setSelectionRange(area.value.length, area.value.length);
  }
  api.newNote = newNote;
  api.worldMenu.push(W => [{ label: 'New note here…', run: () => newNote(W) }]);
  api.noteMenu.push(n => [{ label: 'Edit in Notepad', run: async () => { await api.select(n.id, true); startEdit(); } }]);
  api.spaceMenu.push(() => [{ label: 'New note…', run: () => newNote(api.focusWorld) }]);

  addEventListener('app:action', async e => {
    const a = e.detail;
    if (a === 'edittoggle') ed.editing ? (dirty() ? (await confirmLeave()) && stopEdit() : stopEdit()) : startEdit();
    if (a === 'save') save();
    if (a === 'newnote') newNote(api.focusWorld || (cur()?.world ?? null));
  });
  // closing Notepad with unsaved text asks first
  const closeBtn = document.querySelector('#win-note [data-win="close"]');
  closeBtn.addEventListener('click', async e => {
    if (!dirty()) return;
    e.stopImmediatePropagation(); e.preventDefault();
    if (await confirmLeave()) { stopEdit(); window.WM.close('win-note'); }
  }, true);
  document.querySelector('#win-note').addEventListener('wm:close', () => { if (!dirty()) { ed.editing = false; showEditor(false); clearPreview(); } });

  api.keyHooks.push(e => {
    if (e.key === 'F2' && cur()) { e.preventDefault(); ed.editing ? stopEdit() : startEdit(); return true; }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'n' || e.key === 'N')) { e.preventDefault(); newNote(api.focusWorld || (cur()?.world ?? null)); return true; }
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S') && ed.editing) { e.preventDefault(); save(); return true; }
    return false;
  });
}
