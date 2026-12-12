// Horizon landmarks from the vaporwave references: marble Greek colonnades, palm silhouettes and a mirror ocean.
import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';

const FLOOR_Y = -300;

function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Pink marble with soft veins, lit from the sun at the origin, cyan rim light.
function marble(uTime) {
  return new THREE.ShaderMaterial({
    uniforms: { uTime },
    vertexShader: `varying vec3 vN, vW, vL; void main(){ vec4 w = modelMatrix*vec4(position,1.); vW = w.xyz; vL = position;
      vN = normalize(mat3(modelMatrix)*normal); gl_Position = projectionMatrix*viewMatrix*w; }`,
    fragmentShader: `varying vec3 vN, vW, vL;
      float h(vec3 p){ p = fract(p*.3183 + .1); p *= 17.; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
      float n3(vec3 x){ vec3 i = floor(x), f = fract(x); f = f*f*(3.-2.*f);
        return mix(mix(mix(h(i), h(i+vec3(1,0,0)), f.x), mix(h(i+vec3(0,1,0)), h(i+vec3(1,1,0)), f.x), f.y),
                   mix(mix(h(i+vec3(0,0,1)), h(i+vec3(1,0,1)), f.x), mix(h(i+vec3(0,1,1)), h(i+vec3(1,1,1)), f.x), f.y), f.z); }
      void main(){
        vec3 N = normalize(vN), L = normalize(vec3(0., 40., 0.) - vW), V = normalize(cameraPosition - vW);
        float a = atan(vL.z, vL.x);
        float flute = .82 + .18*smoothstep(.2, .9, abs(sin(a*10.)));
        float vein = smoothstep(.02, 0., abs(n3(vL*.06) + n3(vL*.13)*.5 - .72));
        vec3 base = mix(vec3(1., .78, .9), vec3(.86, .72, 1.), n3(vL*.02));
        base = mix(base, vec3(.55, .35, .7), vein*.6);
        float diff = max(dot(N, L), 0.);
        float fres = pow(1. - max(dot(N, V), 0.), 3.);
        vec3 col = base*flute*(.32 + .75*diff) + vec3(.3, .85, 1.)*fres*.55;
        gl_FragColor = vec4(col*.85, 1.);
      }`,
  });
}

function columnGeometry(height, r) {
  // profile: stepped base, gently tapering shaft, flared capital
  const p = [];
  const add = (x, y) => p.push(new THREE.Vector2(x, y));
  add(0, 0); add(r * 1.55, 0); add(r * 1.55, r * 0.35); add(r * 1.35, r * 0.35); add(r * 1.35, r * 0.6);
  add(r * 1.12, r * 0.7); add(r * 1.05, r * 0.9);
  add(r, height * 0.2); add(r * 0.9, height * 0.88);
  add(r * 1.0, height * 0.9); add(r * 1.25, height * 0.94); add(r * 1.5, height * 0.965);
  add(r * 1.62, height * 0.965); add(r * 1.62, height); add(0, height);
  return new THREE.LatheGeometry(p, 40);
}

function palm(rand, height) {
  const g = new THREE.Group();
  const lean = (rand() - 0.5) * 0.5;
  const pts = [];
  for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push(new THREE.Vector3(Math.sin(t * 1.6) * height * 0.22 * lean * 2, t * height, 0)); }
  const curve = new THREE.CatmullRomCurve3(pts);
  const dark = new THREE.MeshBasicMaterial({ color: 0x14041f });
  g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 20, height * 0.025, 6), dark));
  const top = curve.getPoint(1);
  // fronds: tapered leaves drooping outward
  const leaf = new THREE.Shape();
  const L = height * 0.42;
  leaf.moveTo(0, 0); leaf.quadraticCurveTo(L * 0.5, L * 0.12, L, 0); leaf.quadraticCurveTo(L * 0.5, -L * 0.04, 0, 0);
  const lg = new THREE.ShapeGeometry(leaf, 8);
  const pos = lg.attributes.position;
  for (let i = 0; i < pos.count; i++) { const x = pos.getX(i); pos.setZ(i, -Math.pow(x / L, 2) * L * 0.55); }
  lg.computeVertexNormals();
  const fronds = 9;
  for (let i = 0; i < fronds; i++) {
    const m = new THREE.Mesh(lg, new THREE.MeshBasicMaterial({ color: 0x14041f, side: THREE.DoubleSide }));
    m.position.copy(top);
    m.rotation.set(-Math.PI / 2 + 0.25 + rand() * 0.3, 0, 0, 'YXZ');
    m.rotation.y = (i / fronds) * Math.PI * 2 + rand() * 0.3;
    g.add(m);
  }
  return g;
}

