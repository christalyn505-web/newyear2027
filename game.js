'use strict';
/* Hall of Memories. No private content lives in this file:
   photos, letter, song and ending text come encrypted from content.js. */

// ---------- Tuning ----------
const CFG = {
  walkSpeed: 3.9, accel: 4,
  cameraSpeed: 0.46, // multiplies both of the next two
  turnSpeed: 1.7, mouse: 0.0021, eye: 1.62, fov: 65,
  hallHalfWidth: 2.5, hallHeight: 3.7, rowSpacing: 3.4,
  photoMaxW: 1.95, photoMaxH: 1.75, photoY: 1.78,
  windowChance: 0.18, foyer: 5,
  pathLength: 26, cliffDistance: 6.8,
  tableX: -2.15, letterRange: 2.4,
  trees: 260,
  volume: 0.33, // everything, 0 to 1
  stride: 1.5, stepVolume: 0.8, fireworkVolume: 0.3, // stride: metres per footstep
  radioHighPass: 430, radioLowPass: 5400, // Hz
  fireworksSeconds: 10,
};

// ---------- Materials: the one place to swap in shaders later ----------
const lam = (color, emissive = 0, k = 1) =>
  new THREE.MeshLambertMaterial({ color, emissive, emissiveIntensity: k });
// Interior colour: mostly self-lit so the hex you type is close to the hex you see.
const tint = hex => {
  const c = new THREE.Color(hex);
  return new THREE.MeshLambertMaterial({ color: c.clone().multiplyScalar(0.45), emissive: c, emissiveIntensity: 0.93 });
};
const MAT = {
  walls: [tint(0x6e7a56), tint(0xdfd6c7)], // rooms alternate between these
  leaf: new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
  bark: lam(0x6b4a3a, 0x1c100b, 0.6),
  floor: lam(0x6d4630, 0x3a2013, 0.9),
  ceiling: lam(0xcdbb9f, 0x5a4530, 0.9),
  trim: tint(0x54384b),
  outerWall: lam(0xb9a88f),
  frame: lam(0xb98a3c, 0x4a3108, 0.9),
  mat: lam(0xfff8ea, 0xb8ae9c, 0.9),
  grass: lam(0x4f7d48),
  blade: lam(0x6a9c55),
  path: lam(0xb89f78),
  cliff: lam(0x75675f),
  gazebo: lam(0xf3ebe0, 0x4a3b32, 0.5),
  roof: lam(0x8d5148, 0x2a1210, 0.6),
  table: tint(0x54384b),
  paper: lam(0xfffaf0, 0xb9a98c, 0.8),
  ocean: new THREE.MeshPhongMaterial({ color: 0x35598a, specular: 0xffb184, shininess: 40, flatShading: true }),
};
const SKY = { top: 0x0e1433, mid: 0x4a3f74, low: 0xcb7d79 };

// ---------- Decryption ----------
const $ = id => document.getElementById(id);
const normalise = s => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

function fromB64(b64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64);
  const bin = atob(b64), a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return a;
}
let hallKey;
async function unlock(password) {
  const all = fromB64(window.HALL_CONTENT);
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(normalise(password)), 'PBKDF2', false, ['deriveKey']);
  hallKey = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: all.subarray(0, 16), iterations: 600000 },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(16, 28) }, hallKey, all.subarray(28));
  const headLen = new DataView(plain).getUint32(0);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(plain, 4, headLen)));
  const photos = head.photos.map(f => ({ ...f, month: f.month || '', blob: f.file ? null : new Blob([new Uint8Array(plain, 4 + headLen + f.off, f.len)], { type: f.type }) }));
  return { letter: head.letter, ending: head.ending, photos, songs: head.songs || [] };
}

// ---------- Scrambled side files: photos-N.js and song-N.js ----------
async function openFile(file, store) {
  await new Promise((ok, no) => {
    const t = document.createElement('script');
    t.src = file; t.onload = ok; t.onerror = () => no(new Error(file + ' is missing'));
    document.head.append(t);
  });
  const all = fromB64(window[store][file]);
  delete window[store][file];
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12) }, hallKey, all.subarray(12));
}
async function loadPhotoFile(photos, file) {
  const data = await openFile(file, 'HALL_PHOTOS');
  for (const p of photos) if (p.file === file) p.blob = new Blob([new Uint8Array(data, p.off, p.len)], { type: p.type });
}

// ---------- Radio ----------
const radio = { songs: [], current: -1, open: false, el: null, ctx: null };

