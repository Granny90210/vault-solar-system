// Vault Solar System: folders are planets orbiting the Home sun; their notes are moons, or an asteroid belt when there are many.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { store, ready } from './store.js';
import { sfx } from './audio.js';
import { createScenery } from './scenery.js';
import { renderMarkdown } from './markdown.js';
// Features plug into the api object below (see the bottom of this file).
import * as editor from './features/editor.js';
import * as tools from './features/tools.js';
import * as look from './features/look.js';
import * as player from './features/player.js';
import * as ship from './features/ship.js';
import * as vaults from './features/vaults.js';
const FEATURES = { editor, tools, look, player, ship, vaults };

await ready;

const $ = s => document.querySelector(s);
// Running inside an Obsidian tab (the plugin's iframe): notes open in Obsidian's own editor instead of Notepad.
const EMBED = !!window.VSS_HOST || (new URLSearchParams(location.search).get('embed') === 'obsidian' && window.parent !== window);
const toHost = msg => { try { window.parent.postMessage({ source: 'vault-solar-system', ...msg }, '*'); } catch {} };
if (EMBED) document.body.classList.add('embedded');
// lane palettes: [main, accent]
const PAL = [
  ['#ff71ce', '#7a2cff'], ['#01cdfe', '#ff71ce'], ['#05ffa1', '#01cdfe'], ['#b967ff', '#ffb3f0'],
  ['#fffb96', '#ff6f91'], ['#ff9e5e', '#b967ff'], ['#7afcff', '#3d5afe'], ['#ff5e7e', '#fffb96'],
];
const state = store.data.toggles; // spin, links, labels, comets, grid, activity, landmarks, scanlines
// Hooks the feature modules (features/*.js) plug into. Every hook is optional.
const api = {
  noteOverride: null,   // n => state number (0 dim, 1 normal, 2 lit) or undefined
  worldOverride: null,  // W => state number or undefined
  linkFilter: null,     // (A, B) => false hides that link
  beamFilter: null,     // (P, Q) => false hides that beam
  pickFilter: null,     // body => false makes it unclickable
  camHook: null,        // dt => takes over the camera for a frame (spaceship mode)
  keyHooks: [],         // KeyboardEvent => true when handled
  beforeSelect: null,   // async id => false keeps the current note (unsaved edits)
  onFrame: [],          // (dt, now) every frame
  onBuild: [],          // after every (re)build of the system
  onNote: [],           // (n, text) when Notepad loads a note
  noteMenu: [], worldMenu: [], spaceMenu: [],   // functions returning extra context-menu items
  frameCap: 0,          // ms between renders (performance mode)
  sunPulse: 0,          // 0..1 from the music player
};

// ---------------------------------------------------------------- renderer
const view = $('#viewport');
const canvas = $('#scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
const PR = renderer.getPixelRatio();

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 12000);
const HOME_VIEW = { pos: new THREE.Vector3(0, 520, 900), target: new THREE.Vector3(0, -20, 0) };
camera.position.copy(HOME_VIEW.pos);
const controls = new OrbitControls(camera, canvas);
controls.target.copy(HOME_VIEW.target);
controls.enableDamping = true; controls.dampingFactor = 0.06;
controls.minDistance = 8; controls.maxDistance = 2200;
controls.maxPolarAngle = Math.PI * 0.56;
controls.rotateSpeed = 0.6; controls.zoomSpeed = 0.9;

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
// Guard before the glow: drop NaN/Inf pixels and cap runaway brightness, so bloom stays round and never smears black.
composer.addPass(new ShaderPass({
  uniforms: { tDiffuse: { value: null } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
    void main(){ vec4 c = texture2D(tDiffuse, vUv);
      c.rgb = max(c.rgb, vec3(0.));                     // NaN becomes 0 here on D3D/ANGLE (isnan can be compiled away)
      if (any(isinf(c.rgb))) c.rgb = vec3(0.);
      float m = max(c.r, max(c.g, c.b));
      if (m > 3.) c.rgb *= 3./m;                       // keep the hue, cap the intensity
      gl_FragColor = c; }`,
}));
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), store.data.bloom, 0.4, 0.72);
composer.addPass(bloom);
composer.addPass(new OutputPass());

function resize() {
  const w = Math.max(1, view.clientWidth - 4), h = Math.max(1, view.clientHeight - 4);
  renderer.setSize(w, h, false);
  composer.setSize(w, h);
  bloom.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(view);
addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- shared GLSL
// Note: smoothstep(e0, e1, x) is only defined for e0 < e1, so fades use 1.0 - smoothstep(...).
const NOISE = /* glsl */`
float hash(vec3 p){ p = fract(p*0.3183099 + .1); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float noise(vec3 x){ vec3 i = floor(x); vec3 f = fract(x); f = f*f*(3.-2.*f);
  return mix(mix(mix(hash(i), hash(i+vec3(1,0,0)), f.x), mix(hash(i+vec3(0,1,0)), hash(i+vec3(1,1,0)), f.x), f.y),
             mix(mix(hash(i+vec3(0,0,1)), hash(i+vec3(1,0,1)), f.x), mix(hash(i+vec3(0,1,1)), hash(i+vec3(1,1,1)), f.x), f.y), f.z); }
float fbm(vec3 p){ float v = 0., a = .5; for (int i = 0; i < 5; i++){ v += a*noise(p); p *= 2.03; a *= .5; } return v; }`;
// Round sprite: bright core + soft glow, exactly zero at the sprite edge (no square corners).
const ROUND = /* glsl */`
float roundGlow(vec2 pc){ float d = length(pc - .5)*2.; float edge = 1. - smoothstep(.75, 1., d);
  float core = 1. - smoothstep(0., .35, d); float glow = exp(-d*d*6.)*.6; return (core + glow)*edge; }
float sparkle(vec2 pc){ vec2 p = abs(pc - .5)*2.;
  float cr = exp(-p.x*26.)*exp(-p.y*3.5) + exp(-p.y*26.)*exp(-p.x*3.5);
  return cr*(1. - smoothstep(.45, .95, length(p))); }
`;
const uTime = { value: 0 };
const additive = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };

// ---------------------------------------------------------------- sky dome
scene.add(new THREE.Mesh(new THREE.SphereGeometry(8000, 48, 24), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, uniforms: { uTime },
  vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: NOISE + `varying vec3 vDir; uniform float uTime;
  void main(){
    float h = vDir.y;
    vec3 top = vec3(.03,.01,.09), mid = vec3(.17,.03,.24), hor = vec3(.45,.07,.36), below = vec3(.02,.0,.05);
    vec3 c = mix(hor, mid, smoothstep(0., .16, h));
    c = mix(c, top, smoothstep(.14, .6, h));
    c = mix(below, c, smoothstep(-.08, 0., h));
    float n = fbm(vDir*2.4 + vec3(0., uTime*.003, 0.)), n2 = fbm(vDir*5. + 7.);
    float clouds = smoothstep(.5, .85, n)*(.5 + .7*n2);
    c += mix(vec3(.6,.12,.5), vec3(.06,.35,.55), smoothstep(.3,.7,n2))*clouds*.16*smoothstep(-.05, .35, h);
    gl_FragColor = vec4(c, 1.);
  }`,
})));

// Background stars, some with cross sparkles
function makeStars(count) {
  const pos = new Float32Array(count * 3), col = new Float32Array(count * 3), size = new Float32Array(count), sp = new Float32Array(count);
  const tints = ['#ffffff', '#ffd6f5', '#c9f6ff', '#fffbd0', '#e3c9ff'].map(c => new THREE.Color(c));
  for (let i = 0; i < count; i++) {
    const v = new THREE.Vector3().randomDirection();
    if (v.y < 0.02) v.y = Math.abs(v.y) * 0.8 + 0.03;
    v.normalize().multiplyScalar(4500 + Math.random() * 3000);
    pos.set([v.x, v.y, v.z], i * 3);
    const c = tints[(Math.random() * tints.length) | 0];
    col.set([c.r, c.g, c.b], i * 3);
    const big = Math.random() < 0.025;
    size[i] = big ? 14 + Math.random() * 16 : Math.pow(Math.random(), 3) * 3 + 1.2;
    sp[i] = big ? 1 : 0;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  g.setAttribute('aSpark', new THREE.BufferAttribute(sp, 1));
  const p = new THREE.Points(g, new THREE.ShaderMaterial({
    ...additive, uniforms: { uTime, uPR: { value: PR } },
    vertexShader: `attribute vec3 aColor; attribute float aSize, aSpark; uniform float uTime, uPR; varying vec3 vC; varying float vS;
      void main(){ vS = aSpark; vC = aColor*(.6 + .4*sin(uTime*1.6 + position.x*.37 + position.z*.11));
        gl_PointSize = aSize*uPR; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: ROUND + `varying vec3 vC; varying float vS;
      void main(){ float a = vS > .5 ? sparkle(gl_PointCoord) + roundGlow(gl_PointCoord)*.35 : roundGlow(gl_PointCoord);
        gl_FragColor = vec4(vC*a, 1.); }`,
  }));
  p.frustumCulled = false;
  return p;
}
scene.add(makeStars(6000));

// ---------------------------------------------------------------- neon terrain: flat grid under the system, contour mountains on the horizon
function vnoise2(x, y) {
  const h = (a, b) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return (h(xi, yi) * (1 - u) + h(xi + 1, yi) * u) * (1 - v) + (h(xi, yi + 1) * (1 - u) + h(xi + 1, yi + 1) * u) * v;
}
function fbm2(x, y) { let s = 0, a = 0.5; for (let i = 0; i < 5; i++) { s += a * vnoise2(x, y); x *= 2.03; y *= 2.03; a *= 0.5; } return s; }
const uBands = { value: new Float32Array(16) };   // music, 16 bands 0..1, smoothed in the frame loop
const bandTarget = new Float32Array(16);
const terrain = (() => {
  const N = 140, SIZE = 9000, half = SIZE / 2, step = SIZE / N, BASE = -300;
  const H = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
    const x = -half + i * step, z = -half + j * step, d = Math.hypot(x, z);
    const mask = THREE.MathUtils.smoothstep(d, 2300, 3500);
    const ridge = 1 - Math.abs(fbm2(x / 900, z / 900) * 2 - 1);
    H.push(BASE + mask * (Math.pow(ridge, 2.2) * 420 + fbm2(x / 400 + 9, z / 400) * 130));
  }
  const pos = [], col = [], mask = [], ang = [];
  const cLow = new THREE.Color('#ff3cc7'), cHigh = new THREE.Color('#2ee6ff'), tmp = new THREE.Color();
  const push = (i, j) => {
    const x = -half + i * step, z = -half + j * step, y = H[j * (N + 1) + i], d = Math.hypot(x, z);
    pos.push(x, y, z);
    tmp.copy(cLow).lerp(cHigh, THREE.MathUtils.clamp((y - BASE) / 380, 0, 1));
    const fade = (1 - THREE.MathUtils.smoothstep(d, 3600, 4450)) * (0.12 + 0.88 * THREE.MathUtils.smoothstep(d, 900, 2800));
    tmp.multiplyScalar(fade * 0.42);
    col.push(tmp.r, tmp.g, tmp.b);
    mask.push(THREE.MathUtils.smoothstep(d, 2300, 3500));
    ang.push(Math.abs(Math.atan2(z, x)) / Math.PI);   // 0..1 round the horizon (mirrored): picks the music band
  };
  for (let j = 0; j <= N; j++) for (let i = 0; i < N; i++) { push(i, j); push(i + 1, j); }   // contour lines (x)
  for (let i = 0; i <= N; i += 1) for (let j = 0; j < N; j++) { push(i, j); push(i, j + 1); } // depth lines (z)
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aCol', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aMask', new THREE.Float32BufferAttribute(mask, 1));
  g.setAttribute('aAng', new THREE.Float32BufferAttribute(ang, 1));
  // Music (Wallpaper Engine's audio feed): the mountains are an equalizer. Each stretch of the horizon follows one band,
  // bass to treble; peaks jump up and glow brighter. With no music every band is 0 and this is the plain terrain.
  const m = new THREE.LineSegments(g, new THREE.ShaderMaterial({
    uniforms: { uBands },
    vertexShader: `
      uniform float uBands[16];
      attribute vec3 aCol; attribute float aMask; attribute float aAng;
      varying vec3 vCol;
      void main() {
        float f = aAng * 15.; int i = int(floor(f));
        float b = mix(uBands[i], uBands[min(i + 1, 15)], fract(f)) * aMask;
        vec3 p = position;
        p.y += b * (120. + (p.y + 300.) * 1.1);
        vCol = aCol * (1. + b * 1.8);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
      }`,
    fragmentShader: 'varying vec3 vCol; void main() { gl_FragColor = vec4(vCol, 1.); }',
    ...additive,
  }));
  m.frustumCulled = false;
  return m;
})();
scene.add(terrain);
const scenery = createScenery(scene, uTime);