export function createScenery(scene, uTime) {
  const group = new THREE.Group();
  scene.add(group);
  const rand = rng(98);
  const mat = marble(uTime);

  // Colonnades: two facing rows of columns (like the reference), plus a few broken ones, around the horizon
  const colGeo = columnGeometry(420, 24);
  const brokenGeo = columnGeometry(190, 24);
  for (let k = 0; k < 5; k++) {
    const ang = k * (Math.PI * 2 / 5) + 0.4, R = 2350 + rand() * 120;
    const c = new THREE.Vector3(Math.cos(ang) * R, FLOOR_Y, Math.sin(ang) * R);
    const colonnade = new THREE.Group();
    colonnade.position.copy(c);
    colonnade.lookAt(0, FLOOR_Y, 0);
    for (let row = -1; row <= 1; row += 2) for (let i = 0; i < 4; i++) {
      const broken = rand() < 0.2;
      const m = new THREE.Mesh(broken ? brokenGeo : colGeo, mat);
      m.position.set(row * 110, 0, -i * 130 + 200);
      colonnade.add(m);
    }
    group.add(colonnade);
  }

  // Palm silhouettes in small groves
  for (let k = 0; k < 9; k++) {
    const ang = rand() * Math.PI * 2, R = 2300 + rand() * 250;
    for (let j = 0; j < 2 + Math.floor(rand() * 2); j++) {
      const p = palm(rand, 260 + rand() * 200);
      p.position.set(Math.cos(ang) * R + (rand() - 0.5) * 140, FLOOR_Y, Math.sin(ang) * R + (rand() - 0.5) * 140);
      p.rotation.y = rand() * Math.PI * 2;
      group.add(p);
    }
  }

  // Mirror ocean (hidden unless the floor is set to "ocean")
  // A square (not a triangle-fan disc) cut round in the shader: the disc's seam pointing at the camera showed as a dark line on some GPUs.
  const ocean = new Reflector(new THREE.PlaneGeometry(4800, 4800, 9, 9), {
    textureWidth: 1024, textureHeight: 1024, color: 0x6a3a7a,
    shader: {
      name: 'VaporOcean',
      uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, uTime },
      vertexShader: `uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vW; varying vec2 vL;
        void main(){ vL = position.xy; vUv = textureMatrix*vec4(position, 1.); vW = (modelMatrix*vec4(position,1.)).xyz; gl_Position = projectionMatrix*modelViewMatrix*vec4(position, 1.); }`,
      fragmentShader: `uniform vec3 color; uniform sampler2D tDiffuse; uniform float uTime; varying vec4 vUv; varying vec3 vW; varying vec2 vL;
        void main(){
          vec4 uv = vUv;
          float w = sin(vW.x*.02 + uTime*.9)*sin(vW.z*.017 - uTime*.7);
          uv.xy += vec2(w, w*.6)*.012*uv.w;
          vec3 refl = texture2DProj(tDiffuse, uv).rgb;
          float d = length(vL);   // local radius, so it follows the scale-to-fit
          vec3 deep = mix(vec3(.04,.0,.09), vec3(.12,.02,.17), 1. - smoothstep(400., 2400., d));
          if (d > 2400.) discard;
          gl_FragColor = vec4(deep + refl*color*.75, 1.);
        }`,
    },
  });
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.y = FLOOR_Y - 2;
  ocean.visible = false;
  scene.add(ocean);

  return {
    group, ocean,
    setFloor(mode) { ocean.visible = mode === 'ocean'; },
    setVisible(v) { group.visible = v; },
    setScale(k) { group.scale.setScalar(k); group.position.y = -FLOOR_Y * (k - 1); ocean.scale.set(k, k, 1); }, // floor stays at the same height
  };
}