function songUrl(i) { // fetch, unscramble and remember one song file
  const song = radio.songs[i];
  return song.url ||= (async () => {
    const data = await openFile(song.file, 'HALL_SONGS');
    return URL.createObjectURL(new Blob([data], { type: song.type }));
  })();
}
async function tune(i) {
  if (i === radio.current || !radio.songs[i]) return;
  radio.current = i;
  drawRadio('Tuning…');
  try {
    const url = await songUrl(i);
    if (radio.current !== i) return; // she already picked another
    radio.el.src = url;
    await radio.el.play();
    drawRadio('');
  } catch (err) {
    if (radio.current !== i) return;
    console.error(err);
    drawRadio('This song couldn’t load.');
  }
}
// ---------- Footsteps and fireworks ----------
const sfx = { ctx: null, out: null, steps: [], firework: null, walked: 0, lastStep: -1 };
async function startSfx(ctx) {
  if (!window.HALL_SFX) return;
  sfx.ctx = ctx;
  sfx.out = new DynamicsCompressorNode(ctx, { threshold: -12, ratio: 8 }); // keeps stacked bangs from clipping
  sfx.out.connect(radio.master);
  const load = b64 => ctx.decodeAudioData(fromB64(b64).slice().buffer);
  try {
    sfx.steps = await Promise.all(HALL_SFX.steps.map(load));
    sfx.firework = await load(HALL_SFX.firework);
  } catch (err) { console.error(err); }
}
function playSfx(buffer, volume, rate, delay = 0) {
  if (!buffer) return;
  const src = new AudioBufferSourceNode(sfx.ctx, { buffer, playbackRate: rate });
  src.connect(new GainNode(sfx.ctx, { gain: volume })).connect(sfx.out);
  src.start(sfx.ctx.currentTime + Math.max(0, delay), Math.max(0, -delay));
}
function footsteps(moved) {
  if (moved < 0.0005) { sfx.walked = CFG.stride * 0.7; return; } // first step lands soon after setting off
  if ((sfx.walked += moved) < CFG.stride || !sfx.steps.length) return;
  sfx.walked = 0;
  let i; do i = Math.floor(Math.random() * sfx.steps.length); while (i === sfx.lastStep && sfx.steps.length > 1);
  sfx.lastStep = i;
  playSfx(sfx.steps[i], CFG.stepVolume * (0.85 + Math.random() * 0.3), 0.94 + Math.random() * 0.12);
}

function startRadio() { // must run inside a click
  const ctx = radio.ctx = new AudioContext();
  radio.master = new GainNode(ctx, { gain: CFG.volume });
  radio.master.connect(ctx.destination);
  ctx.resume();
  startSfx(ctx);
  if (!radio.songs.length) return;
  radio.el = new Audio();
  radio.el.loop = true;
  const hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: CFG.radioHighPass, Q: 0.707 });
  const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: CFG.radioLowPass, Q: 0.707 });
  ctx.createMediaElementSource(radio.el).connect(hp).connect(lp).connect(radio.master);
  tune(0);
  (async () => { for (let i = 1; i < radio.songs.length; i++) await songUrl(i).catch(() => {}); })();
}
function drawRadio(status) {
  $('radioStatus').textContent = status;
  [...$('songs').children].forEach((b, i) => b.setAttribute('aria-pressed', i === radio.current));
}
function fillRadio() {
  $('songs').replaceChildren(...radio.songs.map((song, i) => {
    const b = document.createElement('button'), by = document.createElement('small');
    b.textContent = song.title; by.textContent = song.artist; b.append(by);
    b.addEventListener('click', () => tune(i));
    return b;
  }));
  drawRadio(radio.songs.length ? '' : 'No songs packed yet.');
}
function toggleRadio(open) {
  radio.open = open; keys.clear(); dragging = false; framing = false;
  $('radio').hidden = !open;
  if (open) {
    if (document.pointerLockElement) document.exitPointerLock();
    ($('songs').children[Math.max(0, radio.current)] || $('radio')).focus();
  } else {
    if (document.activeElement) document.activeElement.blur();
    if (state === 'walk' || state === 'fireworks') lockPointer();
  }
}

let content;
$('gate').addEventListener('submit', async e => {
  e.preventDefault();
  if (!window.HALL_CONTENT) return void ($('msg').textContent = 'content.js is missing from this folder.');
  if (!window.crypto || !crypto.subtle) return void ($('msg').textContent = 'Please open this page over https.');
  $('open').disabled = true;
  $('msg').textContent = 'Opening…';
  try {
    content = await unlock($('pw').value);
  } catch (err) {
    $('msg').textContent = err.name === 'OperationError' ? 'That isn’t it. Try again?' : 'Something went wrong while opening. Try reloading the page.';
    if (err.name !== 'OperationError') console.error(err);
    $('open').disabled = false;
    $('pw').select();
    return;
  }
  try {
    $('msg').textContent = 'Hanging the pictures…';
    const files = [...new Set(content.photos.map(p => p.file).filter(Boolean))];
    if (files.length) await loadPhotoFile(content.photos, files[0]);
    (async () => { // the rest arrive while she walks
      for (const f of files.slice(1)) for (let tries = 0; tries < 3; tries++) {
        try { await loadPhotoFile(content.photos, f); break; } catch (err) { console.error(err); await new Promise(ok => setTimeout(ok, 2000)); }
      }
    })();
    await buildWorld(content.photos);
  } catch (err) {
    console.error(err);
    $('msg').textContent = 'This browser couldn’t start 3D graphics. Try Chrome or Edge.';
    return;
  }
  radio.songs = content.songs;
  fillRadio();
  if (radio.songs.length) {
    $('msg').textContent = 'Warming up the radio…';
    await songUrl(0).catch(err => console.error(err)); // so music starts the moment she enters
  }
  $('paper').textContent = content.letter;
  $('ending').textContent = content.ending;
  $('gate').hidden = true;
  $('enter').hidden = false;
  $('go').focus();
});

// ---------- World ----------
let renderer, scene, camera, ocean, hallEnd, gazeboZ, cliffZ, startBack;
const rooms = []; // {name, mat, z0, z1, slots:[{photo|window, side, z}]}
const blockers = []; // circles {x, z, r}