// ---------------------------------------------------------------- the Home sun
const SUN_R = 34;
const sunGroup = new THREE.Group();
scene.add(sunGroup);
const sunMesh = new THREE.Mesh(new THREE.SphereGeometry(SUN_R, 96, 64), new THREE.ShaderMaterial({
  uniforms: { uTime },
  vertexShader: `varying vec3 vN, vW, vV; void main(){ vN = normalize(normalMatrix*normal); vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz;
    vec4 mv = viewMatrix*w; vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
  fragmentShader: `varying vec3 vN, vW, vV; uniform float uTime;
  void main(){
    float y = vW.y / ${SUN_R.toFixed(1)};                       // -1 bottom .. 1 top
    vec3 topC = vec3(1., .12, .62), midC = vec3(1., .45, .5), botC = vec3(1., .78, .22);
    vec3 col = y > 0. ? mix(midC, topC, smoothstep(0., .9, y)) : mix(midC, botC, smoothstep(0., .9, -y));
    float lines = fract(y*9. - uTime*.12);
    float gapW = mix(.1, .45, 1. - smoothstep(-1., .7, y));
    float gap = smoothstep(gapW - .04, gapW, lines);
    col *= mix(.12, 1., gap);
    float rim = pow(1. - max(dot(vN, vV), 0.), 2.);
    gl_FragColor = vec4(col*.95 + vec3(1., .35, .7)*rim*.6, 1.);
  }`,
}));
sunGroup.add(sunMesh);
const corona = new THREE.Mesh(new THREE.PlaneGeometry(SUN_R * 7, SUN_R * 7), new THREE.ShaderMaterial({
  ...additive, uniforms: { uTime },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader: `varying vec2 vUv; uniform float uTime;
  void main(){ vec2 p = vUv*2. - 1.; float r = length(p);
    float g = pow(clamp(1. - r, 0., 1.), 3.2)*.5;                // reaches 0 well inside the plane: always round
    g *= .92 + .08*sin(uTime*2. + r*20.);
    vec3 col = mix(vec3(1., .75, .35), vec3(1., .2, .6), smoothstep(.15, .6, r));
    gl_FragColor = vec4(col*g, 1.); }`,
}));
sunGroup.add(corona);

// ---------------------------------------------------------------- comets / shooting stars
const comets = new THREE.Group();
scene.add(comets);
const COMET_N = 7, TRAIL = 120, cometData = [];
for (let i = 0; i < COMET_N; i++) {
  const color = new THREE.Color(PAL[i % PAL.length][0]).lerp(new THREE.Color('#ffffff'), 0.35);
  const d = {
    a: 650 + Math.random() * 500, e: 0.2 + Math.random() * 0.4,
    rot: new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((Math.random() - 0.5) * 0.8, Math.random() * 6.28, (Math.random() - 0.5) * 0.8)),
    th: Math.random() * 6.28, sp: (0.03 + Math.random() * 0.04) * (Math.random() < 0.5 ? -1 : 1),
  };
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
  const col = new Float32Array(TRAIL * 3);
  for (let k = 0; k < TRAIL; k++) { const f = 0.75 * Math.pow(1 - k / TRAIL, 2.2); col.set([color.r * f, color.g * f, color.b * f], k * 3); }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  d.line = new THREE.Line(g, new THREE.LineBasicMaterial({ vertexColors: true, ...additive }));
  d.line.frustumCulled = false;
  comets.add(d.line);
  cometData.push(d);
}
// round glowing heads for the shooting stars
function glowPoints(n, colors, size) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(n).fill(size), 1));
  const p = new THREE.Points(g, new THREE.ShaderMaterial({
    ...additive, uniforms: { uPR: { value: PR } },
    vertexShader: `attribute vec3 aColor; attribute float aSize; uniform float uPR; varying vec3 vC;
      void main(){ vC = aColor; vec4 mv = modelViewMatrix*vec4(position,1.);
        gl_PointSize = -mv.z > 1. ? min(aSize*uPR*(220./-mv.z), 96.) : 0.;    // never huge, never behind the eye
        gl_Position = projectionMatrix*mv; }`,
    fragmentShader: ROUND + `varying vec3 vC; void main(){ gl_FragColor = vec4(vC*roundGlow(gl_PointCoord), 1.); }`,
  }));
  p.frustumCulled = false;
  return p;
}
const cometHeads = glowPoints(COMET_N, new Float32Array(cometData.flatMap(d => { const c = d.line.geometry.attributes.color; return [c.getX(0) * 1.2, c.getY(0) * 1.2, c.getZ(0) * 1.2]; })), 30);
comets.add(cometHeads);
const _v = new THREE.Vector3();
const cometAt = (d, th, out) => out.set(Math.cos(th), 0, Math.sin(th)).multiplyScalar((d.a * (1 - d.e * d.e)) / (1 + d.e * Math.cos(th))).applyMatrix4(d.rot);
function updateComets(dt) {
  for (const d of cometData) {
    d.th += d.sp * dt;
    const arr = d.line.geometry.attributes.position;
    for (let k = 0; k < TRAIL; k++) { cometAt(d, d.th - Math.sign(d.sp) * k * 0.004, _v); arr.setXYZ(k, _v.x, _v.y, _v.z); }
    arr.needsUpdate = true;
    const hp = cometHeads.geometry.attributes.position;
    cometAt(d, d.th, _v); hp.setXYZ(cometData.indexOf(d), _v.x, _v.y, _v.z); hp.needsUpdate = true;
  }
}

// ---------------------------------------------------------------- bodies: planets (folders), moons + asteroids (notes)
// Planet types, loosely after the real solar system, repainted in vaporwave colours.
// `icon` colours are used for the sidebar tree icon.
const PLANET_TYPES = [
  { name: 'Mercury', icon: ['#c9b3e0', '#7d6aa0'] },
  { name: 'Venus',   icon: ['#ffd6a5', '#ff9ec4'] },
  { name: 'Earth',   icon: ['#01cdfe', '#05ffa1'] },
  { name: 'Mars',    icon: ['#ff6f91', '#ff9e5e'] },
  { name: 'Jupiter', icon: ['#ffb38a', '#ff2fa8'] },
  { name: 'Saturn',  icon: ['#fff1c4', '#ffc2e0'] },
  { name: 'Uranus',  icon: ['#9ffcff', '#7ae6d8'] },
  { name: 'Neptune', icon: ['#4d6bff', '#7a2cff'] },
];
const T = { MERCURY: 0, VENUS: 1, EARTH: 2, MARS: 3, JUPITER: 4, SATURN: 5, URANUS: 6, NEPTUNE: 7, LUNA: 10, IO: 11, EUROPA: 12, CALLISTO: 13 };

const uActivity = { value: 1 };
const bodyVert = () => RELIEF + `attribute vec3 aC1, aC2; attribute float aSeed, aState, aType, aHeat, aAge, aHue;
  varying vec3 vN, vW, vO, vC1, vC2; varying float vSeed, vState, vType, vHeat, vAge, vHue, vScale;
  void main(){ mat4 m = modelMatrix*instanceMatrix; vec3 pos = position*(1. + relief(normalize(position), aType, aSeed));
    vec4 w = m*vec4(pos,1.); vW = w.xyz; vScale = length(m[0].xyz);
    vN = normalize(mat3(m)*normal); vO = normalize(position); vC1 = aC1; vC2 = aC2; vSeed = aSeed; vState = aState; vType = aType; vHeat = aHeat; vAge = aAge; vHue = aHue;
    gl_Position = projectionMatrix*viewMatrix*w; }`;
// Surface relief, shared by the vertex shader (it really moves the surface: bumpy outlines) and the pixel shader
// (it tilts the lighting, so mountains and crater rims catch the sun). Height is a fraction of the body radius.
const RELIEF = NOISE + `
  // distance to the nearest random crater centre (0 = centre)
  float cells(vec3 p){ vec3 i = floor(p), f = fract(p); float m = 1.5;
    for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++){
      vec3 g = vec3(float(x), float(y), float(z));
      vec3 o = vec3(hash(i + g), hash(i + g + 11.3), hash(i + g + 27.1));
      m = min(m, length(g + o - f)); }
    return m; }
  float gBright = 0., gMare = 0.;   // set by relief(): crater brightness (fresh rims and ejecta), and lunar maria
  // One layer of craters. Each cell holds at most one crater with its own size and age. Fresh craters are deep with a
  // sharp raised rim (big ones get a central peak) and bright ejecta; old ones are worn shallow, with soft, low rims.
  float craterLayer(vec3 p, float dens, float ageBias, inout float bright){
    vec3 i = floor(p), f = fract(p); float h = 0.;
    for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++){
      vec3 g = vec3(float(x), float(y), float(z)), id = i + g;
      if (hash(id + 3.7) > dens) continue;
      vec3 c = g + .15 + .7*vec3(hash(id), hash(id + 11.3), hash(id + 27.1));
      float r = .14 + .34*pow(hash(id + 5.1), 2.5);           // mostly small, a few big
      float d = length(c - f)/r;
      if (d > 2.8) continue;
      float er = smoothstep(.3, 1., mix(hash(id + 9.7), 1., ageBias));   // erosion: 0 fresh .. 1 worn down
      float bowl = d < 1. ? -pow(1. - d*d, mix(.8, 1.8, er)) : 0.;
      float rimW = mix(.14, .5, er);
      float rim = exp(-(d - 1.)*(d - 1.)/(rimW*rimW))*mix(.42, .12, er);
      float peak = r > .32 ? exp(-d*d*30.)*.5*(1. - er) : 0.;
      h += (bowl + rim + peak)*r*mix(.38, .14, er);
      bright += (1. - er)*(rim*1.6 + (d > 1. ? smoothstep(2.8, 1., d)*.35 : -.1));
    }
    return h;
  }
  // Four layers from big basins to tiny pits; height comes back as a fraction of the body's radius.
  float craterField(vec3 o, float s, float dens, float ageBias){
    float h = 0., b = 0.;
    h += craterLayer(o*2.3 + s*5., dens*.55, ageBias, b)/2.3;
    h += craterLayer(o*5.1 + s*9., dens*.8, ageBias, b)/5.1;
    h += craterLayer(o*11. + s*3., dens, ageBias, b)/11.;
    h += craterLayer(o*23. + s*7., dens, ageBias, b)/23.;
    gBright = b;
    return h;
  }
  float ridges(vec3 p){ float r = 1. - abs(2.*fbm(p) - 1.); return r*r; }
  float relief(vec3 o, float type, float s){
    gBright = 0.; gMare = 0.;
  #ifdef ROCK
    return (fbm(o*3. + s*13.) - .5)*.35 + craterField(o, s, .5, .3)*.8;
  #else
    int t = int(type + .5);
    if (t == 0) return craterField(o, s, .9, .35);                                                             // Mercury: crowded with craters
    if (t == 2) { float land = smoothstep(.5, .53, fbm(o*2.1 + s*7.));                                       // Earth: mountain ranges on land
      return land*(.008 + .03*ridges(o*5. + s*3.)*smoothstep(.53, .62, fbm(o*2.1 + s*7.))); }
    if (t == 3) { float v = 1. - smoothstep(0., .35, length(o - normalize(vec3(.6, .35, .7))));             // Mars: old worn craters, hills, one huge volcano
      return craterField(o, s, .45, .75)*.6 + (fbm(o*5. + s) - .5)*.02 + v*v*.06; }
    if (t == 10) { float mare = smoothstep(.5, .62, fbm(o*1.4 + s*3.));                                       // the Moon: craters, and dark flooded maria
      float h = craterField(o, s, .85, .45)*(1. - .7*mare) - mare*.006; gMare = mare; return h; }
    if (t == 11) return (1. - smoothstep(.05, .3, cells(o*4. + s*7.)))*.05 + (fbm(o*6. + s) - .5)*.015;    // Io: volcanic cones
    if (t == 12) return -(1. - smoothstep(.04, .14, abs(sin(fbm(o*2.5 + s*11.)*24.))))*.012;               // Europa: grooves in the ice
    if (t == 13) return craterField(o, s, 1., .6)*.9;                                                         // Callisto: saturated, ancient
    return 0.;                                                                                                  // gas giants, Venus's clouds: smooth
  #endif
  }`;
const MAX_OCC = 48;   // moons, asteroids and planets that can cast a shadow
const bodyFrag = RELIEF + `varying vec3 vN, vW, vO, vC1, vC2; varying float vSeed, vState, vType, vHeat, vAge, vHue, vScale; uniform float uTime, uActivity;
  // regenerated systems: turn a colour around the grey axis (keeps brightness, shifts the hue)
  vec3 hueShift(vec3 c, float a){ const vec3 k = vec3(.57735); float ca = cos(a); return c*ca + cross(k, c)*sin(a) + k*dot(k, c)*(1. - ca); }
  uniform vec4 uOcc[${MAX_OCC}]; uniform int uOccN;
  // Eclipses: is anything between this point and the sun? Each body is a sphere (xyz centre, w radius). The sun has a
  // real size, so a shadow's edge gets softer the farther it falls from the body casting it.
  float eclipse(vec3 P, vec3 L){
    float lit = 1., dSun = length(P);
    for (int i = 0; i < ${MAX_OCC}; i++){
      if (i >= uOccN) break;
      vec4 o = uOcc[i]; vec3 c = o.xyz - P;
      if (dot(c, c) < o.w*o.w*1.25) continue;          // this point is on that body itself
      float t = dot(c, L);
      if (t <= 0.) continue;                           // it's on the far side, away from the sun
      float d = length(c - L*t), pen = max(${SUN_R}.*t/dSun*.5, o.w*.12);
      lit *= mix(.06, 1., smoothstep(o.w - pen, o.w + pen, d));
    }
    return lit; }
  vec3 hex(float r, float g, float b){ return vec3(r, g, b)/255.; }

  void main(){
    vec3 N = normalize(vN), L = normalize(-vW), V = normalize(cameraPosition - vW);
    vec3 o = vO; float s = vSeed;
    // bump lighting from the same relief that shaped the surface (height in world units, slope from screen derivatives)
    float hgt = relief(o, vType, s)*vScale;
    vec3 dpx = dFdx(vW), dpy = dFdy(vW), r1 = cross(dpy, N), r2 = cross(N, dpx);
    float det = dot(dpx, r1);
    if (abs(det) > 1e-9) N = normalize(abs(det)*N - sign(det)*(dFdx(hgt)*r1 + dFdy(hgt)*r2));
    float lat = o.y, lon = atan(o.z, o.x);
    float ecl = eclipse(vW, L);
    float diff = max(dot(N, L), 0.)*ecl;
    float fres = pow(1. - max(dot(N, V), 0.), 2.4);
    vec3 base = vec3(.5); vec3 emit = vec3(0.); vec3 atmC = vec3(0.); float atm = 0., spec = 0., amb = .12;
  #ifdef ROCK
    float n = fbm(o*2.6 + s*17.);
    base = mix(vC2, vC1, smoothstep(.3, .7, n));
    base *= .55 + .55*smoothstep(.42, .58, fbm(o*6. + s*5.));
    atmC = vC1; atm = .35; amb = .16;
  #else
    int t = int(vType + .5);
    if (t == 0) {                       // Mercury: lilac, heavily cratered
      base = mix(hex(90.,70.,120.), hex(190.,150.,200.), fbm(o*3. + s*9.));
      base *= .82 + .35*clamp(gBright, -.3, 1.5);
      atmC = hex(214.,186.,255.); atm = .2;
    } else if (t == 1) {                // Venus: thick swirling peach clouds
      vec3 q = o*2. + vec3(fbm(o*2.5 + uTime*.01), fbm(o*2.5 + 5.), 0.)*1.6;
      float v = fbm(q + vec3(lat*3., 0., 0.));
      base = mix(hex(255.,158.,196.), hex(255.,214.,165.), smoothstep(.3, .65, v));
      base = mix(base, hex(255.,251.,190.), smoothstep(.6, .8, v));
      atmC = hex(255.,190.,170.); atm = 1.; amb = .18;
    } else if (t == 2) {                // Earth: cyan oceans, neon continents, clouds, ice, city lights
      float h = fbm(o*2.1 + s*7.);
      float land = smoothstep(.5, .53, h);
      vec3 ocean = mix(hex(40.,14.,110.), hex(1.,205.,254.), smoothstep(.3, .5, h));
      vec3 ground = mix(hex(5.,255.,161.), hex(255.,113.,206.), smoothstep(.45, .7, fbm(o*5. + 3.)));
      base = mix(ocean, ground, land);
      float ice = smoothstep(.78, .84, abs(lat) + (fbm(o*6.) - .5)*.12);
      base = mix(base, hex(236.,228.,255.), ice);
      float cl = smoothstep(.5, .7, fbm(o*3.4 + vec3(uTime*.006, 0., s)));
      base = mix(base, vec3(1.), cl*.75);
      spec = (1. - land)*(1. - cl)*(1. - ice);
      float night = 1. - smoothstep(0., .18, diff);
      float city = step(.86, hash(floor(o*70.)))*land*(1. - ice)*(1. - cl);
      emit = mix(hex(255.,80.,200.), hex(60.,230.,255.), hash(floor(o*70.) + 3.))*city*night*1.4;
      atmC = hex(80.,220.,255.); atm = 1.4;
    } else if (t == 3) {                // Mars: hot-pink rust, dark maria, polar caps
      base = mix(hex(255.,111.,145.), hex(255.,158.,94.), fbm(o*3. + s*4.));
      base = mix(base, hex(138.,43.,107.), smoothstep(.52, .62, fbm(o*4.5 + 9.))*.7);
      base *= .92 + .15*clamp(gBright, -.3, 1.);
      base = mix(base, hex(255.,230.,245.), smoothstep(.86, .9, abs(lat) + (fbm(o*8.) - .5)*.08));
      atmC = hex(255.,120.,170.); atm = .45;
    } else if (t == 4 || t == 5) {      // Jupiter / Saturn: turbulent bands (Saturn softer)
      float turb = (fbm(o*vec3(3., 10., 3.) + vec3(uTime*.01, 0., s*5.)) - .5);
      float y = lat + turb*(t == 4 ? .16 : .06);
      float b = y*(t == 4 ? 7. : 9.) + 10.;
      float f = fract(b), idx = mod(floor(b), 4.);
      vec3 c0 = t == 4 ? hex(240.,140.,120.) : hex(240.,190.,110.);
      vec3 c1 = t == 4 ? hex(220.,60.,120.) : hex(230.,130.,110.);
      vec3 c2 = t == 4 ? hex(150.,40.,170.) : hex(220.,100.,160.);
      vec3 c3 = t == 4 ? hex(80.,40.,160.) : hex(200.,150.,110.);
      vec3 a = idx < .5 ? c0 : idx < 1.5 ? c1 : idx < 2.5 ? c2 : c3;
      vec3 bb = idx < .5 ? c1 : idx < 1.5 ? c2 : idx < 2.5 ? c3 : c0;
      base = mix(a, bb, smoothstep(.75, 1., f));
      base *= .9 + .2*fbm(o*vec3(6., 30., 6.) + s);
      if (t == 4) {                     // the Great (magenta) Spot
        float d = length(vec2((lon - 1.2)*1.5, (lat + .36)*5.));
        float sw = fbm(vec3(d*4., lon*2., uTime*.05));
        base = mix(base, mix(hex(255.,47.,168.), hex(255.,200.,230.), smoothstep(.2, .5, d)*sw), 1. - smoothstep(.42, .55, d));
      }
      atmC = t == 4 ? hex(255.,170.,200.) : hex(255.,230.,180.); atm = .55; amb = .15;
    } else if (t == 6) {                // Uranus: smooth pale cyan-mint haze
      base = mix(hex(122.,230.,216.), hex(170.,252.,255.), smoothstep(-.6, .8, lat));
      base *= .96 + .06*sin(lat*24. + fbm(o*4.)*2.);
      atmC = hex(150.,255.,255.); atm = 1.1; amb = .16;
    } else if (t == 7) {                // Neptune: deep violet-blue, white streaks, dark spot
      base = mix(hex(42.,26.,140.), hex(77.,107.,255.), smoothstep(-.8, .8, lat + (fbm(o*3. + s) - .5)*.5));
      float streak = smoothstep(.62, .7, fbm(o*vec3(2., 14., 2.) + vec3(uTime*.02, 0., 0.)));
      base = mix(base, hex(220.,240.,255.), streak*.8);
      float d = length(vec2((lon + .8)*1.6, (lat - .25)*4.5));
      base *= mix(.45, 1., smoothstep(.25, .4, d));
      atmC = hex(100.,140.,255.); atm = 1.2;
    } else if (t == 10) {               // grey-lilac cratered moon
      base = mix(hex(120.,110.,140.), hex(222.,214.,236.), fbm(o*2.5 + s*9.));
      base = mix(base, hex(72.,64.,98.), gMare*.75);
      base *= .82 + .38*clamp(gBright, -.3, 1.5);
    } else if (t == 11) {               // Io: yellow with pink volcanic spots
      base = mix(hex(255.,251.,150.), hex(255.,214.,120.), fbm(o*3. + s*3.));
      float m = cells(o*4. + s*7.);
      base = mix(hex(255.,60.,150.), base, smoothstep(.08, .22, m));
      base = mix(hex(60.,20.,40.), base, smoothstep(.02, .07, m));
    } else if (t == 12) {               // Europa: cracked ice
      base = mix(hex(230.,245.,255.), hex(200.,220.,245.), fbm(o*4. + s*3.));
      float c = abs(sin(fbm(o*2.5 + s*11.)*24.));
      base = mix(hex(255.,120.,170.), base, smoothstep(.04, .14, c));
      atmC = hex(200.,240.,255.); atm = .3;
    } else {                            // Callisto: dark violet with bright speckles
      base = mix(hex(60.,40.,80.), hex(110.,80.,130.), fbm(o*3. + s*5.));
      base = mix(base, hex(240.,225.,255.), step(.93, hash(floor(o*40. + s*9.))));
      base *= .82 + .4*clamp(gBright, -.3, 1.5);
    }
  #endif
    vec3 H = normalize(L + V);
    if (vHue != 0.) { base = max(hueShift(base, vHue), 0.); atmC = max(hueShift(atmC, vHue), 0.); }
    vec3 col = base*(amb + .92*diff) + emit;
    col += vec3(.8, .95, 1.)*pow(max(dot(N, H), 0.), 60.)*spec*.6*diff;
    col += atmC*fres*atm*(.12 + .55*diff);
    // activity heat: fresh edits pulse with a hot rim, forgotten notes fade toward grey
    vec3 heatC = mix(vec3(1., .3, .75), vec3(.3, .95, 1.), .5 + .5*sin(uTime*2.));
    col += heatC*vHeat*uActivity*(pow(1. - max(dot(N, V), 0.), 1.6)*(.9 + .5*sin(uTime*3. + vSeed*20.)) + .06);
    col = mix(col, vec3(dot(col, vec3(.3, .59, .11)))*.75, vAge*uActivity*.85);
    col *= mix(.3, 1., ecl);   // in a shadow the glow and atmosphere dim too, so the shadow reads through the bloom
    float k = vState < .5 ? .3 : vState > 1.5 ? 1.12 : 1.;
    gl_FragColor = vec4(col*k, 1.);
  }`;
const uOcc = { value: Array.from({ length: MAX_OCC }, () => new THREE.Vector4()) }, uOccN = { value: 0 };
// Atmospheres: a glowing shell around each planet that has air. Each pixel works out how much air its line of sight
// passes through (a thin ring at the limb, a faint haze over the disc), lit on the day side with a sunset band at the terminator.
const ATMOS = {   // colour, thickness (fraction of the radius), strength
  [T.VENUS]: ['#ff9eb4', 0.17, 0.8], [T.EARTH]: ['#3cc8ff', 0.13, 0.95], [T.MARS]: ['#ff6ea0', 0.08, 0.7],
  [T.JUPITER]: ['#ff9ec8', 0.07, 0.55], [T.SATURN]: ['#ffd99e', 0.07, 0.5], [T.URANUS]: ['#78ffff', 0.11, 0.8], [T.NEPTUNE]: ['#6a8cff', 0.11, 0.9],
};
const atmosMat = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: `attribute vec3 aCol; attribute float aThick, aK; varying vec3 vW, vC, vCol; varying float vR, vT, vK;
    void main(){ mat4 m = modelMatrix*instanceMatrix; vec4 w = m*vec4(position, 1.); vW = w.xyz; vC = (m*vec4(0., 0., 0., 1.)).xyz;
      vR = length(m[0].xyz); vT = aThick; vK = aK; vCol = aCol; gl_Position = projectionMatrix*viewMatrix*w; }`,
  fragmentShader: `varying vec3 vW, vC, vCol; varying float vR, vT, vK;
    void main(){
      vec3 rd = normalize(vW - cameraPosition), oc = vC - cameraPosition;
      float tc = dot(oc, rd); vec3 near = cameraPosition + rd*tc - vC; float b = length(near);
      float Rs = vR, R = vR/(1. + vT);
      float dens = b > R ? pow(clamp((Rs - b)/(Rs - R), 0., 1.), 1.35) : pow(b/R, 6.)*.4;
      vec3 n = b > 1e-4 ? near/b : -rd, L = normalize(-vC);
      float sunF = dot(n, L), lit = mix(.3, 1., smoothstep(-.3, .45, sunF));   // a faint ring shows on the night side too
      vec3 sunset = vec3(1., .42, .55)*smoothstep(-.35, -.02, sunF)*(1. - smoothstep(-.02, .3, sunF));
      gl_FragColor = vec4((vCol*lit + sunset*.8)*dens*vK, 1.);
    }`,
});
const planetMat = new THREE.ShaderMaterial({ uniforms: { uTime, uActivity, uOcc, uOccN }, vertexShader: bodyVert(), fragmentShader: bodyFrag });
const rockMat = new THREE.ShaderMaterial({ uniforms: { uTime, uActivity, uOcc, uOccN }, vertexShader: bodyVert(), fragmentShader: bodyFrag, defines: { ROCK: 1 } });

// lumpy asteroid: icosahedron pushed in/out by a position hash (shared corners move together, so no cracks)
const rockGeo = (() => {
  const g = new THREE.IcosahedronGeometry(1, 1), p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const h = Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719) * 43758.5453;
    v.multiplyScalar(0.72 + 0.5 * (h - Math.floor(h)));
    p.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  return g;
})();


let rogueGlow = null;
let data = null, notes = [], worlds = [], rogues = [], mesh = {}, sunOrbits = null, linkLines = null, rogueTrails = null;
let selected = -1, hovered = null, focusWorld = null, pickables = [];
const labelsEl = $('#labels');
const system = new THREE.Group();
scene.add(system);

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function strHash(s) { let h = 2166136261; for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619); return h >>> 0; }
const euler = (x, y, z) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
const DAY = 864e5;

// ---------------------------------------------------------------- loading + live updates
let loading = null, firstLoad = true;
async function load({ quiet = false } = {}) {
  if (loading) return loading;
  loading = (async () => {
    if (!quiet) { $('#loading').style.display = ''; $('#loading').style.opacity = 1; }
    const prev = data ? snapshot() : null;
    data = withoutHidden(await (await fetch('/api/graph')).json());
    build(prev);
    if (firstLoad) {
      firstLoad = false;
      if (EMBED) toHost({ type: 'ready' });
      if (WALLPAPER) { startWallpaper(); return; }   // the plugin answers with the note you're reading
      const m = location.hash.match(/note=(\d+)/), wm = location.hash.match(/world=([^&]+)/), pm = location.hash.match(/path=([^&]+)/);
      const pn = pm && notes.find(n => n.rel === decodeURIComponent(pm[1]));
      if (pn) { select(pn.id, true); return; }
      const W0 = wm && worlds.find(W => W.name === decodeURIComponent(wm[1]));
      if (m && notes[+m[1]]) select(+m[1], true);
      else if (W0) focusOn(W0);
      else if (store.data.camera) {
        const c = store.data.camera;
        camera.position.set(...c.pos); controls.target.set(...c.target);
      }
    }
    if (!quiet) setTimeout(() => { $('#loading').style.opacity = 0; setTimeout(() => ($('#loading').style.display = 'none'), 800); }, 300);
  })().finally(() => { loading = null; });
  return loading;
}
// Remember where everything was, so a rescan doesn't make the system jump.
// Hidden planets (right-click a planet → Hide planet). Only the view changes: the folder and its notes stay in the vault.
// Their notes are dropped before building, and ids are renumbered, so each note keeps its server id in sid.
let hiddenInfo = [];
function withoutHidden(raw) {
  const hide = new Set(store.data.hiddenWorlds || []);
  const info = new Map();
  const keep = raw.notes.filter(n => {
    if (n.id === raw.home || !hide.has(n.cluster)) return true;
    const h = info.get(n.cluster) || info.set(n.cluster, { key: n.cluster, name: n.clusterName, count: 0 }).get(n.cluster);
    h.count++;
    return false;
  });
  hiddenInfo = [...info.values()].sort((a, b) => a.name.localeCompare(b.name));
  if (!info.size) { raw.notes.forEach(n => (n.sid = n.id)); raw.sidToId = null; return raw; }
  const map = new Map();
  const ns = keep.map((n, k) => { map.set(n.id, k); return { ...n, sid: n.id, id: k, degree: 0 }; });
  const links = raw.links.filter(([a, b]) => map.has(a) && map.has(b)).map(([a, b]) => [map.get(a), map.get(b)]);
  for (const [a, b] of links) { ns[a].degree++; ns[b].degree++; }
  return { ...raw, notes: ns, links, home: map.has(raw.home) ? map.get(raw.home) : -1, sidToId: map };
}
const localId = sid => (data?.sidToId ? data.sidToId.get(sid) : sid);
async function hideWorld(W) {
  const r = await window.WM.ask(`Hide the planet "${W.name}"?\n\nIts ${W.notes.length} note(s) stay in your vault; this only takes the planet off the map. Bring it back from File → Hidden planets.`, { title: 'Hide planet', buttons: ['Hide', 'Cancel'] });
  if (r.button !== 'Hide') return;
  store.set('hiddenWorlds', [...new Set([...(store.data.hiddenWorlds || []), W.key])]);
  if (focusWorld === W || follow === W || (selected >= 0 && notes[selected]?.cluster === W.key)) { selected = -1; follow = null; focusWorld = null; window.WM.close('win-note'); }
  await load({ quiet: true });
  $('#status-main').textContent = `Hid ${W.name}. File → Hidden planets brings it back.`;
}
async function unhide(keys) {
  const drop = new Set(keys), name = hiddenInfo.find(h => h.key === keys[0])?.name || keys[0];
  store.set('hiddenWorlds', (store.data.hiddenWorlds || []).filter(k => !drop.has(k)));
  await load({ quiet: true });
  $('#status-main').textContent = keys.length === 1 ? `${name} is back.` : 'All hidden planets are back.';
}
function hiddenMenu(x, y) {
  if (!hiddenInfo.length) { window.WM.contextMenu(x, y, [{ label: 'No hidden planets', disabled: true }]); return; }
  window.WM.contextMenu(x, y, [
    ...hiddenInfo.map(h => ({ label: `Show ${h.name} (${h.count} notes)`, run: () => unhide([h.key]) })),
    '-',
    { label: 'Show all', bold: true, run: () => unhide(hiddenInfo.map(h => h.key)) },
  ]);
}

function snapshot() {
  const s = { worlds: new Map(), notes: new Map(), selectedRel: selected >= 0 ? notes[selected]?.rel : null, focusKey: focusWorld?.key, followRel: follow && !follow.isWorld ? follow.rel : null, followKey: follow?.isWorld ? follow.key : null };
  for (const W of worlds) s.worlds.set(W.key, { theta: W.theta, spin: W.spin });
  for (const n of notes) if (n.theta !== undefined) s.notes.set(n.rel, { theta: n.theta });
  return s;
}
function connectEvents() {
  if (!window.EventSource || location.hash.includes('nolive')) return; // headless test runs can't idle with a stream open
  const es = new EventSource('/api/events');
  let t = null;
  es.addEventListener('change', () => { clearTimeout(t); t = setTimeout(() => load({ quiet: true }), 250); });
  // the Obsidian plugin asked to show a note
  es.addEventListener('focus', async e => {
    const { rel } = JSON.parse(e.data || '{}');
    await load({ quiet: true });
    const n = notes.find(x => x.rel === rel);
    if (n) { if (saver) stopSaver(); window.WM.open('win-galaxy'); select(n.id, true); }
  });
  es.onerror = () => { es.close(); setTimeout(connectEvents, 5000); };
}
// the plugin talks to its tab directly: show the note you just opened in Obsidian (without sending it back)
addEventListener('message', async e => {
  if (!EMBED || e.source !== window.parent || e.data?.source !== 'vault-solar-system-host') return;
  if (e.data.type === 'focus') {
    const n = notes.find(x => x.rel === e.data.path);
    if (!n || n.id === selected) return;
    if (saver) stopSaver();
    select(n.id, true, { quiet: true, fromHost: true });
  } else if (e.data.type === 'reload') load({ quiet: true });
});

function clearSystem() {
  const kill = o => { o.children.forEach(kill); o.geometry?.dispose(); };
  for (const o of [...system.children]) { kill(o); system.remove(o); }
  mesh = {};
  labelsEl.innerHTML = '';
}

function ringPositions(r, seg, q, out, offset, y = 0) {
  for (let s = 0; s < seg; s++) for (let j = 0; j < 2; j++) {
    const a = ((s + j) / seg) * Math.PI * 2;
    _v.set(Math.cos(a) * r, y, Math.sin(a) * r);
    if (q) _v.applyQuaternion(q);
    out.set([_v.x, _v.y, _v.z], offset + (s * 2 + j) * 3);
  }
}

// Saturn's broad pastel rings (with a Cassini gap) or Uranus's thin neon hoops, in the planet's equator.
function makePlanetRing(W) {
  const saturn = W.type === T.SATURN;
  const rIn = W.radius * (saturn ? 1.3 : 1.55), rOut = W.radius * (saturn ? 2.3 : 1.95);
  const m = new THREE.Mesh(new THREE.RingGeometry(rIn, rOut, 160, 1), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uIn: { value: rIn }, uOut: { value: rOut }, uSaturn: { value: saturn ? 1 : 0 },
      uA: { value: new THREE.Color(saturn ? '#fff1c4' : '#9ffcff') }, uB: { value: new THREE.Color(saturn ? '#ff9ec4' : '#ff71ce') } },
    vertexShader: `varying vec2 vP; varying vec3 vW; void main(){ vP = position.xy; vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz;
      gl_Position = projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `varying vec2 vP; varying vec3 vW; uniform float uIn, uOut, uSaturn; uniform vec3 uA, uB;
      void main(){
        float t = (length(vP) - uIn)/(uOut - uIn);
        float dens;
        if (uSaturn > .5) {
          dens = .45 + .55*(.5 + .5*sin(t*95. + sin(t*21.)*3.));
          dens *= smoothstep(0., .06, t)*(1. - smoothstep(.9, 1., t));
          dens *= smoothstep(.015, .035, abs(t - .64));          // Cassini division
          dens *= mix(.55, 1., smoothstep(.0, .3, t));
        } else {
          dens = smoothstep(.75, 1., .5 + .5*sin(t*32.))*.9 + .08;
          dens *= smoothstep(0., .05, t)*(1. - smoothstep(.95, 1., t));
        }
        vec3 col = mix(uA, uB, smoothstep(.1, 1., t));
        float lit = .55 + .45*max(dot(normalize(-vW), vec3(0., 1., 0.)), 0.);
        gl_FragColor = vec4(col*lit*.85, dens*(uSaturn > .5 ? .85 : .7));
      }`,
  }));
  m.rotation.x = -Math.PI / 2;
  return m;
}

