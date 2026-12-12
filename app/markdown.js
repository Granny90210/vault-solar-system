// images: from the local server, or (inside Obsidian) straight from the vault
const imgSrc = (rel, name) => window.VSS_HOST ? window.VSS_HOST.imageUrl(rel, name) : `/api/file?rel=${encodeURIComponent(rel)}&name=${encodeURIComponent(name)}`;
// A small Markdown renderer for Notepad: headings, lists, task checkboxes, code, tables, quotes and callouts,
// images (including Obsidian ![[embeds]]), wiki links and tags. Everything is escaped first; nothing in a note runs.
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const IMG = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

// opts.link(target) -> note or null for [[wiki links]]; opts.mdLink(path) -> note or null for [x](note.md)
export function renderMarkdown(text, opts = {}) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let i = 0, html = '';

  // front matter -> a small properties box
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      const rows = lines.slice(1, end).map(l => {
        const m = l.match(/^([\w .-]+):\s*(.*)$/);
        return m ? `<tr><td>${esc(m[1])}</td><td>${inline(m[2], opts)}</td></tr>` : `<tr><td></td><td>${esc(l)}</td></tr>`;
      }).join('');
      html += `<table class="md-fm">${rows}</table>`;
      i = end + 1;
    }
  }

  const listStack = [];   // [{ type: 'ul'|'ol', indent }]
  const closeLists = (toIndent = -1) => {
    while (listStack.length && listStack[listStack.length - 1].indent > toIndent) html += `</li></${listStack.pop().type}>`;
  };
  let para = [];
  const flushPara = () => { if (para.length) { html += `<p>${para.map(l => inline(l, opts)).join('<br>')}</p>`; para = []; } };

  for (; i < lines.length; i++) {
    const line = lines[i];

    // fenced code
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      flushPara(); closeLists();
      const body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      html += `<pre class="md-code"${fence[2] ? ` data-lang="${esc(fence[2])}"` : ''}>${esc(body.join('\n'))}</pre>`;
      continue;
    }
    if (!line.trim()) { flushPara(); if (!/^\s*([-*+]|\d+[.)])\s/.test(lines[i + 1] || '')) closeLists(); continue; }

    // headings, rules
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) { flushPara(); closeLists(); html += `<h${h[1].length}>${inline(h[2], opts)}</h${h[1].length}>`; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); closeLists(); html += '<hr>'; continue; }

    // block quotes + Obsidian callouts
    if (/^\s*>/.test(line)) {
      flushPara(); closeLists();
      const body = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*>\s?/, ''));
      i--;
      const co = body[0]?.match(/^\[!(\w+)\][+-]?\s*(.*)$/);
      if (co) {
        html += `<div class="md-callout co-${esc(co[1].toLowerCase())}"><div class="co-title">${inline(co[2] || co[1][0].toUpperCase() + co[1].slice(1), opts)}</div>${renderMarkdown(body.slice(1).join('\n'), opts)}</div>`;
      } else html += `<blockquote>${renderMarkdown(body.join('\n'), opts)}</blockquote>`;
      continue;
    }

    // tables: a header row, then a |---|---| separator
    if (/\|/.test(line) && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] || '')) {
      flushPara(); closeLists();
      const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const align = cells(lines[i + 1]).map(c => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : ''));
      let t = '<table class="md-table"><tr>' + cells(line).map((c, k) => `<th style="text-align:${align[k] || 'left'}">${inline(c, opts)}</th>`).join('') + '</tr>';
      for (i += 2; i < lines.length && /\|/.test(lines[i]) && lines[i].trim(); i++)
        t += '<tr>' + cells(lines[i]).map((c, k) => `<td style="text-align:${align[k] || 'left'}">${inline(c, opts)}</td>`).join('') + '</tr>';
      i--;
      html += t + '</table>';
      continue;
    }

    // lists + task checkboxes (data-line lets a click tick the box in the file)
    const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    if (li) {
      flushPara();
      const indent = li[1].replace(/\t/g, '    ').length, type = /\d/.test(li[2]) ? 'ol' : 'ul';
      closeLists(indent);
      const top = listStack[listStack.length - 1];
      if (!top || top.indent < indent) { html += `<${type}>`; listStack.push({ type, indent }); }
      else html += '</li>';
      const task = li[3].match(/^\[([ xX\/-])\]\s*(.*)$/);
      if (task) {
        const done = task[1] !== ' ';
        html += `<li class="task${done ? ' done' : ''}"><input type="checkbox" data-line="${i}"${done ? ' checked' : ''}> ${inline(task[2], opts)}`;
      } else html += `<li>${inline(li[3], opts)}`;
      continue;
    }
    if (listStack.length && /^\s+\S/.test(line)) { html += '<br>' + inline(line.trim(), opts); continue; }

    closeLists();
    para.push(line);
  }
  flushPara(); closeLists();
  return html;
}