function box(w, h, d, mat, x, y, z, parent = scene) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
function canvasTexture(size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const radial = inner => (g, s) => {
  const r = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
  r.addColorStop(0, inner); r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r; g.fillRect(0, 0, s, s);
};

async function buildWorld(photos) {
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
  document.body.prepend(renderer.domElement);
  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(SKY.low, 90, 520);
  camera = new THREE.PerspectiveCamera(CFG.fov, 1, 0.08, 1200);
  camera.rotation.order = 'YXZ';
  scene.add(new THREE.HemisphereLight(0xb9b4e6, 0x6b5a48, 1.7));
  const sun = new THREE.DirectionalLight(0xffb98c, 1.7);
  sun.position.set(-40, 35, -90);
  scene.add(sun);

  startBack = 2.6;
  planRooms(photos);
  gazeboZ = hallEnd - CFG.pathLength;
  cliffZ = gazeboZ - CFG.cliffDistance;

  buildHall();
  await hangPhotos();
  buildOutside();
  buildGazebo();
  buildTrees();
  buildSky();
  buildFireworks();
  resize();
  addEventListener('resize', resize);
  player.z = 0.6;
  last = performance.now();
  requestAnimationFrame(tick);
}

// One room per month. Every spot on the wall has an 18% chance of being a window;
// the painting that would have hung there moves one spot along, so none are lost.
function planRooms(photos) {
  const byMonth = new Map();
  for (const p of photos) byMonth.set(p.month, [...(byMonth.get(p.month) || []), p]);
  let z = startBack - CFG.foyer, n = 0;
  for (const [month, blobs] of [...byMonth].sort((a, b) => a[0] < b[0] ? -1 : 1)) {
    const slots = [], S = CFG.rowSpacing;
    const place = item => {
      const i = slots.length;
      slots.push({ ...item, side: i % 2 ? 1 : -1, z: z - 0.4 - S * (Math.floor(i / 2) + 0.5) });
    };
    for (const photo of blobs) {
      while (Math.random() < CFG.windowChance) place({ window: true });
      place({ photo });
    }
    const z1 = z - 0.8 - Math.ceil(slots.length / 2) * S;
    const [y, m] = month.split('-').map(Number);
    const name = month ? new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long' }) + ' ' + y : '';
    rooms.push({ name, mat: MAT.walls[n++ % 2], z0: z, z1, slots });
    z = z1;
  }
  hallEnd = z;
}

const DOOR = { half: 1.25, exitHalf: 0.95, top: 2.66 };
const WIN = { w: 1.7, y0: 0.95, y1: 2.85 };

function sideWall(s, z0, z1, mat, windows) {
  const W = CFG.hallHalfWidth, H = CFG.hallHeight, x = s * (W + 0.15);
  const faces = Array(6).fill(mat); faces[s > 0 ? 0 : 1] = MAT.outerWall;
  const piece = (a, b, y0, y1) => box(0.3, y1 - y0, a - b, faces, x, (y0 + y1) / 2, (a + b) / 2);
  let z = z0;
  for (const c of windows) {
    const a = c + WIN.w / 2, b = c - WIN.w / 2, mid = (WIN.y0 + WIN.y1) / 2, h = WIN.y1 - WIN.y0;
    piece(z, a, 0, H); piece(a, b, 0, WIN.y0); piece(a, b, WIN.y1, H);
    for (const e of [a, b]) box(0.42, h + 0.12, 0.1, MAT.trim, x, mid, e);
    box(0.42, 0.1, WIN.w, MAT.trim, x, WIN.y1, c);
    box(0.58, 0.1, WIN.w + 0.24, MAT.trim, x, WIN.y0, c); // sill
    box(0.07, h, 0.06, MAT.trim, x, mid, c);
    box(0.07, 0.06, WIN.w, MAT.trim, x, mid + 0.2, c);
    z = b;
  }
  piece(z, z1, 0, H);
}
function doorWall(z, half, front, back) {
  const W = CFG.hallHalfWidth, H = CFG.hallHeight, t = DOOR.top;
  const faces = [MAT.trim, MAT.trim, front, front, front, back];
  for (const s of [-1, 1]) {
    box(W - half, H, 0.3, faces, s * (half + W) / 2, H / 2, z);
    box(0.16, t + 0.08, 0.42, MAT.trim, s * (half + 0.03), (t + 0.08) / 2, z);
  }
  box(half * 2, H - t, 0.3, faces, 0, (t + H) / 2, z);
  box(half * 2 + 0.36, 0.16, 0.46, MAT.trim, 0, t + 0.04, z);
}
function plaque(name, z, facing) {
  const c = document.createElement('canvas'), w = c.width = 1024, h = c.height = 232, g = c.getContext('2d');
  const gold = g.createLinearGradient(0, 0, w, h * 1.6);
  [[0, '#b98a35'], [.14, '#e9c874'], [.3, '#c0913c'], [.42, '#f6e0a0'], [.55, '#d3a64e'], [.68, '#a97a2b'], [.82, '#efd58c'], [1, '#b48332']]
    .forEach(([p, col]) => gold.addColorStop(p, col));
  g.fillStyle = gold; g.fillRect(0, 0, w, h);
  g.strokeStyle = '#8a6322'; g.lineWidth = 8; g.strokeRect(4, 4, w - 8, h - 8);
  g.strokeStyle = 'rgba(255,240,190,.7)'; g.lineWidth = 3; g.strokeRect(10, 10, w - 20, h - 20);
  for (const x of [32, w - 32]) for (const y of [32, h - 32]) { // screws
    const r = g.createRadialGradient(x - 4, y - 4, 1, x, y, 13);
    r.addColorStop(0, '#e8c987'); r.addColorStop(1, '#6d4c1a');
    g.fillStyle = r; g.beginPath(); g.arc(x, y, 13, 0, 7); g.fill();
    g.strokeStyle = '#4b3310'; g.lineWidth = 3; g.beginPath(); g.moveTo(x - 7, y + 5); g.lineTo(x + 7, y - 5); g.stroke();
  }
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = '500 112px "Gill Sans","Gill Sans MT","Gill Sans Nova",Carlito,Calibri,sans-serif';
  if ('letterSpacing' in g) g.letterSpacing = '6px';
  g.fillStyle = 'rgba(255,246,208,.85)'; g.fillText(name, w / 2 + 3, h / 2 + 8, w - 130);
  g.fillStyle = '#17120c'; g.fillText(name, w / 2, h / 2 + 5, w - 130);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
  const edge = MAT.frame, face = new THREE.MeshBasicMaterial({ map: tex, fog: false });
  const m = box(2.2, 0.5, 0.05, [edge, edge, edge, edge, face, edge], 0, 3.2, z + facing * 0.18);
  if (facing < 0) m.rotation.y = Math.PI;
}

function buildHall() {
  const W = CFG.hallHalfWidth, H = CFG.hallHeight, len = startBack - hallEnd, mid = (startBack + hallEnd) / 2;
  const foyer = MAT.walls[1];
  box(W * 2, 0.2, len, MAT.floor, 0, -0.1, mid);
  box(W * 2, 0.2, len, MAT.ceiling, 0, H + 0.1, mid);
  box(W * 2, H, 0.2, foyer, 0, H / 2, startBack + 0.1);
  for (const s of [-1, 1]) {
    box(0.06, 0.22, len, MAT.trim, s * (W - 0.03), 0.11, mid);
    box(0.08, 0.14, len, MAT.trim, s * (W - 0.04), H - 0.07, mid);
    sideWall(s, startBack, rooms[0].z0, foyer, []);
    for (const r of rooms) sideWall(s, r.z0, r.z1, r.mat, r.slots.filter(o => o.window && o.side === s).map(o => o.z));
    // the way out: door leaves folded back outside
    const leaf = box(0.95, 2.6, 0.07, MAT.trim, s * 1.42, 1.3, hallEnd - 0.42);
    leaf.rotation.y = s * 0.35;
  }
  rooms.forEach((r, i) => {
    doorWall(r.z0, DOOR.half, i ? rooms[i - 1].mat : foyer, r.mat);
    if (r.name) plaque(r.name, r.z0, 1);
    if (i && rooms[i - 1].name) plaque(rooms[i - 1].name, r.z0, -1); // for walking back
  });
  doorWall(hallEnd, DOOR.exitHalf, rooms[rooms.length - 1].mat, MAT.outerWall);
  box(W * 2 + 1.2, 0.25, len + 1, MAT.roof, 0, H + 0.4, mid);
}

const hung = []; // {photo, group, pic, z, state: 0 empty, 1 loading, 2 shown}
async function hangPhotos() {
  const W = CFG.hallHalfWidth, all = rooms.flatMap(r => r.slots.filter(o => o.photo));
  const glow = new THREE.MeshBasicMaterial({
    map: canvasTexture(128, radial('rgba(255,214,150,.35)')), transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
  for (const slot of all) {
    const p = slot.photo;
    if (!p.w) { const b = await createImageBitmap(p.blob); p.w = b.width; p.h = b.height; b.close(); }
    const fit = Math.min(CFG.photoMaxW / p.w, CFG.photoMaxH / p.h), w = p.w * fit, h = p.h * fit;
    const g = new THREE.Group();
    g.position.set(slot.side * (W - 0.01), CFG.photoY, slot.z);
    g.rotation.y = -slot.side * Math.PI / 2;
    scene.add(g);
    const halo = new THREE.Mesh(new THREE.PlaneGeometry(Math.min(w + 1.5, CFG.rowSpacing), h + 1.5), glow);
    halo.position.z = 0.012; g.add(halo);
    box(w + 0.3, h + 0.3, 0.09, MAT.frame, 0, 0, 0.045, g);
    box(w + 0.14, h + 0.14, 0.02, MAT.mat, 0, 0, 0.09, g);
    const pic = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ fog: false }));
    pic.position.z = 0.104; pic.visible = false; g.add(pic);
    hung.push({ photo: p, group: g, pic, z: slot.z, state: 0 });
  }
  await Promise.all(hung.slice(0, 12).map(showPhoto));
}
async function showPhoto(f) {
  if (f.state || !f.photo.blob) return;
  f.state = 1;
  try {
    const b = await createImageBitmap(f.photo.blob), c = document.createElement('canvas');
    c.width = b.width; c.height = b.height;
    c.getContext('2d').drawImage(b, 0, 0); b.close();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    renderer.initTexture(tex);
    f.pic.material.map = tex; f.pic.material.needsUpdate = true; f.pic.visible = true;
    f.state = 2;
  } catch (err) { console.error(err); f.state = 3; }
}
let sweep = 0;
function updatePhotos(dt) { // a few times a second: load what's near, free what's far
  if ((sweep -= dt) > 0) return;
  sweep = 0.15;
  let busy = hung.filter(f => f.state === 1).length;
  const near = [];
  for (const f of hung) {
    const d = Math.abs(f.z - player.z);
    f.group.visible = d < 75;
    if (f.state === 0 && d < 38 && f.photo.blob) near.push([d, f]);
    if (f.state === 2 && d > 60) { f.pic.material.map.dispose(); f.pic.material.map = null; f.pic.visible = false; f.state = 0; }
  }
  near.sort((a, b) => a[0] - b[0]);
  for (const [, f] of near) { if (busy++ >= 4) break; showPhoto(f); }
}

