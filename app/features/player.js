// Synth Player window: an LCD with a scrolling title, time and a spectrum, transport buttons and a playlist.
// The Home sun breathes with the bass while music plays.
import { player } from '../audio.js';
const $ = s => document.querySelector(s);

export function init(api) {
  const win = $('#win-player'), lcd = $('#pl-spectrum'), title = $('#pl-title'), time = $('#pl-time'), list = $('#pl-list');
  const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  function renderList() {
    list.innerHTML = '';
    player.tracks.forEach((t, i) => {
      const li = document.createElement('li');
      li.innerHTML = `<span class="pl-n">${i + 1}.</span><span class="pl-name"></span><span class="pl-len">${fmt(t.bars * (60 / t.bpm) * 4)}</span>`;
      li.querySelector('.pl-name').textContent = t.name;
      li.classList.toggle('active', i === player.index);
      li.ondblclick = () => player.play(i);
      li.onclick = () => list.querySelectorAll('li').forEach(x => x.classList.toggle('sel', x === li));
      list.append(li);
    });
  }
  function sync() {
    const t = player.tracks[player.index];
    title.dataset.text = `${player.index + 1}. ${t.name}  ·  ${t.bpm} BPM  ·  ${player.playing ? 'PLAYING' : 'PAUSED'}  ·  `;
    $('#pl-play').classList.toggle('pressed', player.playing);
    renderList();
    $('#pl-vol').value = api.store.data.sound.volume;
  }
  player.on(sync);

  $('#pl-play').onclick = () => player.play();
  $('#pl-pause').onclick = () => { player.pause(); api.store.set('sound.ambient', false); };
  $('#pl-stop').onclick = () => player.stop();
  $('#pl-next').onclick = () => player.next();
  $('#pl-prev').onclick = () => player.prev();
  $('#pl-vol').oninput = e => api.store.set('sound.volume', +e.target.value);
  api.store.on(p => { if (p.startsWith('sound')) $('#pl-vol').value = api.store.data.sound.volume; });

  let scroll = 0, pulse = 0;
  api.onFrame.push(dt => {
    // sun breathes with the bass
    const b = player.playing ? player.bass() : 0;
    pulse += (b - pulse) * Math.min(1, dt * (b > pulse ? 18 : 4));
    api.sunPulse = Math.max(0, pulse * 1.3 - 0.15);
    if (win.classList.contains('hidden') || win.classList.contains('minimized')) return;
    // LCD: scrolling title + time
    scroll += dt * 6;
    const s = title.dataset.text || '';
    if (s) { const k = Math.floor(scroll) % s.length; title.textContent = (s.slice(k) + s.slice(0, k)).slice(0, 34); }
    time.textContent = `${fmt(player.elapsed % Math.max(1, player.length))} / ${fmt(player.length)}`;
    // spectrum bars
    const g = lcd.getContext('2d'), w = lcd.width = lcd.clientWidth, h = lcd.height = lcd.clientHeight;
    g.fillStyle = '#05010d'; g.fillRect(0, 0, w, h);
    const spec = player.spectrum(), N = 24, bw = w / N;
    for (let i = 0; i < N; i++) {
      const v = spec[Math.floor(Math.pow(i / N, 1.6) * 60) + 1] / 255, segs = Math.round(v * 10);
      for (let k = 0; k < 10; k++) {
        g.fillStyle = k < segs ? (k > 7 ? '#ff71ce' : k > 4 ? '#b967ff' : '#01cdfe') : 'rgba(185,103,255,.08)';
        g.fillRect(i * bw + 1, h - (k + 1) * (h / 10) + 1, bw - 2, h / 10 - 2);
      }
    }
  });

  win.addEventListener('wm:open', sync);
  addEventListener('app:action', e => { if (e.detail === 'player') { window.WM.open('win-player'); sync(); } });
  sync();
}