// Activity: how recently a note was touched. heat 1 = edited in the last day, fading over two weeks;
// age 1 = untouched for a year or more (starts greying after two months).
function activity(n, now) {
  const days = (now - n.mtime) / DAY;
  n.heat = Math.max(0, 1 - Math.max(0, days - 1) / 13);
  n.age = THREE.MathUtils.clamp((days - 60) / 300, 0, 1);
}

function makeBodies(items, geo, mat, colorFn) {
  if (!items.length) return null;
  const g = geo.clone(), N = items.length;
  const c1 = new Float32Array(N * 3), c2 = new Float32Array(N * 3), sd = new Float32Array(N), ty = new Float32Array(N), hu = new Float32Array(N);
  items.forEach((it, i) => {
    it.inst = i;
    const [A, B, type = 0, hue = 0] = colorFn(it);
    c1.set([A.r, A.g, A.b], i * 3); c2.set([B.r, B.g, B.b], i * 3); sd[i] = it.seed; ty[i] = type; hu[i] = hue;
  });
  g.setAttribute('aType', new THREE.InstancedBufferAttribute(ty, 1));
  g.setAttribute('aHue', new THREE.InstancedBufferAttribute(hu, 1));
  g.setAttribute('aC1', new THREE.InstancedBufferAttribute(c1, 3));
  g.setAttribute('aC2', new THREE.InstancedBufferAttribute(c2, 3));
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sd, 1));
  g.setAttribute('aState', new THREE.InstancedBufferAttribute(new Float32Array(N).fill(1), 1));
  g.setAttribute('aHeat', new THREE.InstancedBufferAttribute(new Float32Array(items.map(it => it.heat || 0)), 1));
  g.setAttribute('aAge', new THREE.InstancedBufferAttribute(new Float32Array(items.map(it => it.age || 0)), 1));
  const m = new THREE.InstancedMesh(g, mat, N);
  m.frustumCulled = false;
  m.userData.items = items;
  system.add(m);
  return m;
}