// ---------- Trees: a tapered trunk under a cluster of lumpy, noise-pushed blobs ----------
function treeGeometry(rand) {
  const pos = [], col = [], c = new THREE.Color(), v = new THREE.Vector3();
  const blob = (x, y, z, r) => {
    const p = new THREE.IcosahedronGeometry(1, 2).attributes.position, q = rand() * 9;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      const n = 1 + 0.13 * Math.sin(v.x * 5 + q) * Math.sin(v.y * 6 + q * 2) + 0.1 * Math.sin(v.z * 7 + v.x * 3 + q);
      const py = y + v.y * r * n * 0.82;
      pos.push(x + v.x * r * n, py, z + v.z * r * n);
      c.setHSL(0.29, 0.34, 0.25 + 0.24 * Math.min(1, Math.max(0, (py - 3.6) / 7.5))); // darker underneath
      col.push(c.r, c.g, c.b);
    }
  };
  blob(0, 7.4, 0, 2.7);
  const arms = 5, turn = rand() * 6;
  for (let i = 0; i < arms; i++) {
    const a = turn + i / arms * Math.PI * 2 + rand() * 0.5, d = 1.9 + rand() * 0.7;
    blob(Math.cos(a) * d, 5.5 + rand() * 1.8, Math.sin(a) * d, 1.6 + rand() * 0.6);
  }
  blob(rand() - 0.5, 9.4, rand() - 0.5, 1.9);
  const leaves = new THREE.BufferGeometry();
  leaves.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  leaves.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  leaves.computeVertexNormals();
  return leaves;
}
function buildTrees() {
  const rand = Math.random, spots = [], far = startBack + 26, W = CFG.hallHalfWidth;
  const wanted = Math.min(650, CFG.trees + Math.max(0, -hallEnd - 60) * 0.7);
  for (let tries = 0; tries < 20000 && spots.length < wanted; tries++) {
    const x = (rand() - 0.5) * (tries % 2 && hallEnd < -100 ? 46 : 130), z = cliffZ + 3 + rand() * (far - cliffZ - 3), ax = Math.abs(x);
    if (z > hallEnd - 2 && z < startBack + 3 && ax < W + 4.6) continue;    // the hall itself
    if (z <= hallEnd - 2 && ax < 6.5) continue;                            // the path
    if (Math.hypot(x, z - gazeboZ) < 10) continue;                         // the gazebo
    if (z < gazeboZ + 2 && ax < 20) continue;                              // the ocean view
    if (spots.some(t => Math.hypot(t.x - x, t.z - z) < 5.2)) continue;
    spots.push({ x, z });
  }
  const trunk = new THREE.CylinderGeometry(0.24, 0.52, 6.6, 8);
  trunk.translate(0, 3.2, 0);
  const o = new THREE.Object3D(), tone = new THREE.Color();
  for (let kind = 0; kind < 3; kind++) {
    const mine = spots.filter((_, i) => i % 3 === kind);
    if (!mine.length) continue;
    const leaves = new THREE.InstancedMesh(treeGeometry(rand), MAT.leaf, mine.length);
    const trunks = new THREE.InstancedMesh(trunk, MAT.bark, mine.length);
    mine.forEach((t, i) => {
      const k = 0.85 + rand() * 0.45;
      o.position.set(t.x, -0.15, t.z); o.rotation.y = rand() * 6.3;
      o.scale.set(k, k * (0.95 + rand() * 0.2), k); o.updateMatrix();
      leaves.setMatrixAt(i, o.matrix); trunks.setMatrixAt(i, o.matrix);
      leaves.setColorAt(i, tone.setRGB(0.9 + rand() * 0.35, 0.95 + rand() * 0.2, 0.8 + rand() * 0.3));
      if (Math.abs(t.x) < 15) blockers.push({ x: t.x, z: t.z, r: 0.95 * k });
    });
    scene.add(leaves, trunks);
  }
}

