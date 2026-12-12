// Spaceship mode: fly a little neon wireframe ship around the system with WASD, dock at a moon to open its note.
// W/S thrust · A/D turn · Space rise · Shift sink · E dock · Esc leave the ship
const $ = s => document.querySelector(s);

export function init(api) {
  const { THREE } = api;
  const hud = $('#ship-hud');

  // ---------------------------------------------------------------- the ship: dark hull, neon edges, twin engines
  const ship = new THREE.Group();
  const hullMat = new THREE.MeshBasicMaterial({ color: 0x1a0733 });
  const edge = c => new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: 0.95 });
  const addPart = (geo, color) => {
    const m = new THREE.Mesh(geo, hullMat); ship.add(m);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), edge(color)); ship.add(e);
    return m;
  };
  const body = new THREE.ConeGeometry(1.6, 9, 6); body.rotateX(Math.PI / 2);        // nose points +z
  addPart(body, 0xff71ce);
  const wing = new THREE.BufferGeometry();
  wing.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 2, 7, -0.3, -3.5, 0, 0.4, -3.5, 0, 0, 2, -7, -0.3, -3.5, 0, 0.4, -3.5, 0, 0, 2, 7, -0.3, -3.5, -7, -0.3, -3.5], 3));
  wing.computeVertexNormals();
  addPart(wing, 0x01cdfe);
  const fin = new THREE.BufferGeometry();
  fin.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.5, 0, 0, 3.2, -4, 0, 0.5, -4], 3));
  addPart(fin, 0xb967ff);
  const cockpit = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x7afcff, transparent: true, opacity: 0.55 }));
  cockpit.position.set(0, 0.6, 0.8); cockpit.scale.set(0.9, 0.7, 1.6);
  ship.add(cockpit);
  const engines = api.glowPoints(2, new Float32Array([1, 0.45, 0.8, 1, 0.45, 0.8]), 22);
  engines.geometry.attributes.position.setXYZ(0, 1.3, 0, -4.7);
  engines.geometry.attributes.position.setXYZ(1, -1.3, 0, -4.7);
  ship.add(engines);
  ship.visible = false;
  api.scene.add(ship);

  // exhaust trail in world space
  const TRAIL = 60, trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3));
  const tc = new Float32Array(TRAIL * 3);
  for (let k = 0; k < TRAIL; k++) { const f = Math.pow(1 - k / TRAIL, 2) * 0.8; tc.set([f, f * 0.35, f * 0.75], k * 3); }
  trailGeo.setAttribute('color', new THREE.BufferAttribute(tc, 3));
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ vertexColors: true, ...api.additive }));
  trail.frustumCulled = false; trail.visible = false;
  api.scene.add(trail);

  const s = { on: false, vel: new THREE.Vector3(), yaw: 0, pitch: 0, throttle: 0, keys: new Set(), dock: null, near: null, look: 0, lookY: 0 };
  const fwd = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), _v = new THREE.Vector3(), _c = new THREE.Vector3(), _t = new THREE.Vector3();
  let dockOffset = new THREE.Vector3();

  function enter() {
    if (s.on) return;
    if (api.saver) api.stopSaver();
    s.on = true; api.shipOn = true;
    const cam = api.camera;
    // start just in front of the camera, facing where it looks
    cam.getWorldDirection(fwd);
    s.yaw = Math.atan2(fwd.x, fwd.z); s.pitch = 0;
    // start a short hop in front of whatever you were looking at (the sun, or the planet you're visiting)
    const tgt = api.controls.target, back = Math.min(cam.position.distanceTo(tgt), 160);
    ship.position.copy(tgt).addScaledVector(fwd, -back);
    ship.position.y = tgt.y + 25;
    cam.position.copy(ship.position).addScaledVector(fwd, -40).add({ x: 0, y: 14, z: 0 });
    s.vel.set(0, 0, 0); s.dock = null; s.look = 0; s.lookY = 0;
    trail.geometry.attributes.position.array.fill(0);
    for (let k = 0; k < TRAIL; k++) trail.geometry.attributes.position.setXYZ(k, ship.position.x, ship.position.y, ship.position.z);
    ship.visible = trail.visible = true;
    api.controls.enabled = false;
    api.follow = null; api.tween = null;
    api.setHover(null);
    api.camHook = fly;
    hud.classList.remove('hidden');
    document.querySelectorAll('[data-action="ship"]').forEach(el => el.classList.add('on'));
    api.sfx.whoosh();
    api.canvas.focus?.();
  }
  function leave() {
    if (!s.on) return;
    s.on = false; api.shipOn = false;
    ship.visible = trail.visible = false;
    api.camHook = null;
    api.controls.enabled = true;
    api.controls.target.copy(ship.position);
    hud.classList.add('hidden');
    s.keys.clear();
    document.querySelectorAll('[data-action="ship"]').forEach(el => el.classList.remove('on'));
  }

  function nearest() {
    let best = null, bd = Infinity;
    for (const n of api.notes) {
      if (!n.pos || (api.pickFilter && !api.pickFilter(n))) continue;
      const d = n.pos.distanceTo(ship.position) - n.radius;
      if (d < bd) { bd = d; best = n; }
    }
    return best && bd < Math.max(14, best.radius * 3) ? best : null;
  }

  function fly(dt) {
    const k = s.keys;
    const thrust = (k.has('w') ? 1 : 0) - (k.has('s') ? 0.6 : 0);
    const turn = (k.has('a') ? 1 : 0) - (k.has('d') ? 1 : 0);
    const lift = (k.has(' ') ? 1 : 0) - (k.has('shift') ? 1 : 0);
    if ((thrust || lift) && s.dock) { s.dock = null; api.sfx.whoosh(); }
    s.yaw += turn * dt * 1.6;
    s.pitch += ((lift * 0.35) - s.pitch) * Math.min(1, dt * 3);
    fwd.set(Math.sin(s.yaw), 0, Math.cos(s.yaw));
    const boost = k.has('control') ? 2.4 : 1;
    s.vel.addScaledVector(fwd, thrust * 90 * boost * dt);
    s.vel.y += lift * 60 * dt;
    s.vel.multiplyScalar(Math.pow(0.35, dt));                 // space friction, so it stays easy to fly
    s.throttle += (Math.max(0, thrust) * boost - s.throttle) * Math.min(1, dt * 6);

    if (s.dock) {
      ship.position.copy(s.dock.pos).add(dockOffset);
      s.vel.set(0, 0, 0);
    } else {
      ship.position.addScaledVector(s.vel, dt);
      ship.position.y = Math.max(ship.position.y, -280);
      api.keepClear(ship.position);
    }
    ship.rotation.set(-s.pitch, s.yaw, -turn * 0.45 * Math.min(1, s.vel.length() / 30 + 0.3), 'YXZ');
    engines.material.uniforms.uPR.value = api.PR * (0.6 + s.throttle * 1.2 + Math.sin(performance.now() / 40) * 0.08);

    // trail
    const tp = trail.geometry.attributes.position;
    for (let i = TRAIL - 1; i > 0; i--) tp.setXYZ(i, tp.getX(i - 1), tp.getY(i - 1), tp.getZ(i - 1));
    _v.set(0, 0, -4.8).applyQuaternion(ship.quaternion).add(ship.position);
    tp.setXYZ(0, _v.x, _v.y, _v.z);
    tp.needsUpdate = true;

    // chase camera (drag with the mouse to look around)
    const yawL = s.yaw + s.look;
    _c.set(-Math.sin(yawL) * 34, 11 + s.lookY, -Math.cos(yawL) * 34).add(ship.position);
    api.camera.position.lerp(_c, 1 - Math.exp(-dt * 5));
    _t.copy(ship.position).addScaledVector(fwd, 18);
    api.controls.target.lerp(_t, 1 - Math.exp(-dt * 6));
    api.camera.lookAt(api.controls.target);

    // HUD
    const near = s.dock || nearest();
    if (near !== s.near) {
      s.near = near;
      if (near && !s.dock) api.sfx.click();
    }
    $('#hud-speed').textContent = Math.round(s.vel.length() * 3.6) + ' km/s';
    $('#hud-near').textContent = s.dock ? `Docked at ${s.dock.title}` : near ? `Press E to dock: ${near.title}` : nearestPlanetText();
    $('#hud-near').classList.toggle('blink-soft', !!near && !s.dock);
  }
  function nearestPlanetText() {
    let best = null, bd = Infinity;
    for (const W of api.worlds) { const d = W.pos.distanceTo(ship.position); if (d < bd) { bd = d; best = W; } }
    return best ? `Nearest planet: ${best.name} (${Math.round(bd)} u)` : '';
  }
  function dock() {
    const n = s.near;
    if (!n || s.dock === n) return;
    s.dock = n;
    dockOffset = ship.position.clone().sub(n.pos).setLength(n.radius * 2.2 + 6);
    api.sfx.select();
    api.select(n.id, false);
  }

  // mouse drag looks around the ship
  let drag = null;
  api.canvas.addEventListener('pointerdown', e => { if (s.on && e.button === 0) drag = [e.clientX, e.clientY, s.look, s.lookY]; });
  addEventListener('pointermove', e => { if (drag) { s.look = drag[2] - (e.clientX - drag[0]) * 0.006; s.lookY = Math.max(-8, Math.min(40, drag[3] + (e.clientY - drag[1]) * 0.08)); } });
  addEventListener('pointerup', () => { if (drag) { drag = null; } });
  api.onFrame.push(dt => { if (s.on && !drag) { s.look *= Math.pow(0.1, dt); s.lookY *= Math.pow(0.2, dt); } });

  api.keyHooks.unshift(e => {
    if (!s.on) return false;
    if (e.target.closest?.('input, textarea, select')) return false;
    const key = e.key === ' ' ? ' ' : e.key.toLowerCase();
    const map = { arrowup: 'w', arrowdown: 's', arrowleft: 'a', arrowright: 'd' };
    const k = map[key] || key;
    if (key === 'escape') { leave(); e.preventDefault(); return true; }
    if (k === 'e') { dock(); e.preventDefault(); return true; }
    if (['w', 'a', 's', 'd', ' ', 'shift', 'control'].includes(k)) { s.keys.add(k); e.preventDefault(); return true; }
    return false;
  });
  addEventListener('keyup', e => {
    const key = e.key === ' ' ? ' ' : e.key.toLowerCase();
    const map = { arrowup: 'w', arrowdown: 's', arrowleft: 'a', arrowright: 'd' };
    s.keys.delete(map[key] || key);
  });
  addEventListener('blur', () => s.keys.clear());

  addEventListener('app:action', e => {
    if (e.detail === 'ship') s.on ? leave() : enter();
    if ((e.detail === 'reset' || e.detail === 'screensaver') && s.on) leave();
  });
  api.spaceMenu.push(() => [{ label: s.on ? 'Leave the ship' : 'Spaceship mode', run: () => (s.on ? leave() : enter()) }]);
  api.ship = { enter, leave, get on() { return s.on; } };
}