function build(prev) {
  clearSystem();
  notes = data.notes;
  const home = data.home, now = Date.now();
  const homeNote = home >= 0 ? notes[home] : null;
  if (homeNote) Object.assign(homeNote, { pos: new THREE.Vector3(), radius: SUN_R, kind: 'sun', world: null });
  notes.forEach(n => activity(n, now));

  const map = new Map();
  for (const n of notes) {
    if (n.id === home) continue;
    if (!map.has(n.cluster)) map.set(n.cluster, { key: n.cluster, name: n.clusterName, notes: [], isWorld: true });
    map.get(n.cluster).notes.push(n);
  }
  worlds = [...map.values()].sort((a, b) => a.notes.length - b.notes.length || a.name.localeCompare(b.name));

  const MOON_MAX = Math.max(1, store.data.moonMax | 0), BELT_MIN = Math.max(2, store.data.beltMin | 0);
  const compact = worlds.length > 10 ? Math.max(0.35, 10 / worlds.length) : 1;   // many folders: pack orbits tighter
  // The biggest folder is the Jupiter; the rest are spread across the other planet types, inner to outer.
  const others = [T.MERCURY, T.VENUS, T.EARTH, T.MARS, T.SATURN, T.URANUS, T.NEPTUNE];
  // Regenerate (File menu / toolbar): a seed reshuffles which real planet each folder looks like, nudges colours and
  // moves every surface pattern. Seed 0 is the classic layout. The biggest folder is always a gas giant.
  const SEED = store.data.worldSeed >>> 0;
  if (SEED) { const S = rng(SEED); for (let i = others.length - 1; i > 0; i--) { const j = Math.floor(S() * (i + 1)); [others[i], others[j]] = [others[j], others[i]]; } }
  const giant = SEED && rng(SEED + 7)() < 0.3 ? T.SATURN : T.JUPITER;
  const typeFor = wi => {
    const m = worlds.length - 1;
    if (wi === m) return giant;
    if (m === 1) return SEED ? others[0] : T.EARTH;
    return others[Math.round((wi * (others.length - 1)) / (m - 1)) % others.length];
  };
  const seedOf = key => strHash(key) + SEED * 7919;
  const MOON_TYPES = [T.LUNA, T.IO, T.EUROPA, T.CALLISTO];
  let orbit = SUN_R + 55;
  rogues = [];
  worlds.forEach((W, wi) => {
    const R = rng(seedOf(W.key)), H = rng(seedOf(W.key) + 31337);
    W.type = typeFor(wi);
    W.typeName = PLANET_TYPES[W.type].name;
    W.hue = SEED ? (H() - 0.5) * 0.9 : 0;    // up to about 25° either way: still recognisably that planet
    W.color = W.hue ? PLANET_TYPES[W.type].icon.map(c => '#' + new THREE.Color(c).offsetHSL(W.hue / 6.283, 0, 0).getHexString()) : PLANET_TYPES[W.type].icon;
    W.notes.sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title));
    // Notes with no links at all drift free of their planet as rogue comets.
    W.rogues = state.rogues ? W.notes.filter(n => n.degree === 0) : [];
    const bound = W.notes.filter(n => !W.rogues.includes(n));
    const many = bound.length >= BELT_MIN;
    W.moons = many ? bound.slice(0, MOON_MAX) : bound;
    W.rocks = many ? bound.slice(MOON_MAX) : [];
    W.heat = Math.max(0, ...W.notes.map(n => n.heat));
    W.age = Math.min(1, ...W.notes.map(n => n.age));
    W.lastEdit = Math.max(...W.notes.map(n => n.mtime));
    W.radius = 10 + Math.sqrt(W.notes.length) * 3.2;
    W.tilt = W.type === T.URANUS
      ? euler(Math.PI / 2 - 0.12, R() * 6.28, 0)            // Uranus rolls on its side, moons and rings too
      : euler((R() - 0.5) * 0.55, R() * 6.28, (R() - 0.5) * 0.55);
    W.seed = R(); W.pos = new THREE.Vector3(); W.spin = 0;
    let a = W.radius * (W.type === T.SATURN ? 2.45 : W.type === T.URANUS ? 2.1 : 1.35);
    W.moons.forEach((n, k) => {
      Object.assign(n, { kind: 'moon', world: W, seed: R(), pos: new THREE.Vector3() });
      n.moonType = MOON_TYPES[Math.floor(R() * MOON_TYPES.length)];
      n.hue = SEED ? W.hue * 0.5 + (H() - 0.5) * 0.5 : 0;
      n.radius = 2 + Math.sqrt(n.degree) * 0.7 + Math.min(n.size / 6000, 1.4);
      a += n.radius * 2 + (k ? 3 : 2);
      n.orbitR = a; n.theta = R() * 6.28; n.omega = 0.7 / Math.pow(a / 12, 1.5);
      n.incl = euler((R() - 0.5) * 0.3, 0, (R() - 0.5) * 0.3);
    });
    W.ext = a + 3;
    if (W.rocks.length) {
      W.beltIn = W.ext + 4;
      W.beltOut = W.beltIn + 8 + Math.sqrt(W.rocks.length) * 2.4;
      W.rocks.forEach(n => {
        Object.assign(n, { kind: 'asteroid', world: W, seed: R(), pos: new THREE.Vector3() });
        n.radius = 1.2 + Math.sqrt(n.degree) * 0.4 + Math.min(n.size / 8000, 1);
        n.orbitR = W.beltIn + R() * (W.beltOut - W.beltIn);
        n.theta = R() * 6.28; n.omega = 0.45 / Math.pow(n.orbitR / 12, 1.5);
        n.yOff = (R() - 0.5) * 3;
        n.spinAxis = new THREE.Vector3(R() - 0.5, R() - 0.5, R() - 0.5).normalize();
        n.spinRate = 0.3 + R() * 1.2;
        n.shape = new THREE.Vector3(1 + R() * 0.6, 0.65 + R() * 0.35, 0.9 + R() * 0.4);
      });
      W.ext = W.beltOut + 2;
    }
    W.orbitR = orbit + W.ext;
    orbit = W.orbitR + W.ext + 26 * compact;
    W.theta = R() * 6.28;
    W.omega = 0.05 / Math.pow(W.orbitR / 150, 1.5);
    W.plane = euler((R() - 0.5) * 0.04, 0, (R() - 0.5) * 0.04);
    W.local = new THREE.Group();
    system.add(W.local);
    for (const n of W.rogues) { n.world = W; rogues.push(n); }
  });
  const outer = orbit;

  // Rogue comets: long eccentric, steeply inclined orbits around the whole system
  rogues.forEach(n => {
    const R = rng(seedOf(n.rel));
    Object.assign(n, { kind: 'rogue', seed: R(), pos: new THREE.Vector3(), moonType: T.EUROPA });
    n.radius = 2.2 + Math.min(n.size / 5000, 1.6);
    n.a = outer * (0.55 + R() * 0.4); n.e = 0.55 + R() * 0.3;
    n.rot = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler((R() - 0.5) * 1.6, R() * 6.28, (R() - 0.5) * 1.2));
    n.theta = R() * 6.28; n.omega = 0.035 * (R() < 0.5 ? -1 : 1) * (0.7 + R() * 0.6);
  });

  // Keep positions from before a rescan; brand-new notes launch out of the sun.
  if (prev) {
    for (const W of worlds) { const p = prev.worlds.get(W.key); if (p) { W.theta = p.theta; W.spin = p.spin; } }
    const fresh = [];
    for (const n of notes) {
      const p = prev.notes.get(n.rel);
      if (p) { if (n.theta !== undefined) n.theta = p.theta; }
      else if (n.kind !== 'sun') { n.launch = 0; fresh.push(n); }
    }
    if (fresh.length && fresh.length < 25) {
      sfx.launch();
      window.WM.balloon(fresh.length === 1 ? 'New note' : `${fresh.length} new notes`,
        fresh.length === 1 ? `${fresh[0].title} joined ${fresh[0].world ? fresh[0].world.name : 'the system'}.` : fresh.slice(0, 4).map(n => n.title).join(', ') + (fresh.length > 4 ? '…' : ''));
    } else fresh.forEach(n => delete n.launch);
  }

  const moons = worlds.flatMap(W => W.moons), rocks = worlds.flatMap(W => W.rocks);
  const white = new THREE.Color('#ffffff');
  mesh.planets = makeBodies(worlds, new THREE.SphereGeometry(1, 96, 48), planetMat, W => [new THREE.Color(W.color[0]), new THREE.Color(W.color[1]), W.type, W.hue]);
  {
    const airy = worlds.filter(W => ATMOS[W.type]);
    worlds.forEach(W => (W.atmInst = -1));
    if (airy.length) {
      const g = new THREE.SphereGeometry(1, 64, 32), N = airy.length;
      const col = new Float32Array(N * 3), th = new Float32Array(N), kk = new Float32Array(N);
      airy.forEach((W, i) => {
        const [hex, thick, k] = ATMOS[W.type], c = new THREE.Color(hex);
        if (W.hue) c.offsetHSL(W.hue / 6.283, 0, 0);
        W.atmInst = i; W.atmThick = thick;
        col.set([c.r, c.g, c.b], i * 3); th[i] = thick; kk[i] = k;
      });
      g.setAttribute('aCol', new THREE.InstancedBufferAttribute(col, 3));
      g.setAttribute('aThick', new THREE.InstancedBufferAttribute(th, 1));
      g.setAttribute('aK', new THREE.InstancedBufferAttribute(kk, 1));
      mesh.atmos = new THREE.InstancedMesh(g, atmosMat, N);
      mesh.atmos.frustumCulled = false;
      mesh.atmos.renderOrder = 2;
      system.add(mesh.atmos);
    } else mesh.atmos = null;
  }
  mesh.moons = makeBodies(moons, new THREE.SphereGeometry(1, 72, 36), planetMat, n => [new THREE.Color(n.world.color[0]), new THREE.Color(n.world.color[1]), n.moonType, n.hue]);
  mesh.rocks = makeBodies(rocks, rockGeo, rockMat, n => [new THREE.Color('#c9b8e8').lerp(new THREE.Color(n.world.color[0]), 0.3), new THREE.Color('#3b2c58')]);
  rogueGlow = rogues.length ? glowPoints(rogues.length, new Float32Array(rogues.flatMap(n => { const c = new THREE.Color(n.world.color[0]).lerp(white, 0.5); return [c.r * 0.7, c.g * 0.7, c.b * 0.7]; })), 26) : null;
  if (rogueGlow) system.add(rogueGlow);
  mesh.rogues = makeBodies(rogues, new THREE.SphereGeometry(1, 24, 12), planetMat, n => [new THREE.Color('#dff8ff'), new THREE.Color(n.world.color[0]), T.EUROPA]);

  // Belt dust + orbit paths that ride along with each planet
  for (const W of worlds) {
    const R = rng(strHash(W.key) + 99), SEG = 96;
    if (W.type === T.SATURN || W.type === T.URANUS) W.local.add(makePlanetRing(W));
    const rings = [...W.moons.map(n => ({ r: n.orbitR, q: n.incl, n }))];
    if (W.rocks.length) rings.push({ r: W.beltIn, q: null, belt: true }, { r: W.beltOut, q: null, belt: true });
    const pos = new Float32Array(Math.max(1, rings.length) * SEG * 6);
    rings.forEach((rg, i) => ringPositions(rg.r, SEG, rg.q, pos, i * SEG * 6));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.length), 3));
    W.orbits = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, ...additive }));
    W.orbits.userData = { rings, SEG };
    W.local.add(W.orbits);
    if (W.rocks.length) {
      const N = 260 + W.rocks.length * 22, dp = new Float32Array(N * 3), dc = new Float32Array(N * 3);
      const c = new THREE.Color(W.color[0]).lerp(white, 0.5);
      for (let i = 0; i < N; i++) {
        const r = W.beltIn + R() * (W.beltOut - W.beltIn), a = R() * 6.28;
        dp.set([Math.cos(a) * r, (R() - 0.5) * 3.5, Math.sin(a) * r], i * 3);
        const k = 0.25 + R() * 0.45; dc.set([c.r * k, c.g * k, c.b * k], i * 3);
      }
      const dg = new THREE.BufferGeometry();
      dg.setAttribute('position', new THREE.BufferAttribute(dp, 3));
      dg.setAttribute('aColor', new THREE.BufferAttribute(dc, 3));
      dg.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(N).map(() => 0.6 + R() * 1.3), 1));
      W.dust = new THREE.Points(dg, new THREE.ShaderMaterial({
        ...additive, uniforms: { uPR: { value: PR } },
        vertexShader: `attribute vec3 aColor; attribute float aSize; uniform float uPR; varying vec3 vC;
          void main(){ vC = aColor; vec4 mv = modelViewMatrix*vec4(position,1.); gl_PointSize = aSize*uPR*(220./-mv.z); gl_Position = projectionMatrix*mv; }`,
        fragmentShader: ROUND + `varying vec3 vC; void main(){ gl_FragColor = vec4(vC*roundGlow(gl_PointCoord), 1.); }`,
      }));
      W.dust.frustumCulled = false;
      W.dustSpin = new THREE.Group();
      W.dustSpin.add(W.dust);
      W.local.add(W.dustSpin);
    }
  }

  // Planet orbits around the sun
  {
    const SEG = 192, pos = new Float32Array(Math.max(1, worlds.length) * SEG * 6);
    worlds.forEach((W, i) => ringPositions(W.orbitR, SEG, W.plane, pos, i * SEG * 6));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.length), 3));
    sunOrbits = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, ...additive }));
    sunOrbits.userData.SEG = SEG;
    system.add(sunOrbits);
  }

  // Rogue comet tails
  {
    const TL = 40, g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(Math.max(1, rogues.length) * TL * 6), 3));
    const col = new Float32Array(Math.max(1, rogues.length) * TL * 6), c = new THREE.Color();
    rogues.forEach((n, i) => {
      c.set(n.world.color[0]).lerp(white, 0.4);
      for (let k = 0; k < TL; k++) for (let j = 0; j < 2; j++) {
        const f = Math.pow(1 - (k + j) / TL, 2) * 0.8;
        col.set([c.r * f, c.g * f, c.b * f], ((i * TL + k) * 2 + j) * 3);
      }
    });
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    rogueTrails = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, ...additive }));
    rogueTrails.frustumCulled = false;
    rogueTrails.userData.TL = TL;
    system.add(rogueTrails);
  }

  buildLinks();

  // Labels: one per planet
  for (const W of worlds) {
    const el = document.createElement('div');
    el.className = 'cluster-label';
    el.innerHTML = `<div class="name"></div><div class="count"></div>`;
    el.querySelector('.name').textContent = W.name;
    const bits = [];
    if (W.moons.length) bits.push(`${W.moons.length} moon${W.moons.length === 1 ? '' : 's'}`);
    if (W.rocks.length) bits.push(`${W.rocks.length} asteroids`);
    if (W.rogues.length) bits.push(`${W.rogues.length} rogue`);
    el.querySelector('.count').textContent = bits.join(' · ');
    el.onclick = () => focusOn(W);
    el.oncontextmenu = e => { e.preventDefault(); worldMenu(W, e.clientX, e.clientY); };
    labelsEl.append(el);
    W.label = el;
  }
  const pill = document.createElement('button');
  pill.className = 'btn home-pill';
  pill.textContent = homeNote ? 'Home' : 'Vault';
  pill.onclick = () => homeNote && select(home, true);
  labelsEl.append(pill);
  labelsEl.homePill = pill;

  pickables = [...worlds, ...moons, ...rocks, ...rogues];
  if (homeNote) pickables.push(homeNote);
  fitView(outer);
  buildTags();
  update(0);
  paint();
  buildTree();
  $('#main-title').textContent = `Vault Solar System - ${data.vault}`;
  $('#status-counts').textContent = `${worlds.length} planet(s) · ${moons.length} moon(s) · ${rocks.length} asteroid(s)` + (rogues.length ? ` · ${rogues.length} rogue comet(s)` : '') + ` · ${data.links.length} link(s)` + (hiddenInfo.length ? ` · ${hiddenInfo.length} hidden` : '');

  // restore selection / focus by path, since ids can shift when notes are added
  const reSel = prev?.selectedRel ? notes.find(n => n.rel === prev.selectedRel) : selected >= 0 ? notes[selected] : null;
  selected = -1; focusWorld = null; follow = null;
  if (prev?.focusKey) focusWorld = worlds.find(W => W.key === prev.focusKey) || null;
  if (prev?.followKey) follow = worlds.find(W => W.key === prev.followKey) || null;
  if (reSel) { select(reSel.id, false, { quiet: true }); }
  api.onBuild.forEach(f => f(prev));
  paint();
}

