// Answers the solar system's /api/... requests inside Obsidian, using Obsidian's vault API instead of a server.
// Mirrors server.js route by route; the note parsing itself is shared (core.js).
const { TFile, TFolder, FileSystemAdapter, normalizePath } = require('obsidian');
const core = require('./core.js');

const ok = json => ({ status: 200, json });
const fail = (status, error) => ({ status, json: { error } });

class Backend {
  constructor(plugin) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.cache = null;
    this.listeners = new Set();
    this.hiddenSig = '';
  }

  // ------------------------------------------------------------ notes
  hiddenFolders() {
    return (this.plugin.settings.hiddenFolders || '').split(/\r?\n/).map(s => normalizePath(s.trim())).filter(s => s && s !== '/');
  }
  // notes in folders Obsidian itself doesn't index (e.g. inside .obsidian), read straight through the adapter
  async hiddenFiles() {
    const out = [], adapter = this.app.vault.adapter;
    const visit = async (dir, depth) => {
      if (depth > 12) return;
      let list;
      try { list = await adapter.list(dir); } catch { return; }
      for (const f of list.files) if (f.toLowerCase().endsWith('.md')) out.push(f);
      for (const d of list.folders) await visit(d, depth + 1);
    };
    for (const dir of this.hiddenFolders()) await visit(dir, 0);
    return out;
  }
  async entries() {
    const vault = this.app.vault, adapter = vault.adapter, entries = [];
    for (const rel of await this.hiddenFiles()) {
      try {
        const [text, st] = await Promise.all([adapter.read(rel), adapter.stat(rel)]);
        entries.push({ rel, text, stat: { mtime: st.mtime, ctime: st.ctime } });
      } catch {}
    }
    const files = vault.getMarkdownFiles().sort((a, b) => a.path.localeCompare(b.path));
    for (const f of files) {
      try { entries.push({ rel: f.path, text: await vault.cachedRead(f), stat: { mtime: f.stat.mtime, ctime: f.stat.ctime } }); } catch {}
    }
    return entries;
  }
  vaultPath() {
    const a = this.app.vault.adapter;
    return a instanceof FileSystemAdapter ? a.getBasePath() : this.app.vault.getName();
  }
  async scan() {
    this.cache = core.buildGraph(await this.entries(), { vault: this.app.vault.getName(), vaultPath: this.vaultPath() });
    return this.cache;
  }
  async note(id) { if (!this.cache) await this.scan(); return this.cache.notes[Number(id)]; }
  async noteByRel(rel) { if (!this.cache) await this.scan(); return this.cache.notes.find(n => n.rel === rel); }
  async read(rel) {
    const f = this.app.vault.getAbstractFileByPath(rel);
    return f instanceof TFile ? this.app.vault.cachedRead(f) : this.app.vault.adapter.read(rel);
  }

  // ------------------------------------------------------------ live updates
  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(type, payload) { this.cache = null; for (const fn of this.listeners) { try { fn(type, payload); } catch {} } }
  changed(file) {
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.emit('change', { file }), 400);
  }
  // Obsidian doesn't report changes inside hidden folders, so those are checked every few seconds while a tab is open
  async pollHidden() {
    if (!this.listeners.size || !this.hiddenFolders().length) return;
    const files = await this.hiddenFiles(), parts = [];
    for (const f of files) { try { parts.push(f + ':' + (await this.app.vault.adapter.stat(f)).mtime); } catch {} }
    const sig = parts.join('|');
    if (this.hiddenSig && sig !== this.hiddenSig) this.changed(files[0]);
    this.hiddenSig = sig;
  }

  // ------------------------------------------------------------ images (synchronous: used while rendering a note)
  imageUrl(rel, name) {
    const vault = this.app.vault;
    let f = rel ? vault.getAbstractFileByPath(normalizePath(rel)) : null;
    if (!(f instanceof TFile) && name) f = this.app.metadataCache.getFirstLinkpathDest(name, '');
    if (f instanceof TFile && core.IMAGE_EXT.includes('.' + f.extension.toLowerCase())) return vault.getResourcePath(f);
    if (rel && this.hiddenFolders().some(h => rel.startsWith(h + '/'))) return vault.adapter.getResourcePath(normalizePath(rel));
    return '';
  }

  // ------------------------------------------------------------ requests
  async request(method, url, bodyText) {
    let body = {};
    try { body = bodyText ? JSON.parse(bodyText) : {}; } catch {}
    try { return await this.route(method, new URL(url, 'http://vss.local'), body); }
    catch (e) { console.error('Vault Solar System:', e); return fail(500, e.message || String(e)); }
  }

  async route(method, url, b) {
    const p = url.pathname, q = url.searchParams, vault = this.app.vault, adapter = vault.adapter;
    switch (p) {
      case '/api/graph': return ok(await this.scan());

      case '/api/note': {
        const n = await this.note(q.get('id'));
        return n ? { status: 200, text: await this.read(n.rel) } : { status: 404, text: '' };
      }

      case '/api/search': {
        if (!this.cache) await this.scan();
        const text = q.get('q') || '', matchCase = q.get('case') === '1', inside = q.get('content') !== '0', out = [];
        if (!text) return ok([]);
        for (const n of this.cache.notes) {
          let body = '';
          if (inside) { try { body = await this.read(n.rel); } catch {} }
          const hit = core.searchHit(n, body, text, matchCase);
          if (hit) out.push(hit);
          if (out.length >= 300) break;
        }
        return ok(out);
      }

      case '/api/save': {
        const n = await this.noteByRel(String(b.rel || ''));
        if (!n) return fail(404, 'That note no longer exists.');
        const f = vault.getAbstractFileByPath(n.rel);
        let mtime;
        try { mtime = f instanceof TFile ? f.stat.mtime : (await adapter.stat(n.rel)).mtime; } catch { return fail(404, 'That note no longer exists.'); }
        if (!b.force && b.base && Math.abs(mtime - b.base) > 2) return { status: 409, json: { error: 'changed', mtime } };
        const text = String(b.text ?? '');
        if (f instanceof TFile) await vault.modify(f, text); else await adapter.write(n.rel, text);
        this.cache = null;
        const after = f instanceof TFile ? f.stat.mtime : (await adapter.stat(n.rel)).mtime;
        return ok({ ok: true, mtime: after });
      }

      case '/api/create': {
        const name = String(b.name || '').trim().replace(/\.md$/i, '');
        if (core.badNoteName(name)) return fail(400, core.BAD_NAME_MESSAGE);
        const folder = normalizePath(String(b.folder || '').replace(/\\/g, '/'));
        const isRoot = !folder || folder === '/';
        const hidden = !isRoot && this.hiddenFolders().some(h => folder === h || folder.startsWith(h + '/'));
        if (!isRoot && !(hidden ? await adapter.exists(folder) : vault.getAbstractFileByPath(folder) instanceof TFolder)) return fail(400, 'That folder does not exist.');
        const rel = normalizePath((isRoot ? '' : folder + '/') + name + '.md');
        if (await adapter.exists(rel)) return fail(409, `A note called '${name}' already exists there.`);
        if (hidden) await adapter.write(rel, `# ${name}\n\n`); else await vault.create(rel, `# ${name}\n\n`);
        this.cache = null;
        return ok({ rel });
      }

      // "Open in default editor" / "Show in Explorer" (desktop Obsidian offers both)
      case '/api/open': {
        const n = await this.note(b.id);
        if (!n) return fail(404, 'no such note');
        const a = this.app;
        if (b.mode === 'reveal' && typeof a.showInFolder === 'function') a.showInFolder(n.rel);
        else if (b.mode !== 'reveal' && typeof a.openWithDefaultApp === 'function') a.openWithDefaultApp(n.rel);
        else return fail(400, 'This version of Obsidian can\'t do that.');
        return ok({ ok: true });
      }

      // settings, window layout and camera
      case '/api/state':
        if (method === 'GET') return ok(this.plugin.data.ui || {});
        this.plugin.data.ui = b;
        await this.plugin.saveAll();
        return ok({ ok: true });

      // one vault only inside Obsidian: the one that's open
      case '/api/config':
        if (method === 'GET') return ok({ vault: this.vaultPath() });
        return fail(400, 'Inside Obsidian the solar system always shows the vault you have open.');
      case '/api/vaults': {
        if (method !== 'GET') return fail(400, 'Inside Obsidian the solar system always shows the vault you have open.');
        if (!this.cache) await this.scan();
        return ok({ current: this.vaultPath(), list: [{ path: this.vaultPath(), name: vault.getName(), notes: this.cache.notes.length, exists: true }] });
      }

      // File > Save picture: into a folder in the vault
      case '/api/picture': {
        const m = String(b.png || '').match(/^data:image\/png;base64,(.+)$/);
        if (!m) return fail(400, 'No picture received.');
        const dir = normalizePath(this.plugin.settings.pictureFolder || 'Vault Solar System pictures');
        if (!(await adapter.exists(dir))) await vault.createFolder(dir);
        const d = new Date(), pad = x => String(x).padStart(2, '0');
        const rel = `${dir}/Vault Solar System ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.png`;
        const bin = atob(m[1]), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await vault.createBinary(rel, bytes.buffer);
        return ok({ file: rel });
      }
      case '/api/showfile': {
        const f = vault.getAbstractFileByPath(String(b.file || ''));
        if (!(f instanceof TFile)) return fail(404, 'not found');
        await this.app.workspace.getLeaf('tab').openFile(f);
        return ok({ ok: true });
      }

      case '/api/file': return { status: 404, text: '' };   // images use imageUrl() instead
      default: return fail(404, 'unknown request ' + p);
    }
  }
}

module.exports = { Backend };
