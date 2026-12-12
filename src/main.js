// Vault Solar System for Obsidian.
// Your vault as a vaporwave 3D solar system in a tab: folders are planets, notes are moons (or asteroid belts),
// links glow between them. It can stand in for Graph view. Everything runs inside Obsidian: the whole app is
// bundled into this file and talks to your vault through Obsidian's API (see backend.js).
const { Plugin, ItemView, PluginSettingTab, Setting, TFile } = require('obsidian');
const { Backend } = require('./backend.js');
const APP_HTML = require('../build/app.html');   // built by build.js: page + styles + bundled scripts

const VIEW = 'vault-solar-system';
const DEFAULT_SETTINGS = { replaceGraph: false, followAlong: true, hiddenFolders: '', pictureFolder: 'Vault Solar System pictures' };

class SolarView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; this.frame = null; this.url = null; }
  getViewType() { return VIEW; }
  getDisplayText() { return 'Vault Solar System'; }
  getIcon() { return 'orbit'; }

  async onOpen() {
    const el = this.contentEl;
    el.empty();
    el.addClass('vss-view');
    // The app runs in its own frame so its 98-style look, ids and keyboard shortcuts never mix with Obsidian's.
    // A blob: page made here has Obsidian's origin, so the frame can reach its host object below.
    const key = 'v' + Math.random().toString(36).slice(2);
    this.key = key;
    window.__vaultSolarSystem = window.__vaultSolarSystem || {};
    const backend = this.plugin.backend;
    window.__vaultSolarSystem[key] = {
      request: (method, url, body) => backend.request(method, url, body),
      subscribe: fn => backend.subscribe(fn),
      imageUrl: (rel, name) => backend.imageUrl(rel, name),
    };
    this.url = URL.createObjectURL(new Blob([APP_HTML], { type: 'text/html' }));
    this.frame = el.createEl('iframe', { cls: 'vss-frame', attr: { src: this.url, 'data-vss': key, allow: 'autoplay; fullscreen' } });
  }
  async onClose() {
    this.frame?.remove();
    this.frame = null;
    if (this.url) URL.revokeObjectURL(this.url);
    if (window.__vaultSolarSystem) delete window.__vaultSolarSystem[this.key];
  }
  post(msg) { try { this.frame?.contentWindow?.postMessage({ source: 'vault-solar-system-host', ...msg }, '*'); } catch {} }
}