function buildOutside() {
  const back = startBack + 40, len = back - cliffZ;
  box(160, 1, len, MAT.grass, 0, -0.62, (back + cliffZ) / 2);
  box(160, 60, 6, MAT.cliff, 0, -31.1, cliffZ + 3.05);
  for (let i = 0; i < 40; i++) { // broken cliff lip
    const s = 1.5 + Math.random() * 3;
    const r = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), MAT.cliff);
    r.position.set(-60 + i * 3 + Math.random() * 2, -s * 0.95 - 0.45, cliffZ + 0.4);
    r.rotation.set(Math.random() * 3, Math.random() * 3, 0);
    scene.add(r);
  }
  box(1.9, 0.1, CFG.pathLength - 2.5, MAT.path, 0, -0.13, hallEnd - (CFG.pathLength - 2.5) / 2 - 0.1);

  const N = 9000 + Math.min(16000, Math.max(6000, Math.round(-hallEnd * 40))), blade = new THREE.ConeGeometry(0.035, 0.34, 3);
  blade.translate(0, 0.17, 0);
  const grass = new THREE.InstancedMesh(blade, MAT.blade, N);
  const o = new THREE.Object3D();
  for (let i = 0; i < N; i++) {
    let x, z;
    do {
      x = (Math.random() - 0.5) * (i < 9000 ? 34 : 22);
      z = i < 9000 ? cliffZ + 0.6 + Math.random() * (hallEnd - cliffZ + 3) : hallEnd + Math.random() * (startBack + 4 - hallEnd);
    } while ((Math.abs(x) < 1.1 && z > gazeboZ) || Math.hypot(x, z - gazeboZ) < 3.9 ||
             (Math.abs(x) < CFG.hallHalfWidth + 0.7 && z > hallEnd - 0.9));
    o.position.set(x, -0.13, z);
    o.rotation.set((Math.random() - 0.5) * 0.5, Math.random() * 6, (Math.random() - 0.5) * 0.5);
    o.scale.setScalar(0.6 + Math.random() * 0.9);
    o.updateMatrix();
    grass.setMatrixAt(i, o.matrix);
  }
  scene.add(grass);

  ocean = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1000, 70, 50).rotateX(-Math.PI / 2), MAT.ocean);
  ocean.position.set(0, -26, cliffZ - 480);
  ocean.frustumCulled = false;
  scene.add(ocean);
}