// Size the home view, zoom limit and scenery to fit however many planets there are.
function fitView(outer) {
  const k = Math.max(1, outer / 520);
  HOME_VIEW.pos.set(0, 520 * k, 900 * k);
  controls.maxDistance = 2200 * k;
  camera.far = 12000 * k; camera.updateProjectionMatrix();
  terrain.scale.set(k, 1, k);
  scenery.setScale(k);
}

// ---------------------------------------------------------------- links: curved arcs, planet-to-planet beams, travelling pulses
// Overview: one beam per pair of linked planets (thicker = more links). Visiting a planet: its own links fade in.
// Hover / select a note: only its links light up, with pulses travelling along them (pink = it links out, cyan = links in).
// Index-style hub notes link to everything, so their lines only show when that hub itself is picked.
const LSEG = 16;
const uFocus = { value: 900 };
const isHub = n => n.kind === 'sun' || /(^|[-_ ])(index|memory|readme|moc|home)$/i.test(n.base) || /\bindex$/i.test(n.title) ||
  (!!n.world && n.world.notes.length > 6 && n.degree >= Math.max(6, n.world.notes.length * 0.5));
const linkMat = new THREE.ShaderMaterial({
  ...additive, uniforms: { uFocus },
  vertexShader: `attribute vec3 aCol; attribute float aK; varying vec3 vCol; varying float vK, vDepth;
    void main(){ vCol = aCol; vK = aK; vec4 mv = modelViewMatrix*vec4(position,1.); vDepth = -mv.z; gl_Position = projectionMatrix*mv; }`,
  fragmentShader: `uniform float uFocus; varying vec3 vCol; varying float vK, vDepth;
    void main(){ if (vK < .001) discard;
      float fade = clamp(1.6 - vDepth/(uFocus*1.4), .12, 1.);      // far-away links fade out
      gl_FragColor = vec4(vCol*vK*fade, 1.); }`,
});
const beamGeo = (() => {
  const N = 48, t = [], sd = [], idx = [];
  for (let i = 0; i <= N; i++) for (const s of [-1, 1]) { t.push(i / N); sd.push(s); }
  for (let i = 0; i < N; i++) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(t.length * 3), 3));
  g.setAttribute('aT', new THREE.BufferAttribute(new Float32Array(t), 1));
  g.setAttribute('aSide', new THREE.BufferAttribute(new Float32Array(sd), 1));
  g.setIndex(idx);
  return g;
})();
// A camera-facing ribbon along a curve, built in the shader so it costs nothing to move every frame.
const beamVert = `attribute float aT, aSide; uniform vec3 uA, uB, uC; uniform float uW; varying float vT, vSide, vDepth;
  void main(){
    float t = aT, u = 1. - t;
    vec3 P = u*u*uA + 2.*u*t*uC + t*t*uB;
    vec3 T = normalize(2.*u*(uC - uA) + 2.*t*(uB - uC));
    vec3 S = normalize(cross(T, normalize(cameraPosition - P)));
    vT = t; vSide = aSide;
    vec4 mv = viewMatrix*vec4(P + S*uW*aSide, 1.); vDepth = -mv.z;
    gl_Position = projectionMatrix*mv; }`;
const beamFrag = `uniform vec3 uC1, uC2; uniform float uK, uTime, uFocus; varying float vT, vSide, vDepth;
  void main(){
    float core = exp(-vSide*vSide*3.5);
    float ends = smoothstep(0., .1, vT)*(1. - smoothstep(.9, 1., vT));
    float pulse = pow(fract(vT*3. - uTime*.22), 12.) + pow(fract((1. - vT)*3. - uTime*.22 + .5), 12.);
    float fade = clamp(1.6 - vDepth/(uFocus*1.4), .2, 1.);
    gl_FragColor = vec4(mix(uC1, uC2, vT)*(core*.3 + pulse*core*.9)*ends*uK*fade, 1.); }`;

let linkK = new Float32Array(0), linkC = new Float32Array(0), linkVis = [], beams = [], beamGroup = null, pulses = null, pulseFor = -2;
function rebuildLinks() {
  for (const o of [linkLines, beamGroup, pulses]) if (o) { system.remove(o); o.geometry?.dispose(); }
  for (const bm of beams) bm.mesh.material.dispose();
  nbCache = null;
  buildLinks();
  paint();
}
function buildLinks() {
  const L = data.links, NV = Math.max(1, L.length) * LSEG * 2;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(NV * 3), 3));
  const col = new Float32Array(NV * 3), c1 = new THREE.Color(), c2 = new THREE.Color(), c = new THREE.Color(), white = new THREE.Color('#ffffff');
  L.forEach(([a, b], i) => {
    const A = notes[a], B = notes[b];
    c1.set(A.world ? A.world.color[0] : '#ffd38a').lerp(white, 0.25);
    c2.set(B.world ? (A.world === B.world ? B.world.color[1] : B.world.color[0]) : '#ffd38a').lerp(white, 0.25);
    for (let s = 0; s < LSEG; s++) for (let j = 0; j < 2; j++) {
      const t = (s + j) / LSEG, prof = 0.25 + 0.75 * Math.pow(Math.abs(2 * t - 1), 1.5);   // bright ends, faint middle
      c.copy(c1).lerp(c2, t).multiplyScalar(prof);
      col.set([c.r, c.g, c.b], ((i * LSEG + s) * 2 + j) * 3);
    }
  });
  g.setAttribute('aCol', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aK', new THREE.BufferAttribute(new Float32Array(NV), 1));
  linkLines = new THREE.LineSegments(g, linkMat);
  linkLines.frustumCulled = false;
  linkLines.visible = state.links;
  system.add(linkLines);
  linkK = new Float32Array(L.length); linkC = new Float32Array(L.length * 3); linkVis = []; pulseFor = -2; pulses = null;

  // planet-to-planet beams, from links between notes in different folders (hub notes left out)
  beamGroup = new THREE.Group();
  beamGroup.visible = state.links;
  system.add(beamGroup);
  const pairs = new Map();
  for (const [a, b] of L) {
    const A = notes[a], B = notes[b];
    if (!A.world || !B.world || A.world === B.world || isHub(A) || isHub(B)) continue;
    const [P, Q] = A.world.inst < B.world.inst ? [A.world, B.world] : [B.world, A.world];
    const key = P.key + '\n' + Q.key;
    if (!pairs.has(key)) pairs.set(key, { P, Q, n: 0 });
    pairs.get(key).n++;
  }
  beams = [...pairs.values()].map(bm => {
    const m = new THREE.Mesh(beamGeo, new THREE.ShaderMaterial({
      ...additive, side: THREE.DoubleSide, vertexShader: beamVert, fragmentShader: beamFrag,
      uniforms: { uA: { value: new THREE.Vector3() }, uB: { value: new THREE.Vector3() }, uC: { value: new THREE.Vector3() },
        uW: { value: 0.8 + Math.sqrt(bm.n) * 0.9 }, uK: { value: 0 }, uTime, uFocus,
        uC1: { value: new THREE.Color(bm.P.color[0]) }, uC2: { value: new THREE.Color(bm.Q.color[0]) } },
    }));
    m.frustumCulled = false;
    beamGroup.add(m);
    return Object.assign(bm, { mesh: m, target: 1 });
  });
}