// Inline formatting. Code spans are cut out first so nothing inside them is touched.
function inline(src, opts) {
  const keep = [];
  const stash = h => `\u0000${keep.push(h) - 1}\u0000`;
  let s = String(src).replace(/`([^`]+)`/g, (m, c) => stash(`<code>${esc(c)}</code>`));

  // embeds: ![[picture.png|200]]  and  ![alt](path)
  s = s.replace(/!\[\[([^\]|]+)(?:\|(\d+))?[^\]]*\]\]/g, (m, t, w) => {
    t = t.trim();
    if (IMG.test(t)) return stash(`<img class="md-img" src="${esc(imgSrc('', t))}" alt="${esc(t)}"${w ? ` style="width:${+w}px"` : ''} loading="lazy">`);
    const hit = opts.link?.(t);
    return stash(hit ? `<span class="wl embed" data-id="${hit.id}">↪ ${esc(t)}</span>` : `<span class="wl dead" data-target="${esc(t)}">${esc(m)}</span>`);
  });
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (m, alt, u) => {
    const ext = /^https?:/i.test(u);
    const src = ext ? u : imgSrc(joinPath(opts.folder || '', decodeURIComponent(u)), u.split('/').pop());
    return stash(`<img class="md-img" src="${esc(src)}" alt="${esc(alt)}" loading="lazy">`);
  });
  // [[wiki links]] with optional #heading and |alias
  s = s.replace(/\[\[([^\]|#^]+)([#^][^\]|]*)?(?:\|([^\]]*))?\]\]/g, (m, t, sub, alias) => {
    const hit = opts.link?.(t.trim());
    const label = esc(alias || (t.trim() + (sub || '')));
    return stash(hit ? `<span class="wl" data-id="${hit.id}" title="${esc(hit.rel)}">${label}</span>` : `<span class="wl dead" data-target="${esc(t.trim())}" title="No such note yet">${label}</span>`);
  });
  // [text](note.md) and [text](https://…)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, u) => {
    if (/^https?:|^obsidian:/i.test(u)) return stash(`<a href="${esc(u)}" target="_blank" rel="noopener">${esc(label)}</a>`);
    if (/\.md(#.*)?$/i.test(u)) {
      const hit = opts.mdLink?.(decodeURIComponent(u.replace(/#.*$/, '')));
      return stash(hit ? `<span class="wl" data-id="${hit.id}">${esc(label)}</span>` : `<span class="wl dead" data-target="${esc(u)}">${esc(label)}</span>`);
    }
    return stash(esc(m));
  });
  // bare URLs
  s = s.replace(/\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/g, u => stash(`<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>`));

  s = esc(s)
    .replace(/\*\*\*([^*]+)\*\*\*/g, '<b><i>$1</i></b>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/__([^_]+)__/g, '<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<i>$2</i>').replace(/(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g, '$1<i>$2</i>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/==([^=]+)==/g, '<mark>$1</mark>')
    .replace(/(^|\s)#([\p{L}\p{N}_\/-]*[\p{L}_\/-][\p{L}\p{N}_\/-]*)/gu, '$1<span class="tagchip">#$2</span>');
  return s.replace(/\u0000(\d+)\u0000/g, (m, k) => keep[+k]);
}

function joinPath(folder, rel) {
  const out = [];
  for (const p of (folder ? folder + '/' + rel : rel).split('/')) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
