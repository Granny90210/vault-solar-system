// Inside the Obsidian plugin there is no server: the plugin puts a VSS_HOST object on this frame, and every
// request the page makes to /api/... is answered by the plugin through Obsidian's own vault API.
// In the desktop app and the browser this file does nothing.
const host = window.VSS_HOST;
if (host) {
  document.documentElement.classList.add('vss-host');
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.startsWith('/api/')) return realFetch(input, init);
    const r = await host.request((init.method || 'GET').toUpperCase(), url, init.body == null ? null : String(init.body));
    const body = r.json !== undefined ? JSON.stringify(r.json) : (r.text ?? '');
    return new Response(r.status === 204 ? null : body, {
      status: r.status || 200,
      headers: { 'Content-Type': r.json !== undefined ? 'application/json' : 'text/plain; charset=utf-8' },
    });
  };
  // live updates: the plugin calls back with ('change' | 'focus', payload)
  window.EventSource = class {
    constructor() {
      this.handlers = {};
      this.off = host.subscribe((type, payload) => {
        const e = new MessageEvent(type, { data: JSON.stringify(payload || {}) });
        (this.handlers[type] || []).forEach(f => f(e));
      });
    }
    addEventListener(type, f) { (this.handlers[type] ||= []).push(f); }
    close() { this.off?.(); }
  };
}
export default host;