module.exports = class VaultSolarSystem extends Plugin {
  async onload() {
    this.data = Object.assign({ settings: {}, ui: {} }, await this.loadData());
    this.settings = Object.assign({}, DEFAULT_SETTINGS, this.data.settings);
    this.backend = new Backend(this);
    this.addSettingTab(new SettingsTab(this.app, this));

    this.registerView(VIEW, leaf => new SolarView(leaf, this));
    this.addRibbonIcon('orbit', 'Open Vault Solar System', () => this.activate());
    this.addCommand({ id: 'open', name: 'Open', callback: () => this.activate() });
    this.addCommand({ id: 'show-note', name: 'Show current note', callback: () => this.activate(true) });

    // Graph view takeover: whenever a vault graph tab appears (ribbon, hotkey, command), it becomes the solar system.
    this.registerEvent(this.app.workspace.on('layout-change', () => this.replaceGraphs()));
    this.app.workspace.onLayoutReady(() => this.replaceGraphs());

    // the tabs talk back with postMessage: 'ready' and 'open this note'
    this.registerDomEvent(window, 'message', e => this.onMessage(e));

    // follow along: open a note, the camera flies to its moon
    this.registerEvent(this.app.workspace.on('file-open', file => {
      if (!this.settings.followAlong || !file || file.extension !== 'md') return;
      if (this.justOpened === file.path) { this.justOpened = null; return; }   // opened from the tab: don't bounce it back
      clearTimeout(this.followTimer);
      this.followTimer = window.setTimeout(() => this.views().forEach(v => v.post({ type: 'focus', path: file.path })), 200);
    }));

    // live updates while a tab is open
    const changed = f => { if (f instanceof TFile && f.extension === 'md') this.backend.changed(f.path); };
    this.registerEvent(this.app.vault.on('create', changed));
    this.registerEvent(this.app.vault.on('modify', changed));
    this.registerEvent(this.app.vault.on('delete', changed));
    this.registerEvent(this.app.vault.on('rename', changed));
    this.registerInterval(window.setInterval(() => this.backend.pollHidden(), 5000));
  }

  onunload() { clearTimeout(this.followTimer); }

  async saveAll() { this.data.settings = this.settings; await this.saveData(this.data); }

  views() { return this.app.workspace.getLeavesOfType(VIEW).map(l => l.view).filter(v => v instanceof SolarView); }

  async activate(showCurrent) {
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(VIEW)[0];
    if (!leaf) { leaf = ws.getLeaf('tab'); await leaf.setViewState({ type: VIEW, active: true }); }
    await ws.revealLeaf(leaf);
    if (showCurrent) {
      const f = ws.getActiveFile();
      if (f) window.setTimeout(() => this.views().forEach(v => v.post({ type: 'focus', path: f.path })), 300);
    }
  }

  replaceGraphs() {
    if (!this.settings.replaceGraph || this.replacing) return;
    const graphs = this.app.workspace.getLeavesOfType('graph');   // the vault graph; the local graph is left alone
    if (!graphs.length) return;
    this.replacing = true;
    const existing = this.app.workspace.getLeavesOfType(VIEW)[0];
    Promise.all(graphs.map(async (leaf, i) => {
      if (existing || i > 0) { leaf.detach(); if (existing) await this.app.workspace.revealLeaf(existing); }   // one tab is enough
      else await leaf.setViewState({ type: VIEW, active: true });
    })).finally(() => { this.replacing = false; });
  }

  onMessage(e) {
    const view = this.views().find(v => v.frame && e.source === v.frame.contentWindow);
    if (!view || e.data?.source !== 'vault-solar-system') return;
    if (e.data.type === 'ready') {
      const f = this.app.workspace.getActiveFile();
      if (f && f.extension === 'md') view.post({ type: 'focus', path: f.path });
    } else if (e.data.type === 'open') this.openNote(e.data.path, e.data.newTab);
  }

  // open a note from the solar system in an editor beside it, never on top of the solar system tab
  async openNote(rel, newTab) {
    const file = this.app.vault.getAbstractFileByPath(rel);
    if (!(file instanceof TFile)) return;
    const ws = this.app.workspace;
    let leaf = !newTab && ws.getLeavesOfType('markdown')[0];
    if (!leaf) {
      const solar = ws.getLeavesOfType(VIEW)[0];
      if (solar) ws.setActiveLeaf(solar, { focus: false });
      leaf = ws.getLeaf('split', 'vertical');
    }
    this.justOpened = rel;
    await leaf.openFile(file, { active: false });
    await ws.revealLeaf(leaf);
  }
};

class SettingsTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this, s = this.plugin.settings, save = () => this.plugin.saveAll();
    containerEl.empty();
    new Setting(containerEl).setName('Replace graph view')
      .setDesc('Open the solar system wherever Obsidian would open the graph (ribbon, hotkey, commands). The local graph is left alone.')
      .addToggle(t => t.setValue(s.replaceGraph).onChange(async v => { s.replaceGraph = v; await save(); if (v) this.plugin.replaceGraphs(); }));
    new Setting(containerEl).setName('Follow along')
      .setDesc('When you open a note, the solar system flies to its moon.')
      .addToggle(t => t.setValue(s.followAlong).onChange(async v => { s.followAlong = v; await save(); }));
    new Setting(containerEl).setName('Hidden folders to include')
      .setDesc('Obsidian skips folders whose names start with a dot. List any you want shown anyway, one per line (for example .notes/archive).')
      .addTextArea(t => t.setValue(s.hiddenFolders).setPlaceholder('.notes/archive').onChange(async v => { s.hiddenFolders = v; await save(); this.plugin.backend.emit('change', {}); }));
    new Setting(containerEl).setName('Picture folder')
      .setDesc('Where File → Save picture puts its images.')
      .addText(t => t.setValue(s.pictureFolder).onChange(async v => { s.pictureFolder = v.trim() || DEFAULT_SETTINGS.pictureFolder; await save(); }));
  }
}