const _mid = new THREE.Vector3(), _up = new THREE.Vector3();
// Control point of a link's curve: same-folder links arch over their planet, others arch above the system.
function linkCtrl(A, B, nA, nB) {
  const d = A.distanceTo(B), W = nA.world;
  _mid.addVectors(A, B).multiplyScalar(0.5);
  if (W && W === nB.world) _mid.addScaledVector(_up.set(0, 1, 0).applyQuaternion(W.tilt), d * 0.32 + W.radius * 1.1);
  else _mid.y += d * 0.3 + 10;
  return _mid;
}
function bez(A, C, B, t, out) {
  const u = 1 - t, a = u * u, b = 2 * u * t, c = t * t;
  return out.set(a * A.x + b * C.x + c * B.x, a * A.y + b * C.y + c * B.y, a * A.z + b * C.z + c * B.z);
}
const _bz = new THREE.Vector3(), _cc = new THREE.Vector3();
function paintLinks(tag) {
  const L = data.links, ak = linkLines.geometry.attributes.aK, arr = ak.array;
  const hov = hovered && !hovered.isWorld ? hovered.id : -1, hovW = hovered?.isWorld ? hovered : null;
  linkVis = [];
  for (let i = 0; i < L.length; i++) {
    const [a, b] = L[i], A = notes[a], B = notes[b];
    let k = 0;
    if (selected >= 0 && (a === selected || b === selected)) k = 1;
    else if (hov >= 0 && (a === hov || b === hov)) k = 0.6;
    else if (selected < 0 && !isHub(A) && !isHub(B)) {
      if (tag) k = hasTag(A, tag) && hasTag(B, tag) ? 0.45 : 0;
      else if (focusWorld && A.world === focusWorld && B.world === focusWorld) k = 0.16;
      else if (hovW && A.world === hovW && B.world === hovW) k = 0.14;
    }
    if (k && api.linkFilter && !api.linkFilter(A, B)) k = 0;
    linkK[i] = k;
    if (k > 0) linkVis.push(i);
    arr.fill(k, i * LSEG * 2, (i + 1) * LSEG * 2);
  }
  ak.needsUpdate = true;
  for (const bm of beams) {
    bm.target = selected >= 0 ? 0.06 : focusWorld ? (bm.P === focusWorld || bm.Q === focusWorld ? 0.8 : 0.12) : tag ? 0.15 : 1;
    if (api.beamFilter && !api.beamFilter(bm.P, bm.Q)) bm.target = 0;
  }
  buildPulses();
  updateLinks(0);
}
function buildPulses() {
  if (pulseFor === selected) return;
  pulseFor = selected;
  if (pulses) { system.remove(pulses); pulses.geometry.dispose(); pulses = null; }
  if (selected < 0) return;
  const list = [];
  data.links.forEach(([a, b], i) => { if (a === selected || b === selected) for (let p = 0; p < 3; p++) list.push({ i, ph: p / 3 + Math.random() * 0.08, out: a === selected }); });
  if (!list.length) return;
  const g = new THREE.BufferGeometry(), N = list.length, cc = new Float32Array(N * 3);
  const cOut = new THREE.Color('#ff71ce'), cIn = new THREE.Color('#7afcff');
  list.forEach((p, k) => { const c = p.out ? cOut : cIn; cc.set([c.r, c.g, c.b], k * 3); });
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
  g.setAttribute('aColor', new THREE.BufferAttribute(cc, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(N).fill(5), 1));
  pulses = new THREE.Points(g, new THREE.ShaderMaterial({
    ...additive, uniforms: { uPR: { value: PR } },
    vertexShader: `attribute vec3 aColor; attribute float aSize; uniform float uPR; varying vec3 vC;
      void main(){ vC = aColor; vec4 mv = modelViewMatrix*vec4(position,1.); gl_PointSize = aSize*uPR*(220./-mv.z); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: ROUND + `varying vec3 vC; void main(){ gl_FragColor = vec4(vC*roundGlow(gl_PointCoord)*1.4, 1.); }`,
  }));
  pulses.frustumCulled = false;
  pulses.visible = state.links;
  pulses.userData.list = list;
  system.add(pulses);
}
function updateLinks(dt) {
  if (!linkLines || !state.links) return;
  const L = data.links;
  if (linkVis.length) {
    const pa = linkLines.geometry.attributes.position, arr = pa.array;
    for (const i of linkVis) {
      const nA = notes[L[i][0]], nB = notes[L[i][1]], A = nA.pos, B = nB.pos, C = linkCtrl(A, B, nA, nB);
      linkC[i * 3] = C.x; linkC[i * 3 + 1] = C.y; linkC[i * 3 + 2] = C.z;
      for (let s = 0; s < LSEG; s++) for (let j = 0; j < 2; j++) {
        bez(A, C, B, (s + j) / LSEG, _bz);
        const o = ((i * LSEG + s) * 2 + j) * 3;
        arr[o] = _bz.x; arr[o + 1] = _bz.y; arr[o + 2] = _bz.z;
      }
    }
    pa.needsUpdate = true;
  }
  if (pulses) {
    const pp = pulses.geometry.attributes.position, list = pulses.userData.list;
    list.forEach((p, k) => {
      const A = notes[L[p.i][0]].pos, B = notes[L[p.i][1]].pos;
      _cc.set(linkC[p.i * 3], linkC[p.i * 3 + 1], linkC[p.i * 3 + 2]);
      bez(A, _cc, B, (uTime.value * 0.35 + p.ph) % 1, _bz);
      pp.setXYZ(k, _bz.x, _bz.y, _bz.z);
    });
    pp.needsUpdate = true;
  }
  for (const bm of beams) {
    const u = bm.mesh.material.uniforms;
    u.uA.value.copy(bm.P.pos); u.uB.value.copy(bm.Q.pos);
    u.uC.value.addVectors(bm.P.pos, bm.Q.pos).multiplyScalar(0.5);
    u.uC.value.y += bm.P.pos.distanceTo(bm.Q.pos) * 0.22 + 15;
    u.uK.value += (bm.target - u.uK.value) * Math.min(1, dt * 4);
  }
}

// ---------------------------------------------------------------- motion
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _s = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
const _p = new THREE.Vector3();
const launchEase = t => 1 - Math.pow(1 - t, 3);
// New notes fly out of the sun to their orbit, growing as they go.
function applyLaunch(n, dt) {
  if (n.launch === undefined) return 1;
  n.launch = Math.min(1, n.launch + dt / 2.6);
  const k = launchEase(n.launch);
  n.pos.multiplyScalar(k);
  if (n.launch >= 1) delete n.launch;
  return 0.2 + 0.8 * k;
}
let linkFrame = 0;
function update(dt, realDt = dt) {
  if (!worlds.length) return;
  for (const W of worlds) {
    W.theta += W.omega * dt;
    W.spin += dt * 0.15;
    W.pos.set(Math.cos(W.theta) * W.orbitR, 0, Math.sin(W.theta) * W.orbitR).applyQuaternion(W.plane);
    W.local.position.copy(W.pos);
    W.local.quaternion.copy(W.tilt);
    if (W.dustSpin) W.dustSpin.rotation.y -= dt * 0.03;
    _q.copy(W.tilt).multiply(_q2.setFromAxisAngle(UP, W.spin));
    const ws = W.tScale ?? 1;
    W.local.visible = ws > 0.02;
    mesh.planets.setMatrixAt(W.inst, _m.compose(W.pos, _q, _s.setScalar(W.radius * ws)));
    if (W.atmInst >= 0) mesh.atmos.setMatrixAt(W.atmInst, _m.compose(W.pos, _q, _s.setScalar(W.radius * ws * (1 + W.atmThick))));
    for (const n of W.moons) {
      n.theta += n.omega * dt;
      n.pos.set(Math.cos(n.theta) * n.orbitR, 0, Math.sin(n.theta) * n.orbitR).applyQuaternion(n.incl).applyQuaternion(W.tilt).add(W.pos);
      const g = applyLaunch(n, realDt) * (n.tScale ?? 1);
      _q.setFromAxisAngle(UP, -n.theta * 2 + n.seed * 9);
      mesh.moons.setMatrixAt(n.inst, _m.compose(n.pos, _q, _s.setScalar(n.radius * g)));
    }
    for (const n of W.rocks) {
      n.theta += n.omega * dt;
      n.pos.set(Math.cos(n.theta) * n.orbitR, n.yOff, Math.sin(n.theta) * n.orbitR).applyQuaternion(W.tilt).add(W.pos);
      const g = applyLaunch(n, realDt) * (n.tScale ?? 1);
      _q.setFromAxisAngle(n.spinAxis, uTime.value * n.spinRate + n.seed * 20);
      mesh.rocks.setMatrixAt(n.inst, _m.compose(n.pos, _q, _s.copy(n.shape).multiplyScalar(n.radius * g)));
    }
  }
  if (rogues.length) {
    const tp = rogueTrails.geometry.attributes.position, TL = rogueTrails.userData.TL;
    for (const n of rogues) {
      n.theta += n.omega * dt;
      rogueAt(n, n.theta, n.pos);
      const g = applyLaunch(n, realDt) * (n.tScale ?? 1);
      mesh.rogues.setMatrixAt(n.inst, _m.compose(n.pos, _q.identity(), _s.setScalar(n.radius * g)));
      rogueGlow?.geometry.attributes.position.setXYZ(n.inst, n.pos.x, n.pos.y, n.pos.z);
      // the tail points away from the sun, like a real comet
      _v.copy(n.pos).normalize();
      for (let k = 0; k < TL; k++) for (let j = 0; j < 2; j++) {
        const d = (k + j) * n.radius * 0.9;
        tp.setXYZ((n.inst * TL + k) * 2 + j, n.pos.x + _v.x * d, n.pos.y + _v.y * d, n.pos.z + _v.z * d);
      }
    }
    tp.needsUpdate = true;
    if (rogueGlow) rogueGlow.geometry.attributes.position.needsUpdate = true;
  }
  for (const k of ['planets', 'moons', 'rocks', 'rogues', 'atmos']) if (mesh[k]) mesh[k].instanceMatrix.needsUpdate = true;
  updateOccluders();
  updateLinks(realDt);
}
// The shadow casters handed to the body shader: planets first, then moons, then the biggest asteroids.
function updateOccluders() {
  let i = 0;
  const add = (p, r) => { if (i < MAX_OCC && r > 0.05) uOcc.value[i++].set(p.x, p.y, p.z, r); };
  for (const W of worlds) add(W.pos, W.radius * (W.tScale ?? 1));
  for (const W of worlds) for (const n of W.moons) add(n.pos, n.radius * (n.tScale ?? 1) * (n.launch !== undefined ? launchEase(n.launch) : 1));
  if (i < MAX_OCC) {
    const rocks = worlds.flatMap(W => W.rocks).sort((a, b) => b.radius - a.radius);
    for (const n of rocks) add(n.pos, n.radius * Math.max(n.shape.x, n.shape.y, n.shape.z) * 0.85 * (n.tScale ?? 1));
  }
  uOccN.value = i;
}
function rogueAt(n, th, out) {
  return out.set(Math.cos(th), 0, Math.sin(th)).multiplyScalar((n.a * (1 - n.e * n.e)) / (1 + n.e * Math.cos(th))).applyMatrix4(n.rot);
}

// ---------------------------------------------------------------- highlight state
let nbCache = null;
function neighbours(id) {
  if (!nbCache) {
    nbCache = new Map();
    for (const [a, b] of data.links) {
      if (!nbCache.has(a)) nbCache.set(a, new Set()); if (!nbCache.has(b)) nbCache.set(b, new Set());
      nbCache.get(a).add(b); nbCache.get(b).add(a);
    }
  }
  return nbCache.get(id) || new Set();
}
const tagOf = () => store.data.tag;
const hasTag = (n, t) => n.tags?.some(x => x.toLowerCase() === t.toLowerCase());
function paint() {
  if (!worlds.length) return;
  const nb = selected >= 0 ? neighbours(selected) : null;
  const tag = tagOf();
  const tmp = new THREE.Color(), white = new THREE.Color('#ffffff');
  const noteState = n => {
    if (n.id === selected || hovered === n) return 2;
    const o = api.noteOverride?.(n); if (o !== undefined) return o;
    if (tag && !hasTag(n, tag)) return 0;
    if (tag && !nb) return 1.6;
    return !nb || nb.has(n.id) ? 1 : 0;
  };
  for (const k of ['moons', 'rocks', 'rogues']) {
    if (!mesh[k]) continue;
    const st = mesh[k].geometry.attributes.aState;
    for (const n of mesh[k].userData.items) st.setX(n.inst, noteState(n));
    st.needsUpdate = true;
  }
  const ps = mesh.planets.geometry.attributes.aState;
  for (const W of worlds) {
    let s = W === hovered || W === focusWorld ? 2 : 1;
    const o = api.worldOverride?.(W); if (o !== undefined && s !== 2) { ps.setX(W.inst, o); continue; }
    if (s === 1 && nb && !W.notes.some(n => n.id === selected || nb.has(n.id))) s = 0;
    if (s === 1 && tag && !W.notes.some(n => hasTag(n, tag))) s = 0;
    ps.setX(W.inst, s);
  }
  ps.needsUpdate = true;

  const so = sunOrbits.geometry.attributes.color, SEG = sunOrbits.userData.SEG;
  worlds.forEach((W, i) => {
    tmp.set(W.color[0]).multiplyScalar(W === focusWorld || W === hovered ? 0.55 : 0.13);
    for (let s = 0; s < SEG * 2; s++) { const on = ((s >> 1) % 4) < 3; so.setXYZ(i * SEG * 2 + s, on ? tmp.r : 0, on ? tmp.g : 0, on ? tmp.b : 0); } // long dashes
  });
  so.needsUpdate = true;
  for (const W of worlds) {
    const oc = W.orbits.geometry.attributes.color, { rings, SEG: S } = W.orbits.userData;
    rings.forEach((rg, i) => {
      let k = rg.belt ? 0.12 : rg.n.id === selected ? 0.9 : hovered === rg.n ? 0.5 : nb ? (nb.has(rg.n.id) ? 0.2 : 0.03) : 0.09;
      if (tag && !rg.belt && !hasTag(rg.n, tag)) k *= 0.25;
      tmp.set(W.color[rg.belt ? 1 : 0]).lerp(white, 0.2).multiplyScalar(k);
      for (let s = 0; s < S * 2; s++) { const on = rg.belt || ((s >> 1) & 1) === 0; oc.setXYZ(i * S * 2 + s, on ? tmp.r : 0, on ? tmp.g : 0, on ? tmp.b : 0); } // dashed moon orbits
    });
    oc.needsUpdate = true;
  }
  paintLinks(tag);
}

// ---------------------------------------------------------------- tags
function buildTags() {
  nbCache = null;
  const counts = new Map();
  for (const n of notes) for (const t of n.tags || []) counts.set(t.toLowerCase(), (counts.get(t.toLowerCase()) || 0) + 1);
  const sel = $('#tag-filter'), cur = store.data.tag;
  sel.innerHTML = '<option value="">(all notes)</option>';
  for (const [t, c] of [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    const o = document.createElement('option'); o.value = t; o.textContent = `#${t} (${c})`; sel.append(o);
  }
  if (cur && !counts.has(cur.toLowerCase())) store.set('tag', '');
  sel.value = store.data.tag;
}
$('#tag-filter').addEventListener('change', e => {
  store.set('tag', e.target.value);
  paint();
  const t = e.target.value;
  $('#status-main').textContent = t ? `Showing notes tagged #${t}: ${notes.filter(n => hasTag(n, t)).length} found` : 'Ready';
});

// ---------------------------------------------------------------- sidebar tree + Go menu
function buildTree() {
  const tree = $('#tree'), go = $('#go-menu');
  const open = new Set([...tree.querySelectorAll('li[data-world]:not(.collapsed)')].map(li => li.dataset.world));
  tree.innerHTML = ''; go.innerHTML = '';
  const root = document.createElement('li');
  root.innerHTML = `<div class="row"><i class="ico ico-galaxy"></i><span></span></div><ul></ul>`;
  root.querySelector('span').textContent = data.vault;
  root.querySelector('.row').onclick = () => resetView();
  tree.append(root);
  const ul = root.querySelector('ul');
  if (data.home >= 0) ul.append(noteRow(notes[data.home], 'ico-sun'));
  for (const W of worlds) {
    const li = document.createElement('li');
    li.dataset.world = W.key;
    if (!open.has(W.key)) li.className = 'collapsed';
    li.innerHTML = `<div class="row"><span class="tog">${open.has(W.key) ? '−' : '+'}</span><i class="ico ico-world"></i><span class="nm"></span><span class="n">(${W.notes.length})</span></div><ul></ul>`;
    li.querySelector('.ico-world').style.setProperty('--pc', W.color[0]);
    li.querySelector('.ico-world').style.setProperty('--pc2', W.color[1]);
    li.querySelector('.nm').textContent = W.name;
    li.querySelector('.row').onclick = e => {
      const collapsed = li.classList.toggle('collapsed');
      li.querySelector('.tog').textContent = collapsed ? '+' : '−';
      if (!e.target.classList.contains('tog')) focusOn(W);
    };
    li.querySelector('.row').oncontextmenu = e => { e.preventDefault(); worldMenu(W, e.clientX, e.clientY); };
    const sub = li.querySelector('ul');
    for (const n of W.moons) sub.append(noteRow(n, 'ico-planet', W.color[0]));
    for (const n of [...W.rocks].sort((a, b) => a.title.localeCompare(b.title))) sub.append(noteRow(n, 'ico-rock'));
    for (const n of W.rogues) sub.append(noteRow(n, 'ico-comet', W.color[0]));
    ul.append(li);
    W.treeLi = li;

    const item = document.createElement('div');
    item.innerHTML = `<span><i class="sw"></i></span>`;
    item.querySelector('.sw').style.background = W.color[0];
    item.querySelector('span').append(W.name);
    item.onclick = () => focusOn(W);
    go.append(item);
  }
  markTree();
}
function noteRow(n, ico, color) {
  const li = document.createElement('li');
  li.innerHTML = `<div class="row" data-note="${n.id}"><i class="ico ${ico}"></i><span></span></div>`;
  li.querySelector('span:last-child').textContent = n.title;
  if (color) li.querySelector('.ico').style.setProperty('--pc', color);
  li.firstChild.onclick = () => select(n.id, true);
  li.firstChild.oncontextmenu = e => { e.preventDefault(); noteMenu(n, e.clientX, e.clientY); };
  return li;
}
function markTree() {
  document.querySelectorAll('.tree .row.sel').forEach(r => r.classList.remove('sel'));
  if (selected < 0) return;
  const row = document.querySelector(`.tree .row[data-note="${selected}"]`);
  if (!row) return;
  row.classList.add('sel');
  const li = notes[selected].world?.treeLi;
  if (li && li.classList.contains('collapsed')) { li.classList.remove('collapsed'); li.querySelector('.tog').textContent = '−'; }
  row.scrollIntoView({ block: 'nearest' });
}

// ---------------------------------------------------------------- camera: fly + follow a moving body
let tween = null, follow = null;
function flyTo(getTarget, dist) {
  const dir = camera.position.clone().sub(controls.target).normalize();
  if (dir.y < 0.3) { dir.y = 0.45; dir.normalize(); }
  tween = { t0: performance.now(), dur: 1400, fp: camera.position.clone(), ft: controls.target.clone(), get: getTarget, off: dir.multiplyScalar(dist) };
}
function focusOn(W) {
  selected = -1; focusWorld = W; follow = W;
  flyTo(() => W.pos, W.ext * 2.6 + 30);
  sfx.whoosh();
  paint(); markTree();
  if (W.treeLi?.classList.contains('collapsed')) { W.treeLi.classList.remove('collapsed'); W.treeLi.querySelector('.tog').textContent = '−'; }
}
function resetView() {
  follow = null; focusWorld = null;
  tween = { t0: performance.now(), dur: 1400, fp: camera.position.clone(), ft: controls.target.clone(), get: () => HOME_VIEW.target, off: HOME_VIEW.pos.clone().sub(HOME_VIEW.target) };
  deselect();
}

// ---------------------------------------------------------------- selection + notepad
const kindName = n => n.kind === 'sun' ? 'the Home sun' : n.kind === 'moon' ? `moon of ${n.world.name}` : n.kind === 'rogue' ? `rogue comet from ${n.world.name} (no links)` : `asteroid in the ${n.world.name} belt`;
const fmtDate = t => new Date(t).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const ago = t => { const d = (Date.now() - t) / DAY; return d < 1 / 24 ? 'just now' : d < 1 ? `${Math.round(d * 24)} h ago` : d < 60 ? `${Math.round(d)} day(s) ago` : `${Math.round(d / 30)} month(s) ago`; };
async function select(id, fly, { quiet = false, fromHost = false } = {}) {
  if (api.beforeSelect && !(await api.beforeSelect(id))) return;
  selected = id;
  const n = notes[id];
  follow = n; focusWorld = n.world;
  paint(); markTree();
  if (fly) flyTo(() => n.pos, n.kind === 'sun' ? 230 : Math.max(n.kind === 'asteroid' ? 34 : 24, n.radius * 10));
  if (!quiet) sfx.select();
  $('#note-title').textContent = `${n.base}.md - Notepad`;
  $('#note-path').textContent = n.rel;
  const nb = [...neighbours(id)].map(i => notes[i]).sort((a, b) => b.degree - a.degree);
  $('#note-meta').textContent = `${kindName(n)} · ${nb.length} link(s) · edited ${ago(n.mtime)}` + (n.tags?.length ? ' · ' + n.tags.map(t => '#' + t).join(' ') : '');
  $('#menu-obsidian').classList.toggle('disabled', n.hidden);
  $('#menu-obsidian').textContent = n.hidden ? 'Open in Obsidian (hidden folder)' : 'Open in Obsidian';
  const list = $('#note-links'); list.innerHTML = '';
  for (const m of nb) {
    const li = document.createElement('li');
    li.textContent = m.title;
    const s = document.createElement('small'); s.textContent = m.world ? m.world.name : 'Home';
    li.append(s);
    li.onclick = () => select(m.id, true);
    list.append(li);
  }
  // embedded: hand the note to Obsidian (it can't open notes inside the hidden .obsidian folder, so those stay in Notepad)
  if (EMBED && !n.hidden) {
    if (!fromHost) toHost({ type: 'open', path: n.rel });
    if ($('#win-note').classList.contains('hidden')) { $('#status-main').textContent = `${n.title}: ${kindName(n)} · opened in Obsidian`; return; }
  }
  if (!quiet || !$('#win-note').classList.contains('hidden')) window.WM.open('win-note');
  const text = await (await fetch('/api/note?id=' + (n.sid ?? id))).text();
  if (selected === id) { renderNote(n, text); api.onNote.forEach(f => f(n, text)); }
}
function deselect() { selected = -1; if (!follow?.isWorld) { follow = null; focusWorld = null; } paint(); markTree(); }
$('#win-note').addEventListener('wm:close', deselect);

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function resolveLink(from, target, md) {
  let t = target.replace(/\.md$/i, '').replace(/\\/g, '/');
  if (md) {
    const parts = (from.folder ? from.folder + '/' + t : t).split('/'), out = [];
    for (const p of parts) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
    t = out.join('/');
  }
  t = t.toLowerCase();
  let hit = notes.find(n => n.noExt.toLowerCase() === t || n.noExt.toLowerCase().endsWith('/' + t));
  if (!hit) { const b = t.split('/').pop(); hit = notes.find(n => n.base.toLowerCase() === b && n.folder === from.folder) || notes.find(n => n.base.toLowerCase() === b); }
  return hit;
}
function renderNote(n, text) {
  const box = $('#note-text');
  box.innerHTML = renderMarkdown(text, { link: t => resolveLink(n, t, false), mdLink: t => resolveLink(n, t, true), folder: n.folder });
  box.scrollTop = 0;
}
$('#note-text').addEventListener('click', e => {
  const wl = e.target.closest('.wl[data-id]');
  if (wl) return select(+wl.dataset.id, true);
  const dead = e.target.closest('.wl.dead');
  if (dead) window.WM.message(`Cannot find the note '${dead.dataset.target}'.\n\nThis link points to a note that doesn't exist yet. Make sure the name is spelled right, or create the note in Obsidian.`, { title: 'Broken link' });
});

// ---------------------------------------------------------------- open / reveal files
async function openFile(n, mode) {
  try {
    const r = await fetch('/api/open', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: n.sid ?? n.id, mode }) });
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    $('#status-main').textContent = mode === 'reveal' ? `Showing ${n.rel} in Explorer` : `Opening ${n.rel} in your default editor`;
  } catch (err) { window.WM.message(`Could not open ${n.rel}.\n\n${err.message}`); }
}
function openObsidian(n) {
  if (n.hidden) return window.WM.message(`'${n.title}' lives in the hidden .obsidian folder, which Obsidian itself can't open.\n\nUse "Open in default editor" instead.`, { title: 'Open in Obsidian', icon: 'info' });
  if (EMBED) return toHost({ type: 'open', path: n.rel, newTab: true });
  location.href = `obsidian://open?vault=${encodeURIComponent(data.vault)}&file=${encodeURIComponent(n.noExt)}`;
}

