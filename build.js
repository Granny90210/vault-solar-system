// Builds the plugin:
//   build/app.html  the whole app (app/) as one page: styles inlined, every script and three.js bundled
//   main.js         the plugin itself (src/), with that page inside it
// Run: npm install, then npm run build
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = __dirname, APP = path.join(ROOT, 'app'), BUILD = path.join(ROOT, 'build');

(async () => {
  fs.mkdirSync(BUILD, { recursive: true });

  // 1. the app's scripts: host shim first, then the window manager and the scene (which loads its features)
  const entry = path.join(BUILD, 'app-entry.js');
  fs.writeFileSync(entry, ['host.js', 'ui.js', 'galaxy.js'].map(f => `import ${JSON.stringify(path.join(APP, f).replace(/\\/g, '/'))};`).join('\n') + '\nexport {};');
  const app = await esbuild.build({
    entryPoints: [entry], bundle: true, format: 'esm', target: 'es2022', minify: true, write: false, legalComments: 'none',
    alias: { 'three/addons': path.join(ROOT, 'node_modules', 'three', 'examples', 'jsm') },
  });
  // A script's text can't contain "</script" (it would end the tag early).
  const js = app.outputFiles[0].text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

  // 2. the page: index.html's body, both style sheets inlined, the bundle as one module script
  const html = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
  const body = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script type="module"'));
  const css = ['icons.css', 'style.css'].map(f => fs.readFileSync(path.join(APP, f), 'utf8')).join('\n');
  const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Vault Solar System</title>
<script>window.VSS_HOST = window.frameElement && window.parent.__vaultSolarSystem && window.parent.__vaultSolarSystem[window.frameElement.dataset.vss];</script>
<style>${css}</style></head><body>${body}<script type="module">${js}</script></body></html>`;
  fs.writeFileSync(path.join(BUILD, 'app.html'), page);

  // 3. the plugin, with the page inside it as a string
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'main.js')], bundle: true, format: 'cjs', platform: 'browser', target: 'es2022',
    external: ['obsidian', 'electron'], loader: { '.html': 'text' }, outfile: path.join(ROOT, 'main.js'), minify: false, legalComments: 'none',
    banner: { js: '/* Vault Solar System for Obsidian. Built from https://github.com/Granny90210/vault-solar-system (MIT). Includes three.js (MIT, Copyright 2010-2024 three.js authors). */' },
  });
  const size = f => (fs.statSync(f).size / 1024).toFixed(0) + ' KB';
  console.log('app.html', size(path.join(BUILD, 'app.html')), '| main.js', size(path.join(ROOT, 'main.js')));
})().catch(e => { console.error(e.message || e); process.exit(1); });
