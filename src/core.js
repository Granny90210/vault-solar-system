// Vault Solar System: turning notes into the solar system's data. No file access here, so both the
// desktop server (server.js, Node fs) and the Obsidian plugin (Obsidian's vault API) use the same code.

// Turn Claude project slugs like "C--Users-alex-Desktop-My-Project" into "My Project".
function prettyFolder(name) {
  let n = name.replace(/^[A-Za-z]--Users-[^-]+-(Desktop|Documents|Downloads|Projects|source|repos|dev|code)-/i, '');
  if (n !== name) n = n.replace(/-/g, ' ');
  return n;
}

function parseTags(text, fm) {
  const tags = new Set();
  if (fm) {
    const inline = fm.match(/^tags:\s*\[([^\]]*)\]/m);
    if (inline) inline[1].split(',').forEach(t => t.trim() && tags.add(t.trim().replace(/^["'#]|["']$/g, '')));
    const block = fm.match(/^tags:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m);
    if (block) block[1].split(/\r?\n/).forEach(l => { const m = l.match(/^\s*-\s*(.+)$/); if (m) tags.add(m[1].trim().replace(/^["'#]|["']$/g, '')); });
    const single = fm.match(/^tags:[ \t]*([^\[\s][^\r\n]*)$/m);
    if (single && single[1].trim()) single[1].split(/[,\s]+/).forEach(t => t && tags.add(t.replace(/^#/, '')));
  }
  const body = text.replace(/^---[\s\S]*?\r?\n---/, '').replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '');
  for (const m of body.matchAll(/(?:^|[\s(])#([A-Za-z][\w/-]*)/g)) if (!/^[0-9a-f]{3,8}$/i.test(m[1])) tags.add(m[1]);
  return [...tags].filter(t => t && t.length > 1);
}

// When a note was born: front matter 'created:' or 'date:' if it has one, otherwise the file's creation time.
// stat = { mtime, ctime, birthtime } in milliseconds (birthtime may be missing).
function createdOf(fm, stat) {
  const m = fm && fm.match(/^(?:created|date|created_at|creation[ _-]?date):[ \t]*["']?([^\r\n"']+)/mi);
  const t = m ? Date.parse(m[1].trim()) : NaN;
  return Number.isFinite(t) ? t : Math.min(stat.birthtime || Infinity, stat.mtime, stat.ctime || Infinity);
}

// a/b/../c -> a/c (forward slashes only)
function normalizePosix(p) {
  const out = [];
  for (const part of p.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop(); else out.push(part);
  }
  return out.join('/');
}

// entries: [{ rel, text, stat: { mtime, ctime, birthtime } }]  ->  the graph the page draws
function buildGraph(entries, { vault, vaultPath }) {
  const notes = [];
  for (const { rel, text, stat } of entries) {
    const i = notes.length;
    const noExt = rel.replace(/\.md$/i, '');
    const parts = noExt.split('/');
    const base = parts[parts.length - 1];
    const folderParts = parts.slice(0, -1);
    const folder = folderParts.join('/');
    const fmM = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    const fm = fmM ? fmM[1] : null;
    let title = base;
    const nameMatch = fm && fm.match(/^name:\s*(.+)$/m);
    if (nameMatch) title = nameMatch[1].trim().replace(/^["']|["']$/g, '');
    const clusterName = folderParts.length ? prettyFolder(folderParts[folderParts.length - 1]) : 'Vault';
    if (base === 'MEMORY') title = clusterName + ' index';
    else if (!nameMatch) {
      const h1 = text.match(/^#\s+(.+)$/m);
      if (h1) title = h1[1].trim();
    }
    const wiki = [...text.matchAll(/\[\[([^\]|#^]+)(?:[#^][^\]|]*)?(?:\|[^\]]*)?\]\]/g)].map(m => m[1].trim());
    const md = [...text.matchAll(/\]\(([^)\s]+\.md)(?:#[^)]*)?\)/gi)]
      .filter(m => !/^[a-z]+:/i.test(m[1]))
      .map(m => { let u = m[1]; try { u = decodeURIComponent(u); } catch {} return normalizePosix((folder ? folder + '/' : '') + u); });
    notes.push({
      id: i, rel, noExt, base, title, folder,
      cluster: folder || '(root)',
      clusterName: clusterName === 'Claude' ? 'Claude memory' : clusterName,
      size: text.length, mtime: stat.mtime, ctime: stat.birthtime || stat.ctime, created: createdOf(fm, stat),
      hidden: rel.startsWith('.'),
      tags: parseTags(text, fm),
      rawLinks: [...wiki, ...md],
    });
  }

  const byBase = new Map();
  for (const n of notes) {
    const b = n.base.toLowerCase();
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(n);
  }
  const resolve = (from, target) => {
    const t = target.replace(/\.md$/i, '').replace(/\\/g, '/').toLowerCase();
    for (const n of notes) {
      const p = n.noExt.toLowerCase();
      if (p === t || p.endsWith('/' + t)) return n;
    }
    const cands = byBase.get(t.split('/').pop()) || [];
    return cands.find(c => c.folder === from.folder) || cands[0] || null;
  };

  const edgeSet = new Set(), links = [];
  for (const n of notes) {
    n.broken = [];
    for (const l of n.rawLinks) {
      const target = resolve(n, l);
      if (!target) { if (!n.broken.includes(l)) n.broken.push(l); continue; }
      if (target === n) continue;
      const key = Math.min(n.id, target.id) + '-' + Math.max(n.id, target.id);
      if (edgeSet.has(key)) continue;
      edgeSet.add(key);
      links.push([n.id, target.id]);
    }
    delete n.rawLinks;
  }

  const degree = new Array(notes.length).fill(0);
  for (const [a, b] of links) { degree[a]++; degree[b]++; }
  notes.forEach(n => (n.degree = degree[n.id]));

  // Home = a note literally called Home/INDEX, otherwise the most linked note.
  let home = notes.find(n => /^(home|index)$/i.test(n.base));
  if (!home && notes.length) home = notes.reduce((a, b) => (b.degree > a.degree ? b : a));
  return { vault, vaultPath, scannedAt: Date.now(), home: home ? home.id : -1, notes, links };
}

// Find dialog: does this note match? (text may be '' when searching titles only)
function searchHit(n, text, q, matchCase) {
  const norm = s => (matchCase ? s : s.toLowerCase()), nq = norm(q);
  if (norm(n.title).includes(nq) || norm(n.rel).includes(nq)) return { id: n.id, where: 'title', snippet: n.rel };
  const at = text ? norm(text).indexOf(nq) : -1;
  if (at < 0) return null;
  const s = Math.max(0, at - 40), e = Math.min(text.length, at + q.length + 60);
  return { id: n.id, where: 'text', snippet: (s ? '…' : '') + text.slice(s, e).replace(/\s+/g, ' ') + (e < text.length ? '…' : '') };
}

// New note names: same rules everywhere
function badNoteName(name) {
  return !name || name.length > 120 || /[\\/:*?"<>|]/.test(name) || name.startsWith('.');
}
const BAD_NAME_MESSAGE = 'A note name can\'t be empty, start with a dot, or contain any of these characters: \\ / : * ? " < > |';
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'];

module.exports = { prettyFolder, parseTags, createdOf, buildGraph, searchHit, badNoteName, BAD_NAME_MESSAGE, IMAGE_EXT, normalizePosix };