// ---------------------------------------------------------------- properties dialog
function properties(target) {
  const body = $('#props-body');
  const row = (k, v, cls = '') => `<tr class="${cls}"><td>${esc(k)}</td><td>${v}</td></tr>`;
  let head = '', rows = '';
  if (target?.isWorld) {
    const W = target, links = data.links.filter(([a, b]) => W.notes.includes(notes[a]) || W.notes.includes(notes[b])).length;
    const broken = W.notes.reduce((s, n) => s + (n.broken?.length || 0), 0);
    const tags = [...new Set(W.notes.flatMap(n => n.tags || []))].slice(0, 20);
    head = `<i class="big-ico ico-world" style="--pc:${W.color[0]};--pc2:${W.color[1]}"></i><input class="field wide" readonly value="${esc(W.name)}">`;
    rows = row('Type:', `${W.typeName}-type planet (folder)`) + row('Location:', esc(W.notes[0]?.folder || '')) +
      row('Contains:', `${W.notes.length} note(s): ${W.moons.length} moon(s), ${W.rocks.length} asteroid(s), ${W.rogues.length} rogue comet(s)`) +
      row('Size:', `${(W.notes.reduce((s, n) => s + n.size, 0) / 1024).toFixed(1)} KB`, 'sep') + row('Links:', `${links}` + (broken ? ` · <span class="broken">${broken} broken</span>` : '')) +
      row('Last edited:', `${fmtDate(W.lastEdit)} (${ago(W.lastEdit)})`, 'sep') +
      (tags.length ? row('Tags:', tags.map(t => `<span class="tagchip">#${esc(t)}</span>`).join('')) : '');
    $('#props-title').textContent = `${W.name} Properties`;
  } else if (target) {
    const n = target, nb = neighbours(n.id);
    head = `<i class="big-ico ${n.kind === 'sun' ? 'ico-sun' : 'ico-doc'}"></i><input class="field wide" readonly value="${esc(n.base)}.md">`;
    rows = row('Type:', esc(kindName(n))) + row('Location:', esc(n.rel)) + row('Size:', `${(n.size / 1024).toFixed(1)} KB (${n.size.toLocaleString()} characters)`) +
      row('Created:', fmtDate(n.ctime), 'sep') + row('Modified:', `${fmtDate(n.mtime)} (${ago(n.mtime)})`) +
      row('Activity:', n.heat > 0.05 ? 'Hot: edited recently' : n.age > 0.5 ? 'Dormant: fading to grey' : 'Steady') +
      row('Links:', `${nb.size} connected note(s)`, 'sep') +
      (n.broken?.length ? row('Broken links:', `<span class="broken">${n.broken.map(b => esc('[[' + b + ']]')).join('<br>')}</span>`) : '') +
      row('Tags:', n.tags?.length ? n.tags.map(t => `<span class="tagchip">#${esc(t)}</span>`).join('') : '(none)') +
      row('Attributes:', n.hidden ? 'Hidden folder (.obsidian) · Editable in Notepad (F2)' : 'Editable in Notepad (F2)', 'sep');
    $('#props-title').textContent = `${n.base}.md Properties`;
  } else {
    const total = notes.reduce((s, n) => s + n.size, 0), broken = notes.reduce((s, n) => s + (n.broken?.length || 0), 0);
    head = `<i class="big-ico ico-galaxy"></i><input class="field wide" readonly value="${esc(data.vault)}">`;
    rows = row('Type:', 'Obsidian vault (solar system)') + row('Location:', esc(data.vaultPath || '')) +
      row('Contains:', `${notes.length} note(s) in ${worlds.length} folder(s)`) + row('Size:', `${(total / 1024).toFixed(1)} KB`) +
      row('Links:', `${data.links.length}` + (broken ? ` · <span class="broken">${broken} broken</span>` : ''), 'sep') +
      row('Rogue comets:', `${notes.filter(n => n.degree === 0 && n.kind !== 'sun').length} note(s) with no links`) +
      row('Scanned:', fmtDate(data.scannedAt || Date.now()), 'sep');
    $('#props-title').textContent = `${data.vault} Properties`;
  }
  body.innerHTML = `<div class="props-head">${head}</div><table class="props-table">${rows}</table>`;
  window.WM.open('win-props');
}

// ---------------------------------------------------------------- find dialog (searches inside notes too)
const findQ = $('#find-q'), findRes = $('#find-results');
let findHits = [], findIdx = -1, findTimer = null;
async function runFind() {
  const q = findQ.value.trim();
  if (!q) { findRes.innerHTML = ''; findHits = []; $('#find-status').textContent = 'Type something and press Find Next.'; return; }
  const url = `/api/search?q=${encodeURIComponent(q)}&case=${$('#find-case').checked ? 1 : 0}&content=${$('#find-content').checked ? 1 : 0}`;
  try { findHits = (await (await fetch(url)).json()).map(h => ({ ...h, id: localId(h.id) })).filter(h => h.id !== undefined); } catch { findHits = notes.filter(n => n.title.toLowerCase().includes(q.toLowerCase())).map(n => ({ id: n.id, snippet: n.rel })); }
  findIdx = -1;
  findRes.innerHTML = '';
  for (const h of findHits) {
    const n = notes[h.id]; if (!n) continue;
    const li = document.createElement('li');
    li.textContent = n.title;
    const s = document.createElement('small'); s.textContent = h.snippet; li.append(s);
    li.onclick = () => { findIdx = findHits.indexOf(h); markFind(); select(n.id, true); };
    li.ondblclick = () => window.WM.close('win-find');
    findRes.append(li);
  }
  $('#find-status').textContent = findHits.length ? `${findHits.length} note(s) found. Press Find Next to visit each.` : `Cannot find "${q}".`;
  if (!findHits.length) sfx.error();
}
function markFind() { [...findRes.children].forEach((li, i) => li.classList.toggle('active', i === findIdx)); findRes.children[findIdx]?.scrollIntoView({ block: 'nearest' }); }
async function findNext() {
  if (!findHits.length) await runFind();
  if (!findHits.length) return;
  findIdx = (findIdx + 1) % findHits.length;
  markFind();
  select(findHits[findIdx].id, true);
}
findQ.addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(runFind, 250); });
findQ.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); findNext(); } });
$('#find-next').onclick = findNext;
$('#find-case').onchange = runFind; $('#find-content').onchange = runFind;
function openFind() { window.WM.open('win-find'); findQ.focus(); findQ.select(); }

// ---------------------------------------------------------------- right-click menus
function noteMenu(n, x, y) {
  window.WM.contextMenu(x, y, [
    { label: 'Open', bold: true, run: () => select(n.id, true) },
    { label: 'Open in default editor', run: () => openFile(n, 'edit') },
    { label: 'Open in Obsidian', disabled: n.hidden, run: () => openObsidian(n) },
    { label: 'Show in Explorer', run: () => openFile(n, 'reveal') },
    '-',
    ...(n.world ? [{ label: `Visit ${n.world.name}`, run: () => focusOn(n.world) }] : []),
    { label: 'Copy path', run: () => navigator.clipboard?.writeText(n.rel) },
    ...api.noteMenu.flatMap(f => f(n)),
    '-',
    { label: 'Properties', run: () => properties(n) },
  ]);
}
function worldMenu(W, x, y) {
  window.WM.contextMenu(x, y, [
    { label: `Visit ${W.name}`, bold: true, run: () => focusOn(W) },
    { label: 'Show in Explorer', disabled: !W.notes.length, run: () => openFile(W.notes[0], 'reveal') },
    { label: 'Open biggest moon', disabled: !W.notes.length, run: () => select(W.notes[0].id, true) },
    { label: 'Hide planet…', run: () => hideWorld(W) },
    ...api.worldMenu.flatMap(f => f(W)),
    '-',
    { label: 'Properties', run: () => properties(W) },
  ]);
}
function spaceMenu(x, y) {
  window.WM.contextMenu(x, y, [
    { label: 'Reset view', run: resetView },
    { label: state.spin ? 'Pause orbits' : 'Resume orbits', run: () => setToggle('spin') },
    { label: 'Rescan vault', run: () => load() },
    '-',
    { label: 'Find…', run: openFind },
    { label: 'Start screen saver', run: startSaver },
    { label: 'Settings…', run: openSettings },
    ...api.spaceMenu.flatMap(f => f()),
    '-',
    { label: 'Vault properties', run: () => properties(null) },
  ]);
}
canvas.addEventListener('contextmenu', e => {
  e.preventDefault();
  const hit = pick();
  if (hit?.isWorld) worldMenu(hit, e.clientX, e.clientY);
  else if (hit) noteMenu(hit, e.clientX, e.clientY);
  else spaceMenu(e.clientX, e.clientY);
});

// ---------------------------------------------------------------- picking + hover
const hoverLabel = $('#hover-label');
const mouse = { x: -1e4, y: -1e4, inside: false };
canvas.addEventListener('pointermove', e => { const r = canvas.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; mouse.inside = true; });
canvas.addEventListener('pointerleave', () => { mouse.inside = false; setHover(null); });
let downAt = null;
canvas.addEventListener('pointerdown', e => { downAt = [e.clientX, e.clientY, e.button]; });
canvas.addEventListener('pointerup', e => {
  if (wokeByClick) { wokeByClick = false; return; }
  if (!downAt || downAt[2] !== 0 || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 5) return;
  const hit = pick();
  if (hit?.isWorld) focusOn(hit); else if (hit) select(hit.id, true);
});
controls.addEventListener('start', () => { tween = null; });
// allocation-free projection (runs for every body, every pick)
const _proj = { x: 0, y: 0, front: false }, _pv = new THREE.Vector3();
function project(world, out = _proj) {
  _pv.copy(world).project(camera);
  out.x = (_pv.x * 0.5 + 0.5) * canvas.clientWidth; out.y = (-_pv.y * 0.5 + 0.5) * canvas.clientHeight; out.front = _pv.z < 1;
  return out;
}
function pxRadius(world, r) {
  return (r / camera.position.distanceTo(world)) * (canvas.clientHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))));
}
function pick() {
  if (!worlds.length || !mouse.inside) return null;
  let best = null, bestD = Infinity;
  for (const o of pickables) {
    if (api.pickFilter && !api.pickFilter(o)) continue;
    const p = project(o.pos);
    if (!p.front) continue;
    const dx = p.x - mouse.x, dy = p.y - mouse.y;
    if (Math.abs(dx) > 200 || Math.abs(dy) > 200) continue;
    const lim = Math.max(o.isWorld ? 12 : 9, pxRadius(o.pos, o.radius) + 3);
    if (dx * dx + dy * dy > lim * lim) continue;
    const depth = camera.position.distanceTo(o.pos) - (o.isWorld ? 0 : 1e-3); // small bodies win ties
    if (depth < bestD) { bestD = depth; best = o; }
  }
  return best;
}
function setHover(o) {
  if (o === hovered) return;
  hovered = o;
  paint();
  canvas.style.cursor = o ? 'pointer' : '';
  if (!o) { hoverLabel.style.display = 'none'; $('#status-main').textContent = 'Ready'; return; }
  if (o.isWorld) {
    hoverLabel.textContent = `${o.name} · ${o.typeName}-type · ${o.notes.length} notes`;
    $('#status-main').textContent = `Planet ${o.name} (${o.typeName}-type): ${o.moons.length} moon(s), ${o.rocks.length} asteroid(s). Last edit ${ago(o.lastEdit)}. Click to visit.`;
  } else {
    hoverLabel.textContent = o.title;
    $('#status-main').textContent = `${o.rel}  —  ${kindName(o)}, ${o.degree} link(s), edited ${ago(o.mtime)}`;
  }
  hoverLabel.style.display = 'block';
}

// ---------------------------------------------------------------- toggles + settings
function setToggle(k, v = !state[k]) {
  store.set(`toggles.${k}`, v);
  state[k] = v;
  document.querySelectorAll(`[data-toggle="${k}"]`).forEach(el => el.classList.toggle('on', v));
  if (k === 'links') { if (linkLines) linkLines.visible = v; if (beamGroup) beamGroup.visible = v; if (pulses) pulses.visible = v; if (v && data) paint(); }
  if (k === 'comets') comets.visible = v;
  if (k === 'grid') terrain.visible = v;
  if (k === 'labels') labelsEl.style.display = v ? '' : 'none';
  if (k === 'activity') uActivity.value = v ? 1 : 0;
  if (k === 'landmarks') scenery.setVisible(v);
  if (k === 'scanlines') document.body.classList.toggle('no-scanlines', !v);
  if (k === 'rogues' && data) build(snapshot());
}
state.rogues ??= true;
Object.keys(state).forEach(k => setToggle(k, state[k]));
function applySettings() {
  bloom.strength = store.data.bloom;
  scenery.setFloor(api.perfActive ? 'grid' : store.data.floor);   // performance mode skips the mirror ocean
  document.querySelectorAll('[data-floor]').forEach(el => el.classList.toggle('on', el.dataset.floor === store.data.floor));
}
applySettings();
store.on(path => {
  if (path === 'bloom' || path === 'floor') applySettings();
  if ((path === 'moonMax' || path === 'beltMin') && data) build(snapshot());
});

const S = id => document.getElementById(id);
function fillSettings() {
  const d = store.data;
  S('set-vault').value = data?.vaultPath || '';
  S('set-vault').readOnly = !!window.VSS_HOST;   // inside Obsidian it always shows the vault you have open
  S('set-moonmax').value = d.moonMax; S('set-beltmin').value = d.beltMin;
  S('set-speed').value = d.orbitSpeed; S('set-speed-v').textContent = d.orbitSpeed.toFixed(1) + '×';
  S('set-activity').checked = state.activity;
  S('set-bloom').value = d.bloom; S('set-bloom-v').textContent = d.bloom.toFixed(2);
  S('set-scanlines').checked = state.scanlines;
  S('set-floor-grid').checked = d.floor === 'grid'; S('set-floor-ocean').checked = d.floor === 'ocean';
  S('set-grid').checked = state.grid; S('set-landmarks').checked = state.landmarks; S('set-comets').checked = state.comets;
  S('set-saver').checked = d.screensaver.enabled; S('set-saver-min').value = d.screensaver.minutes;
  S('set-sound').checked = d.sound.enabled; S('set-ambient').checked = d.sound.ambient; S('set-volume').value = d.sound.volume; S('set-pitch').checked = d.sound.pitchFollow !== false;
}
S('set-speed').oninput = e => (S('set-speed-v').textContent = (+e.target.value).toFixed(1) + '×');
S('set-bloom').oninput = e => (S('set-bloom-v').textContent = (+e.target.value).toFixed(2));
S('set-sound-test').onclick = () => { sfx.unlock(); sfx.startup(); };
async function applySettingsDialog() {
  const num = (id, lo, hi, def) => { const v = Math.round(+S(id).value); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def; };
  store.set('moonMax', num('set-moonmax', 1, 30, 6));
  store.set('beltMin', num('set-beltmin', 2, 500, 13));
  store.set('orbitSpeed', +S('set-speed').value);
  store.set('bloom', +S('set-bloom').value);
  store.set('floor', S('set-floor-ocean').checked ? 'ocean' : 'grid');
  for (const [id, k] of [['set-activity', 'activity'], ['set-scanlines', 'scanlines'], ['set-grid', 'grid'], ['set-landmarks', 'landmarks'], ['set-comets', 'comets']])
    if (S(id).checked !== state[k]) setToggle(k, S(id).checked);
  store.set('screensaver', { enabled: S('set-saver').checked, minutes: num('set-saver-min', 1, 120, 3) });
  store.set('sound', { enabled: S('set-sound').checked, ambient: S('set-ambient').checked, volume: +S('set-volume').value, pitchFollow: S('set-pitch').checked });
  const vault = S('set-vault').value.trim();
  if (vault && data && vault !== data.vaultPath && !window.VSS_HOST) {
    const r = await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vault }) });
    if (!r.ok) { window.WM.message(`Cannot use that vault folder.\n\n${(await r.text()) || 'The folder does not exist.'}`); return false; }
    selected = -1; follow = null; focusWorld = null;
    await load();
    resetView();
  }
  return true;
}
S('set-apply').onclick = () => applySettingsDialog();
S('set-ok').onclick = async () => { if (await applySettingsDialog()) window.WM.close('win-settings'); };
function openSettings() { fillSettings(); window.WM.open('win-settings'); }