function buildGazebo() {
  const R = 3.4, g = new THREE.Group();
  g.position.z = gazeboZ;
  scene.add(g);
  const cyl = (r1, r2, h, n, mat, x, y, z) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, h, n), mat);
    m.position.set(x, y, z); g.add(m); return m;
  };
  cyl(R + 0.25, R + 0.35, 0.3, 8, MAT.gazebo, 0, 0.03, 0).rotation.y = Math.PI / 8;
  for (let i = 0; i < 8; i++) {
    const a = Math.PI / 8 + i * Math.PI / 4, x = Math.sin(a) * R, z = Math.cos(a) * R;
    cyl(0.09, 0.11, 3.3, 10, MAT.gazebo, x, 1.8, z);
    blockers.push({ x, z: gazeboZ + z, r: 0.38 });
  }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(R, 0.09, 6, 8), MAT.gazebo);
  ring.rotation.set(Math.PI / 2, 0, Math.PI / 8); ring.position.y = 3.42; g.add(ring);
  cyl(0.05, R + 0.6, 1.7, 8, MAT.roof, 0, 4.3, 0).rotation.y = Math.PI / 8;
  cyl(0.6, 0.6, 0.07, 28, MAT.table, CFG.tableX, 1.0, 0);
  cyl(0.09, 0.22, 0.82, 12, MAT.table, CFG.tableX, 0.58, 0);
  blockers.push({ x: CFG.tableX, z: gazeboZ, r: 0.9 });
  const letter = box(0.42, 0.012, 0.3, MAT.paper, CFG.tableX + 0.08, 1.045, 0, g);
  letter.rotation.y = Math.PI / 2 + 0.12;
}

let skyDome;
function buildSky() {
  scene.add(skyDome = new THREE.Group()); // travels with her, however long the hall gets
  const geo = new THREE.SphereGeometry(900, 32, 24), p = geo.attributes.position, col = [];
  const top = new THREE.Color(SKY.top), mid = new THREE.Color(SKY.mid), low = new THREE.Color(SKY.low), c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const h = Math.max(0, p.getY(i) / 900);
    if (h < 0.22) c.lerpColors(low, mid, h / 0.22); else c.lerpColors(mid, top, Math.min(1, (h - 0.22) / 0.4));
    col.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const sky = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
  sky.renderOrder = -2; sky.name = 'sky';
  skyDome.add(sky);
  const s = [];
  for (let i = 0; i < 700; i++) {
    const y = 0.25 + Math.random() * 0.75, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - y * y);
    s.push(Math.cos(a) * r * 850, y * 850, Math.sin(a) * r * 850);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(s, 3));
  skyDome.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 1.8, sizeAttenuation: false, transparent: true, opacity: 0.75, fog: false })));
}

// ---------- Fireworks ----------
const FW = { max: 9000, next: 0, timer: 0, rockets: [], on: false };
function buildFireworks() {
  const n = FW.max;
  FW.pos = new Float32Array(n * 3).fill(-9999); FW.vel = new Float32Array(n * 3);
  FW.base = new Float32Array(n * 3); FW.col = new Float32Array(n * 3);
  FW.life = new Float32Array(n); FW.span = new Float32Array(n).fill(1);
  const g = FW.geo = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(FW.pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(FW.col, 3));
  const pts = new THREE.Points(g, new THREE.PointsMaterial({
    size: 2.7 * 1.2, map: canvasTexture(64, radial('rgba(255,255,255,1)')), vertexColors: true, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  pts.frustumCulled = false;
  scene.add(pts);
}
function spark(x, y, z, vx, vy, vz, c, span) {
  const i = FW.next; FW.next = (i + 1) % FW.max;
  FW.pos.set([x, y, z], i * 3); FW.vel.set([vx, vy, vz], i * 3); FW.base.set([c.r, c.g, c.b], i * 3);
  FW.life[i] = FW.span[i] = span;
}
function burst(r) {
  const c = new THREE.Color().setHSL(Math.random(), 0.9, 0.62), c2 = new THREE.Color().setHSL(Math.random(), 0.85, 0.7);
  const n = 210, power = (13 + Math.random() * 7) * 1.2;
  for (let i = 0; i < n; i++) {
    const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, q = Math.sqrt(1 - u * u), v = power * (0.82 + Math.random() * 0.25);
    spark(r.x, r.y, r.z, Math.cos(a) * q * v, u * v, Math.sin(a) * q * v, i % 3 ? c : c2, 1.7 + Math.random() * 1.1);
  }
}
const TRAIL = new THREE.Color(1, 0.75, 0.4);
function updateFireworks(dt) {
  if (FW.on && (FW.timer -= dt) <= 0) {
    const shots = Math.random() < 0.3 ? 2 : 1;
    for (let i = 0; i < shots; i++) {
      const rocket = { x: (Math.random() - 0.5) * 80, y: -24, z: gazeboZ - 45 - Math.random() * 17, peak: 8 + Math.random() * 36, v: 34 };
      FW.rockets.push(rocket);
      playSfx(sfx.firework, CFG.fireworkVolume * (0.7 + Math.random() * 0.5), 1, (rocket.peak - rocket.y) / rocket.v - (window.HALL_SFX ? HALL_SFX.bangAt : 0)); // bang lands on the burst
    }
    FW.timer = 0.35 + Math.random() * 0.55;
  }
  FW.rockets = FW.rockets.filter(r => {
    r.y += r.v * dt;
    spark(r.x, r.y, r.z, (Math.random() - 0.5), -2, 0, TRAIL, 0.5);
    if (r.y < r.peak) return true;
    burst(r); return false;
  });
  const drag = Math.exp(-1.15 * dt);
  for (let i = 0, j = 0; i < FW.max; i++, j += 3) {
    if (FW.life[i] <= 0) continue;
    FW.life[i] -= dt;
    if (FW.life[i] <= 0) { FW.pos[j + 1] = -9999; continue; }
    FW.vel[j] *= drag; FW.vel[j + 1] = FW.vel[j + 1] * drag - 3.2 * dt; FW.vel[j + 2] *= drag;
    FW.pos[j] += FW.vel[j] * dt; FW.pos[j + 1] += FW.vel[j + 1] * dt; FW.pos[j + 2] += FW.vel[j + 2] * dt;
    const f = Math.min(1, FW.life[i] / FW.span[i] * 1.5);
    FW.col[j] = FW.base[j] * f; FW.col[j + 1] = FW.base[j + 1] * f; FW.col[j + 2] = FW.base[j + 2] * f;
  }
  FW.geo.attributes.position.needsUpdate = FW.geo.attributes.color.needsUpdate = true;
}

// ---------- Player ----------
const player = { x: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vz: 0, y: CFG.eye };
const keys = new Set();
let state = 'menu'; // menu → walk → letter → fireworks → end
let last = 0, clock = 0, fireClock = 0, framing = false, dragging = false;

const locked = () => document.pointerLockElement === renderer.domElement;
function lockPointer() {
  try { const p = renderer.domElement.requestPointerLock(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
}
const canMove = () => !radio.open && (state === 'walk' || state === 'fireworks');

addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if ((e.code === 'KeyR' && !e.repeat || e.code === 'Escape' && radio.open) && (state === 'walk' || state === 'fireworks')) return toggleRadio(!radio.open);
  if (!canMove()) return;
  if (/^(Arrow|Space)/.test(e.code)) e.preventDefault();
  keys.add(e.code);
  if (debugOn && !e.repeat) {
    if (e.code === 'Digit1') teleport('start');
    if (e.code === 'Digit2') teleport('door');
  }
  if (e.code === 'KeyE' && nearLetter()) { e.preventDefault(); openLetter(); }
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
addEventListener('mousedown', e => {
  if (radio.open && e.target === renderer.domElement) return toggleRadio(false);
  if (!canMove() || e.target !== renderer.domElement) return;
  if (nearLetter()) return openLetter();
  dragging = true;
  if (!locked()) lockPointer();
});
addEventListener('mouseup', () => { dragging = false; });
addEventListener('mousemove', e => {
  if (!canMove() || !(locked() || dragging)) return;
  if (Math.abs(e.movementX) > 300 || Math.abs(e.movementY) > 300) return; // browser glitch spikes
  framing = false;
  player.yaw -= e.movementX * CFG.mouse * CFG.cameraSpeed;
  player.pitch = Math.max(-1.35, Math.min(1.35, player.pitch - e.movementY * CFG.mouse * CFG.cameraSpeed));
});

function walkable(x, z) {
  const W = CFG.hallHalfWidth - 0.4;
  const inHall = Math.abs(x) < W && z < startBack - 0.4 && z > hallEnd + 0.4;
  if (inHall && rooms.some(r => Math.abs(z - r.z0) < 0.5) && Math.abs(x) > DOOR.half - 0.32) return false;
  const inDoor = Math.abs(x) < 0.62 && Math.abs(z - hallEnd) <= 1.1;
  const outside = Math.abs(x) < 13 && z < hallEnd - 1.0 && z > cliffZ + 1.3;
  return (inHall || inDoor || outside) && !blockers.some(b => Math.hypot(x - b.x, z - b.z) < b.r);
}
function nearLetter() {
  if (state !== 'walk') return false;
  const dx = CFG.tableX - player.x, dz = gazeboZ - player.z, d = Math.hypot(dx, dz);
  if (d > CFG.letterRange) return false;
  return (-Math.sin(player.yaw) * dx - Math.cos(player.yaw) * dz) / d > 0.55; // roughly facing it
}

function updatePlayer(dt) {
  const k = c => keys.has(c) ? 1 : 0;
  let f = 0, s = 0;
  if (canMove()) {
    f = Math.max(k('KeyW'), k('ArrowUp')) - Math.max(k('KeyS'), k('ArrowDown'));
    s = k('KeyD') - k('KeyA');
    const turn = k('ArrowLeft') - k('ArrowRight');
    if (turn) { player.yaw += turn * CFG.turnSpeed * CFG.cameraSpeed * dt; framing = false; }
  }
  const n = Math.hypot(f, s) || 1, sin = Math.sin(player.yaw), cos = Math.cos(player.yaw);
  const tx = (-sin * f + cos * s) / n * CFG.walkSpeed, tz = (-cos * f - sin * s) / n * CFG.walkSpeed;
  const a = 1 - Math.exp(-CFG.accel * dt);
  player.vx += (tx - player.vx) * a; player.vz += (tz - player.vz) * a;
  const fromX = player.x, fromZ = player.z;
  const nx = player.x + player.vx * dt, nz = player.z + player.vz * dt;
  if (walkable(nx, player.z)) player.x = nx; else player.vx = 0;
  if (walkable(player.x, nz)) player.z = nz;
  else {
    // clipped a doorway's edge: slide her toward the opening instead of stopping dead
    const side = player.x - Math.sign(player.x) * Math.abs(player.vz) * dt * 0.8;
    if (nz > hallEnd - 1.2 && Math.abs(player.vz) > 0.5 && walkable(side, player.z)) player.x = side;
    else player.vz = 0;
  }

  footsteps(Math.hypot(player.x - fromX, player.z - fromZ));

  if (framing) { // ease the view toward the ocean so the first burst is seen
    const e = 1 - Math.exp(-2.6 * dt), diff = Math.atan2(Math.sin(-player.yaw), Math.cos(-player.yaw));
    player.yaw += diff * e; player.pitch += (0.1 - player.pitch) * e;
  }
  const step = Math.hypot(player.x, player.z - gazeboZ) < 3.6 ? 0.18 : 0;
  player.y += (CFG.eye + step - player.y) * (1 - Math.exp(-10 * dt));
  camera.position.set(player.x, player.y, player.z);
  camera.rotation.set(player.pitch, player.yaw, 0);
}

// ---------- Letter and ending ----------
function openLetter() {
  state = 'letter'; keys.clear(); dragging = false;
  if (document.pointerLockElement) document.exitPointerLock();
  $('letter').hidden = false;
  $('paper').scrollTop = 0;
  $('paper').focus();
  checkScroll();
}
function checkScroll() {
  const p = $('paper');
  if (p.scrollTop + p.clientHeight >= p.scrollHeight - 12) $('close').classList.add('on');
}
$('paper').addEventListener('scroll', checkScroll);
addEventListener('resize', () => { if (state === 'letter') checkScroll(); });
$('close').addEventListener('click', () => {
  $('letter').hidden = true;
  state = 'fireworks'; FW.on = true; framing = true; fireClock = 0;
  lockPointer();
});
function endGame() {
  if (radio.open) toggleRadio(false);
  state = 'end'; keys.clear();
  if (document.pointerLockElement) document.exitPointerLock();
  $('fade').classList.add('on');
  setTimeout(() => $('ending').classList.add('on'), 4300);  // after the 4s fade
  setTimeout(() => { $('restart').hidden = false; }, 9300); // text takes 3s to appear, then 2s
}

// ---------- Restart and debug tools ----------
let debugOn = false;
function showDebug() { debugOn = true; $('debug').hidden = false; }
if (location.hash === '#debug') showDebug();

function teleport(where) {
  if (!canMove()) return;
  Object.assign(player, { x: 0, z: where === 'door' ? hallEnd + 1.8 : 0.6, yaw: 0, pitch: 0, vx: 0, vz: 0 });
  framing = false;
}
function bindSlider(id, key, digits) {
  const input = $(id), show = () => { $(id + 'Out').textContent = CFG[key].toFixed(digits); };
  input.value = CFG[key]; show();
  input.addEventListener('input', () => { CFG[key] = +input.value; show(); if (radio.master) radio.master.gain.value = CFG.volume; });
  input.addEventListener('change', () => input.blur()); // give the arrow keys back to walking
}
bindSlider('move', 'walkSpeed', 2);
bindSlider('cam', 'cameraSpeed', 2);
bindSlider('vol', 'volume', 2);
$('toStart').addEventListener('click', e => { teleport('start'); e.currentTarget.blur(); });
$('toDoor').addEventListener('click', e => { teleport('door'); e.currentTarget.blur(); });

$('restart').addEventListener('click', () => {
  $('restart').hidden = true;
  $('ending').classList.remove('on');
  $('fade').classList.remove('on');
  $('close').classList.remove('on');
  FW.on = false; FW.timer = 0; FW.rockets = [];
  FW.life.fill(0); FW.pos.fill(-9999);
  state = 'walk';
  teleport('start');
  showDebug();
  lockPointer();
});

$('go').addEventListener('click', () => {
  if (state !== 'menu') return;
  state = 'walk';
  startRadio();
  lockPointer();
  $('enter').style.opacity = 0;
  $('enter').style.pointerEvents = 'none';
  setTimeout(() => { $('enter').hidden = true; }, 900);
  $('go').blur();
});

// ---------- Loop ----------
function resize() {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
}
function waves(t) {
  const p = ocean.geometry.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i);
    p.setY(i, Math.sin(x * 0.045 + t * 0.7) * 0.9 + Math.sin(z * 0.06 + x * 0.02 + t * 0.9) * 0.9);
  }
  p.needsUpdate = true;
}
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.05, (now - last) / 1000); last = now; clock += dt;
  updatePlayer(dt);
  waves(clock);
  updateFireworks(dt);
  updatePhotos(dt);
  skyDome.position.set(player.x, 0, player.z);
  if (state === 'fireworks' && (fireClock += dt) >= CFG.fireworksSeconds) endGame();
  const near = nearLetter() && !radio.open;
  const hint = near ? 'Click, or press E, to open the letter' : state === 'walk' && !radio.open && !locked() && !dragging ? 'Click to look around with the mouse' : '';
  if (hint) $('hint').textContent = hint;
  $('hint').classList.toggle('on', !!hint);
  renderer.render(scene, camera);
}