// ---------------------------------------------------------------- regenerate: new planet looks from a seed
async function regenerate(seed) {
  store.set('worldSeed', seed >>> 0);
  sfx.launch?.();
  await load({ quiet: true });
  $('#status-main').textContent = seed ? `Regenerated the solar system · seed ${seed}  (File → Regenerate with seed… to get it back)` : 'Back to the classic solar system (seed 0)';
}
document.querySelector('.tb[data-action=regen]')?.addEventListener('contextmenu', e => { e.preventDefault(); dispatchEvent(new CustomEvent('app:action', { detail: 'regenseed' })); });
// ---------------------------------------------------------------- screen saver: cinematic fly-through when idle
let lastInput = performance.now(), saver = null;
// Wallpaper mode (the Wallpaper Engine build sets window.VSS_WALLPAPER): the screen saver's fly-by runs forever, nothing
// on screen but the system and the planet names, and input never stops it. Wallpaper Engine's settings call window.vssWallpaper.
const WALLPAPER = !!window.VSS_WALLPAPER;
if (WALLPAPER) document.documentElement.classList.add('vss-wallpaper');
function startWallpaper() {
  window.WM.open('win-galaxy');
  startSaver();
  if (saver) { saver.forever = true; saver.armed = Infinity; }
  else setTimeout(startWallpaper, 500);   // no planets yet
}
window.vssWallpaper = {
  labels(on) { document.documentElement.classList.toggle('wp-nolabels', !on); },
  speed(x) { store.data.orbitSpeed = Math.max(0.05, +x || 1); },
  fps(n) { n = +n || 0; api.frameCap = n > 0 ? 1000 / n : 0; },
  pulse(x) { api.sunPulse = Math.max(0, Math.min(1, x)); },
  bands(a) { for (let i = 0; i < 16; i++) bandTarget[i] = Math.max(0, Math.min(1, +a[i] || 0)); },
  shot(sec) { shotLen = Math.max(5, +sec || 11); },
  regen(seed) { if ((store.data.worldSeed >>> 0) !== (seed >>> 0)) { store.data.worldSeed = seed >>> 0; load({ quiet: true }); } },
};
function startSaver() {
  if (saver || !worlds.length) return;
  window.WM.hideContext?.();
  saver = { t: 0, from: { pos: camera.position.clone(), target: controls.target.clone() }, order: worlds.map(W => W.key).sort(() => Math.random() - 0.5), i: -1, shotT: 0, armed: performance.now() + 800 };
  tween = null; follow = null;
  document.body.classList.add('saver');
  controls.enabled = false;
  setHover(null);
  resize();
}
function stopSaver() {
  if (!saver || saver.forever) return;
  camera.position.copy(saver.from.pos); controls.target.copy(saver.from.target);
  saver = null;
  document.body.classList.remove('saver');
  controls.enabled = true;
  resize();
  lastInput = performance.now();
}
// Push a camera position out of every body's keep-out sphere.
function keepClear(p) {
  const push = (c, r) => { const d = p.distanceTo(c); if (d < r) { if (d < 1e-3) p.y += r; else p.sub(c).multiplyScalar(r / d).add(c); } };
  push(_zero, SUN_R * 2.2);
  for (const W of worlds) {
    push(W.pos, W.radius * 2.2);
    for (const n of W.moons) if (n !== follow) push(n.pos, n.radius * 4 + 2);
  }
  for (const n of rogues) push(n.pos, n.radius * 4 + 2);
}
const _zero = new THREE.Vector3();
let shotLen = 11;      // seconds per shot
const _ct = new THREE.Vector3(), _cp = new THREE.Vector3();
function saverCamera(dt) {
  saver.t += dt; saver.shotT += dt;
  if (saver.i < 0 || saver.shotT > shotLen) { saver.i++; saver.shotT = 0; }
  // The vault can change mid-show (live updates rebuild every planet), so the playlist holds planet keys and each
  // shot looks up the planet as it is now. New planets join the playlist; removed ones are skipped.
  for (const W of worlds) if (!saver.order.includes(W.key)) saver.order.push(W.key);
  const k = saver.shotT / shotLen, idx = saver.i % (saver.order.length + 1);
  const W = idx < saver.order.length ? worlds.find(x => x.key === saver.order[idx]) : null;
  if (idx < saver.order.length && !W) { saver.shotT = shotLen + 1; return; }   // that planet is gone: next shot
  if (!W) {
    // wide sweeping shot of the whole system
    const R = HOME_VIEW.pos.length() * 0.8, a = saver.t * 0.05;
    _cp.set(Math.cos(a) * R, HOME_VIEW.pos.y * (0.4 + 0.3 * Math.sin(k * Math.PI)), Math.sin(a) * R);
    _ct.set(0, 0, 0);
  } else {
    // drift past one planet, circling it while it orbits
    const d = W.ext * (2.8 - 1.2 * Math.sin(k * Math.PI)) + 30, a = W.theta + 1.2 + k * 1.6;
    _ct.copy(W.pos);
    _cp.set(Math.cos(a) * d, d * (0.25 + 0.2 * Math.cos(k * 3)), Math.sin(a) * d).add(W.pos);
  }
  // The wallpaper flies lower, so the mountains on the horizon (which move to the music) stay in view behind the planets.
  if (saver.forever) _cp.y = _ct.y + (_cp.y - _ct.y) * (W ? 0.4 : 0.3);
  const blend = 1 - Math.exp(-dt * (saver.shotT < 2.5 ? 1.4 : 3));
  camera.position.lerp(_cp, blend); controls.target.lerp(_ct, blend);
  keepClear(camera.position);
  camera.lookAt(controls.target);
}
// Moving the mouse only counts as activity (it delays the screen saver); a click, key, scroll or touch ends it.
let wokeByClick = false;   // the click that ends the screen saver shouldn't also open whatever is under the mouse
const poke = e => {
  lastInput = performance.now();
  if (e.type === 'pointermove' || saver?.forever) return;
  if (saver && performance.now() > saver.armed) { stopSaver(); if (e.type === 'pointerdown') wokeByClick = true; }
};
['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => addEventListener(ev, poke, { capture: true, passive: true }));

// ---------------------------------------------------------------- actions, quick search, keys
addEventListener('app:toggle', e => setToggle(e.detail));
addEventListener('app:action', e => {
  const a = e.detail, n = selected >= 0 ? notes[selected] : null;
  if (a === 'reset') resetView();
  if (a === 'rescan') load();
  if (a === 'regen') regenerate(1 + Math.floor(Math.random() * 999999));
  if (a === 'regenseed') {
    window.WM.ask('Every seed gives the planets new surfaces, colours and orbits, still based on our own solar system.\nType a seed (any number) to get the same system again, or 0 for the classic look.',
      { title: 'Regenerate solar system', input: String(store.data.worldSeed || ''), buttons: ['Generate', 'Random', 'Classic', 'Cancel'], icon: 'question' })
      .then(r => {
        if (r.button === 'Generate') { const n = parseInt(String(r.value).replace(/\D/g, ''), 10); regenerate(Number.isFinite(n) ? n % 1e9 : 0); }
        else if (r.button === 'Random') regenerate(1 + Math.floor(Math.random() * 999999));
        else if (r.button === 'Classic') regenerate(0);
      });
  }
  if (a === 'hidden') { const m = document.querySelector('[data-action=hidden]')?.getBoundingClientRect(); hiddenMenu(m ? m.right : 200, m ? m.top : 100); return; }
  if (a === 'home' && data && data.home >= 0) { window.WM.open('win-galaxy'); select(data.home, true); }
  if (a === 'obsidian' && n) openObsidian(n);
  if (a === 'copypath' && n) navigator.clipboard?.writeText(n.rel);
  if (a === 'edit' && n) openFile(n, 'edit');
  if (a === 'reveal' && n) openFile(n, 'reveal');
  if (a === 'noteprops' && n) properties(n);
  if (a === 'properties') properties(n || focusWorld || null);
  if (a === 'settings') openSettings();
  if (a === 'find') openFind();
  if (a === 'findnext') findNext();
  if (a === 'screensaver') { window.WM.close('win-settings'); setTimeout(startSaver, 50); }
});

const search = $('#search'), results = $('#results');
let resIdx = 0, resList = [];
function showResults() {
  const q = search.value.trim().toLowerCase();
  if (!q) { results.style.display = 'none'; return; }
  resList = notes.filter(n => n.title.toLowerCase().includes(q) || n.rel.toLowerCase().includes(q) || n.tags?.some(t => ('#' + t.toLowerCase()).includes(q)))
    .sort((a, b) => (b.title.toLowerCase().startsWith(q) - a.title.toLowerCase().startsWith(q)) || b.degree - a.degree).slice(0, 12);
  resIdx = 0;
  results.innerHTML = '';
  resList.forEach((n, i) => {
    const d = document.createElement('div');
    d.textContent = n.title;
    const s = document.createElement('small'); s.textContent = n.world ? n.world.name : 'Home'; d.append(s);
    if (i === 0) d.classList.add('active');
    d.onmousedown = ev => { ev.preventDefault(); choose(n); };
    results.append(d);
  });
  results.style.display = resList.length ? 'block' : 'none';
}
function choose(n) { select(n.id, true); search.value = ''; results.style.display = 'none'; search.blur(); }
search.addEventListener('input', showResults);
search.addEventListener('blur', () => setTimeout(() => (results.style.display = 'none'), 100));
search.addEventListener('keydown', e => {
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && resList.length) {
    e.preventDefault();
    resIdx = (resIdx + (e.key === 'ArrowDown' ? 1 : -1) + resList.length) % resList.length;
    [...results.children].forEach((c, i) => c.classList.toggle('active', i === resIdx));
  }
  if (e.key === 'Enter' && resList[resIdx]) choose(resList[resIdx]);
  if (e.key === 'Escape') { search.value = ''; results.style.display = 'none'; search.blur(); }
});
addEventListener('keydown', e => {
  if (saver) return;
  if (api.keyHooks.some(f => f(e))) return;
  if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); openFind(); return; }
  if (e.key === 'F3') { e.preventDefault(); findNext(); return; }
  if (e.key === 'F5') { e.preventDefault(); load(); return; }
  if (e.altKey && e.key === 'Enter') { e.preventDefault(); properties(selected >= 0 ? notes[selected] : focusWorld); return; }
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;
  if (e.key === '/') { e.preventDefault(); search.focus(); }
  else if (e.key === ' ') { e.preventDefault(); setToggle('spin'); }
  else if (e.key === 'r' || e.key === 'R') resetView();
  else if (e.key === 'Escape' && selected >= 0 && !document.querySelector('.window.dialog.active:not(.hidden)')) window.WM.close('win-note');
});

// ---------------------------------------------------------------- labels: keep them from piling on top of each other
const _lp = { x: 0, y: 0, front: false };
function layoutLabels() {
  const placed = [];
  const items = worlds.map(W => {
    _v.copy(W.pos); _v.y += W.radius * 1.3 + 3;
    const p = project(_v, _lp);
    const dc = camera.position.distanceTo(W.pos);
    return { W, x: p.x, y: p.y, front: p.front, dc, pri: (W === focusWorld || W === hovered ? 1e6 : 0) - dc };
  }).sort((a, b) => b.pri - a.pri);
  for (const it of items) {
    const el = it.W.label;
    const shown = it.front && (it.W.tScale ?? 1) > 0.3;
    el.style.display = shown ? '' : 'none';
    if (!shown) continue;
    el.style.left = it.x + 'px'; el.style.top = it.y + 'px';
    el.style.opacity = Math.max(0.3, Math.min(1, 1.6 - it.dc / (1900 * Math.max(1, HOME_VIEW.pos.z / 900))));
    if (!el._w) { el._w = el.offsetWidth; el._h = el.offsetHeight; }
    const w = el._w || 120, h = el._h || 34;
    // labels are centred horizontally and sit above their anchor
    const box = { l: it.x - w / 2, r: it.x + w / 2, t: it.y - h, b: it.y };
    const hit = placed.some(o => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t);
    el.classList.toggle('hidden-overlap', hit);
    if (!hit) placed.push(box);
  }
}

// ---------------------------------------------------------------- remember the camera
let camSaveT = 0;
const lastCam = new THREE.Vector3(Infinity, 0, 0);
function rememberCamera(now) {
  if (saver || now - camSaveT < 3000) return;
  camSaveT = now;
  if (camera.position.distanceToSquared(lastCam) < 1) return;
  lastCam.copy(camera.position);
  store.set('camera', { pos: camera.position.toArray().map(v => +v.toFixed(1)), target: controls.target.toArray().map(v => +v.toFixed(1)) });
}

// ---------------------------------------------------------------- sound pitch follows distance from the sun
// At the normal overview distance the pitch is unchanged; it drops up to an octave as you dive toward the sun
// and rises up to a fifth as you pull far out.
let pitchT = 0, lastCents = 0;
function updatePitch(now) {
  if (now - pitchT < 80) return;
  pitchT = now;
  let cents = 0;
  if (store.data.sound.pitchFollow !== false) {
    const ref = HOME_VIEW.pos.distanceTo(HOME_VIEW.target);
    const d = Math.max(SUN_R * 1.2, camera.position.length());
    cents = THREE.MathUtils.clamp(Math.log2(d / ref) * 720, -1200, 700);
  }
  if (Math.abs(cents - lastCents) < 3) return;
  lastCents = cents;
  sfx.setPitch(cents);
}

// ---------------------------------------------------------------- loop
const clock = new THREE.Clock();
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
let lastPick = 0;
const prevFollow = new THREE.Vector3(), _d = new THREE.Vector3(), _tt = new THREE.Vector3();
let lastRender = 0;
function frame() {
  requestAnimationFrame(frame);
  // Frame cap on a steady beat, so 60 fps stays 60 on a 120/144 Hz monitor (no drift, no skipped frames).
  const tNow = performance.now();
  if (api.frameCap) {
    if (tNow - lastRender < api.frameCap - 1) return;
    lastRender = Math.min(lastRender + api.frameCap, tNow);
    if (tNow - lastRender > api.frameCap) lastRender = tNow;   // after a pause, start a new beat
  } else lastRender = tNow;
  const dt = Math.min(clock.getDelta(), api.frameCap ? 0.1 : 0.05);
  uTime.value += dt;
  const now = performance.now();

  if (follow) prevFollow.copy(follow.pos);
  update(saver ? dt * (saver.forever ? store.data.orbitSpeed : Math.max(1, store.data.orbitSpeed)) : state.spin ? dt * store.data.orbitSpeed : 0, dt);
  if (saver) saverCamera(dt);
  else if (api.camHook) api.camHook(dt);
  else if (tween) {
    const k = ease(Math.min((now - tween.t0) / tween.dur, 1));
    _tt.copy(tween.get());
    controls.target.lerpVectors(tween.ft, _tt, k);
    camera.position.lerpVectors(tween.fp, _tt.add(tween.off), k);
    if (k < 0.97) keepClear(camera.position);
    if (k >= 1) tween = null;
  } else if (follow) {
    _d.copy(follow.pos).sub(prevFollow);
    camera.position.add(_d); controls.target.add(_d);
  }
  if (!saver && !api.camHook) controls.update();
  corona.quaternion.copy(camera.quaternion);
  sunGroup.scale.setScalar(1 + api.sunPulse * 0.07);
  for (let i = 0; i < 16; i++) { const b = uBands.value, t = bandTarget[i]; b[i] += (t - b[i]) * (t > b[i] ? Math.min(1, dt * 18) : Math.min(1, dt * 4)); }
  for (const f of api.onFrame) f(dt, now);
  uFocus.value = camera.position.distanceTo(controls.target) + 1;
  sunMesh.rotation.y += dt * 0.05;
  if (comets.visible) updateComets(dt);
  updatePitch(now);
  if (saver && worlds.length) layoutLabels();   // planet names ride along during the screen saver

  if (worlds.length && !saver) {
    if (mouse.inside && !api.camHook && !api.kbCursor && now - lastPick > 40) { lastPick = now; setHover(pick()); }
    if (hovered) {
      const p = project(hovered.pos);
      hoverLabel.style.left = p.x + 'px'; hoverLabel.style.top = p.y + 'px';
    }
    if (state.labels) {
      layoutLabels();
      _v.set(0, -SUN_R * 1.25, 0);
      const hp = project(_v);
      labelsEl.homePill.style.display = hp.front ? '' : 'none';
      labelsEl.homePill.style.left = hp.x + 'px'; labelsEl.homePill.style.top = hp.y + 'px';
    }
    rememberCamera(now);
    const ss = store.data.screensaver;
    if (ss.enabled && !document.hidden && now - lastInput > ss.minutes * 60000) startSaver();
  }
  composer.render();
}
// ---------------------------------------------------------------- feature modules
// defineProperties (not Object.assign) so the getters stay live
Object.defineProperties(api, Object.getOwnPropertyDescriptors({
  THREE, ShaderPass, scene, camera, controls, renderer, composer, bloom, system, canvas, view, store, sfx, state, PR, uTime, ROUND, additive, HOME_VIEW, SUN_R, sunGroup,
  get data() { return data; }, get notes() { return notes; }, get worlds() { return worlds; }, get rogues() { return rogues; },
  get selected() { return selected; }, get focusWorld() { return focusWorld; }, get hovered() { return hovered; },
  get follow() { return follow; }, set follow(v) { follow = v; }, set focusWorld(v) { focusWorld = v; }, set tween(v) { tween = v; },
  get saver() { return saver; }, get mouse() { return mouse; },
  select, deselect, focusOn, flyTo, resetView, paint, load, neighbours, project, pxRadius, setHover, setToggle, keepClear, linkCtrl, bez,
  beamGeo, beamVert, beamFrag, uFocus, glowPoints, resize, renderNote, resolveLink, rebuildLinks, isHub, esc, ago, fmtDate, kindName,
  openFile, properties, scenery, terrain, comets, startSaver, stopSaver, fitView, snapshot, applySettings,
  forget() { data = null; selected = -1; follow = null; focusWorld = null; tween = null; },
}));
for (const [f, mod] of Object.entries(FEATURES)) {
  try { mod.init(api); } catch (err) { console.error('feature failed to load:', f, err); }
}
frame();
load().then(connectEvents).catch(err => { $('#loading').innerHTML = 'C:\\&gt; ERROR: could not read vault<br><br>' + esc(String(err)); });
addEventListener('beforeunload', () => { lastCam.set(Infinity, 0, 0); camSaveT = 0; rememberCamera(performance.now() + 1e5); });
