// Modelador 3D · Etapas 1 y 2
// Primitivas, mover / girar / escalar con gizmo táctil, medidas exactas,
// deshacer / rehacer, dos modos de vista (sombreado y cartoon) y
// modo edición (vértices, aristas y caras).

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { makePoly, buildGeometry, edgesOf, edgeKey, isOpen } from './malla.js';

// Z hacia arriba, como Blender y los programas CAD
THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// ---------------------------------------------------------------------------
// Escena básica
// ---------------------------------------------------------------------------

const container = $('#viewport');
const renderer = new THREE.WebGLRenderer({ antialias: true });
const DPR = Math.min(window.devicePixelRatio || 1, 2);
renderer.setPixelRatio(DPR);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 0.01, 500);
camera.position.set(5.5, -6, 4);

const pmrem = new THREE.PMREMGenerator(renderer);
const envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

const hemi = new THREE.HemisphereLight(0xffffff, 0x444450, 0.6);
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(-4, -5, 9);
scene.add(hemi, sun);

// Cuadrícula del suelo (1 m por cuadro, plano XY) con ejes X (rojo) e Y (verde)
const gridGroup = new THREE.Group();
let grid = null;
const axisX = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-10, 0, 0), new THREE.Vector3(10, 0, 0)]),
  new THREE.LineBasicMaterial({ color: 0xff5c6c, transparent: true, opacity: 0.8 })
);
const axisY = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -10, 0), new THREE.Vector3(0, 10, 0)]),
  new THREE.LineBasicMaterial({ color: 0x6ad66a, transparent: true, opacity: 0.8 })
);
gridGroup.add(axisX, axisY);
gridGroup.position.z = -0.0005;
scene.add(gridGroup);

function setGridColors(major, minor) {
  if (grid) { gridGroup.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
  grid = new THREE.GridHelper(20, 20, major, minor);
  grid.material.transparent = true;
  grid.material.opacity = 0.6;
  grid.rotation.x = Math.PI / 2; // GridHelper viene en XZ; lo tumbamos al suelo XY
  gridGroup.add(grid);
}

// ---------------------------------------------------------------------------
// Controles: el gizmo se crea ANTES que la órbita para que, al tocar un
// eje del gizmo, la cámara no se mueva a la vez.
// ---------------------------------------------------------------------------

const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setSize(1.35);
scene.add(gizmo.getHelper());

const orbit = new OrbitControls(camera, renderer.domElement);
orbit.target.set(0, 0, 0.5);
orbit.enableDamping = true;
orbit.dampingFactor = 0.12;
orbit.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
orbit.update();

// --- Ajuste por pasos ---------------------------------------------------
// Mientras arrastras el gizmo, el movimiento va por pasos fijos si:
//  - apoyas OTRO dedo en la pantalla, o
//  - mantienes Shift o Ctrl en un teclado, o
//  - tienes activado el botón "Pasos" de la barra izquierda.
const SNAP = { translate: 0.1, rotate: 5, scale: 0.1 }; // metros, grados, veces
let dragPointer = null;
let dragPointerType = null;
let lastDown = null;
let lastDownType = null;
let snapping = false;

// Estado de los modificadores, en un solo sitio. Más adelante el panel
// flotante de Shift/Ctrl/Alt leerá y escribirá aquí.
const modifiers = {
  pointers: new Set(), // punteros apoyados que cuentan como "dedo modificador"
  touchFingers: 0,     // dedos según los eventos touch de Safari (respaldo)
  keys: false,         // Shift o Ctrl del teclado
  stepsLock: false,    // botón "Pasos" activado
  shift: false,        // botón "Añadir" del panel flotante (selección múltiple)
  ctrl: false,         // botón "Quitar" del panel flotante
};

// Los botones del futuro panel de atajos llevarán data-modifier-key:
// tocarlos NO cuenta como "dedo apoyado".
function countsAsFinger(target) {
  return !(target instanceof Element && target.closest('[data-modifier-key]'));
}

function fingerHeld() {
  for (const id of modifiers.pointers) if (id !== dragPointer) return true;
  // Respaldo: si arrastras con el Pencil, cualquier dedo que Safari reporte
  // por eventos touch cuenta (el Pencil va aparte como "stylus").
  return dragPointerType === 'pen' && modifiers.touchFingers > 0;
}

// El gizmo solo hace caso al puntero que empezó el arrastre: el dedo que
// sirve de "modificador" no lo mueve ni lo suelta.
gizmo.disconnect();
const gizmoMove = gizmo._onPointerMove;
const gizmoUp = gizmo._onPointerUp;
gizmo._onPointerMove = (e) => {
  if (gizmo.dragging && e.pointerId !== dragPointer) return;
  if (uniformScale) { moveUniformScale(e); return; }
  gizmoMove(e);
};
gizmo._onPointerUp = (e) => { if (gizmo.dragging && e.pointerId !== dragPointer) return; gizmoUp(e); };
gizmo.connect(renderer.domElement);

addEventListener('pointerdown', (e) => {
  if (countsAsFinger(e.target) || e.pointerType === 'pen') modifiers.pointers.add(e.pointerId);
  lastDown = e.pointerId;
  lastDownType = e.pointerType;
  lastDownXY = [e.clientX, e.clientY];
  updateSnap();
}, true);

// --- Escalado uniforme (cuadro del centro del gizmo) ---------------------
// El tamaño depende de cuánto deslizas desde donde empezaste, no de la
// distancia al centro: derecha o arriba agranda, izquierda o abajo achica.
// Es multiplicativo, así que nunca llega a 0 ni a negativo.
const UNIFORM_PX = 300; // deslizar 300 px multiplica el tamaño por ~2,7
let lastDownXY = [0, 0];
let uniformScale = null; // { x, y, scale }

function startUniformScale() {
  uniformScale = { x: lastDownXY[0], y: lastDownXY[1], scale: gizmo.object.scale.clone() };
  showScaleTip(1, lastDownXY[0], lastDownXY[1]);
}

function moveUniformScale(e) {
  const d = (e.clientX - uniformScale.x) - (e.clientY - uniformScale.y);
  let f = Math.exp(d / UNIFORM_PX);
  if (snapping) f = Math.max(SNAP.scale, Math.round(f / SNAP.scale) * SNAP.scale);
  gizmo.object.scale.copy(uniformScale.scale).multiplyScalar(f);
  gizmo.dispatchEvent({ type: 'objectChange' });
  showScaleTip(f, e.clientX, e.clientY);
}

function showScaleTip(f, x, y) {
  const tip = $('#scaleTip');
  tip.textContent = '×' + f.toFixed(2).replace('.', ',');
  tip.style.transform = `translate(${x - 30}px, ${y - 70}px)`;
  tip.classList.add('show');
}
for (const ev of ['pointerup', 'pointercancel']) {
  addEventListener(ev, (e) => { modifiers.pointers.delete(e.pointerId); updateSnap(); }, true);
}
for (const ev of ['touchstart', 'touchend', 'touchcancel']) {
  addEventListener(ev, (e) => {
    modifiers.touchFingers = [...e.touches]
      .filter((t) => t.touchType !== 'stylus' && countsAsFinger(t.target)).length;
    updateSnap();
  }, { capture: true, passive: true });
}
addEventListener('keydown', (e) => { if (e.key === 'Shift' || e.key === 'Control') { modifiers.keys = true; updateSnap(); } });
addEventListener('keyup', (e) => { if (e.key === 'Shift' || e.key === 'Control') { modifiers.keys = false; updateSnap(); } });
addEventListener('blur', () => {
  modifiers.keys = false; modifiers.pointers.clear(); modifiers.touchFingers = 0; updateSnap();
});

function updateSnap() {
  const on = gizmo.dragging && (fingerHeld() || modifiers.keys || modifiers.stepsLock);
  if (on === snapping) return;
  snapping = on;
  gizmo.setTranslationSnap(on ? SNAP.translate : null);
  gizmo.setRotationSnap(on ? THREE.MathUtils.degToRad(SNAP.rotate) : null);
  gizmo.setScaleSnap(on ? SNAP.scale : null);
  const badge = $('#snapBadge');
  badge.textContent = { translate: `Pasos de ${SNAP.translate} m`, rotate: `Pasos de ${SNAP.rotate}°`, scale: `Pasos de ${SNAP.scale}` }[gizmo.mode];
  badge.classList.toggle('show', on);
}

gizmo.addEventListener('dragging-changed', (e) => {
  orbit.enabled = !e.value;
  dragPointer = e.value ? lastDown : null;
  dragPointerType = e.value ? lastDownType : null;
  if (e.value && gizmo.mode === 'scale' && gizmo.axis === 'XYZ') startUniformScale();
  if (!e.value) { uniformScale = null; $('#scaleTip').classList.remove('show'); }
  if (edit.on) e.value ? editDragStart() : editDragEnd();
  updateSnap();
});
gizmo.addEventListener('objectChange', () => { if (edit.on) editDragMove(); updatePanel(); });
gizmo.addEventListener('mouseUp', () => commit());

// ---------------------------------------------------------------------------
// Estilos de vista
// ---------------------------------------------------------------------------

const VIEW = {
  sombreado: { bg: 0x23262c, gridMajor: 0x5a5f69, gridMinor: 0x3a3e46 },
  cartoon: { bg: 0x6e6e6e, gridMajor: 0x8a8a8a, gridMinor: 0x7b7b7b },
  // De prueba: sombreado suave (sin franjas) y solo silueta + bordes muy marcados
  contorno: { bg: 0x8c8c8c, gridMajor: 0xa2a2a2, gridMinor: 0x979797 },
};
let viewMode = localStorage.getItem('modelador.vista') || 'sombreado';
if (!VIEW[viewMode]) viewMode = 'sombreado';

// Rampa de 3 tonos para el sombreado plano tipo cartoon
const toonRamp = new THREE.DataTexture(new Uint8Array([95, 175, 255]), 3, 1, THREE.RedFormat);
toonRamp.minFilter = toonRamp.magFilter = THREE.NearestFilter;
toonRamp.needsUpdate = true;

// Contorno de silueta: "casco invertido". Una copia del objeto, un poco
// inflada hacia fuera y pintada en negro solo por detrás.
const OUTLINE_PX = 3;   // grosor aproximado en píxeles de pantalla
const hullMaterial = new THREE.ShaderMaterial({
  uniforms: { thickness: { value: 0 } },
  side: THREE.BackSide,
  vertexShader: /* glsl */`
    uniform float thickness;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vec3 n = normalize(normalMatrix * normal);
      mv.xyz += n * thickness * max(-mv.z, 0.0);
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */`
    void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); }`,
});

// Aristas marcadas (pliegues duros) con grosor real en píxeles
const creaseMaterial = new LineMaterial({ color: 0x000000, linewidth: 2.2 * DPR });
const CREASE_ANGLE = 30; // grados: aristas más "dobladas" que esto se marcan
const CONTOUR_ANGLE = 50; // modo Contorno: solo los bordes muy marcados (tapas del cilindro, aristas del cubo)
const isLineMode = () => viewMode === 'cartoon' || viewMode === 'contorno';

function updateOutlineThickness() {
  // tamaño de un píxel a distancia 1 de la cámara
  const pxAtUnit = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / innerHeight;
  hullMaterial.uniforms.thickness.value = pxAtUnit * OUTLINE_PX;
}

// ---------------------------------------------------------------------------
// Objetos
// ---------------------------------------------------------------------------

const TYPES = {
  cubo: { label: 'Cubo', seg: false, h: 0.5 },
  plano: { label: 'Plano', seg: false, h: 0 },
  cilindro: { label: 'Cilindro', seg: 32, h: 0.5 },
  cono: { label: 'Cono', seg: 32, h: 0.5 },
  esfera: { label: 'Esfera', seg: 32, h: 0.5 },
};
const DEFAULT_COLOR = '#d4d8df';

// Cada objeto guarda su propia malla de polígonos (userData.poly, ver
// malla.js) y de ella sale la geometría de triángulos que dibuja three.js.
function rebuildGeometry(mesh) {
  mesh.geometry = buildGeometry(mesh.userData.poly, CREASE_ANGLE, mesh.geometry);
}

const objects = [];
let selected = null;
let nextId = 1;

function createObject(data) {
  const info = TYPES[data.type];
  const seg = info.seg ? (data.seg || info.seg) : 0;
  const edited = !!data.v;
  const poly = edited
    ? { v: data.v.map((p) => p.slice()), f: data.f.map((f) => f.slice()) }
    : makePoly(data.type, seg);
  const mesh = new THREE.Mesh(buildGeometry(poly, CREASE_ANGLE));
  mesh.userData = {
    id: data.id ?? nextId++,
    type: data.type,
    name: data.name || uniqueName(info.label),
    color: data.color || DEFAULT_COLOR,
    seg,
    poly,
    edited, // true si ya se movieron vértices: entonces "Lados" ya no se puede cambiar
  };
  mesh.visible = data.visible !== false;
  nextId = Math.max(nextId, mesh.userData.id + 1);
  if (data.p) mesh.position.fromArray(data.p); else mesh.position.set(0, 0, info.h);
  if (data.q) mesh.quaternion.fromArray(data.q);
  if (data.s) mesh.scale.fromArray(data.s);
  applyStyle(mesh);
  scene.add(mesh);
  objects.push(mesh);
  renderList();
  return mesh;
}

function uniqueName(base) {
  const names = new Set(objects.map((o) => o.userData.name));
  if (!names.has(base)) return base;
  let i = 2;
  while (names.has(`${base} ${i}`)) i++;
  return `${base} ${i}`;
}

function removeObject(mesh) {
  if (selected === mesh) select(null);
  clearOutline(mesh);
  scene.remove(mesh);
  mesh.geometry.dispose();
  mesh.material.dispose();
  objects.splice(objects.indexOf(mesh), 1);
  renderList();
}

function serialize(mesh) {
  const u = mesh.userData;
  const r = (a) => a.map((v) => +v.toFixed(6));
  const d = {
    id: u.id, type: u.type, name: u.name, color: u.color, seg: u.seg, visible: mesh.visible,
    p: r(mesh.position.toArray()), q: r(mesh.quaternion.toArray()), s: r(mesh.scale.toArray()),
  };
  if (u.edited) { d.v = u.poly.v.map(r); d.f = u.poly.f.map((f) => f.slice()); }
  return d;
}

// Material y contornos según el modo de vista
function applyStyle(mesh) {
  const u = mesh.userData;
  if (mesh.material) mesh.material.dispose();
  clearOutline(mesh);

  const isSel = mesh === selected && !edit.on;
  const open = isOpen(u.poly); // con bordes abiertos (como el plano) se ve por los dos lados
  const side = open ? THREE.DoubleSide : THREE.FrontSide;

  if (isLineMode()) {
    const opts = {
      color: u.color, side,
      emissive: isSel ? 0x2266cc : 0x000000, emissiveIntensity: 0.35,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    };
    mesh.material = viewMode === 'cartoon'
      ? new THREE.MeshToonMaterial({ ...opts, gradientMap: toonRamp })
      : new THREE.MeshLambertMaterial(opts);
    // Silueta (no en mallas abiertas como el plano: no tienen volumen)
    if (!open) {
      let g = mesh.geometry.clone();
      g.deleteAttribute('normal');
      g.deleteAttribute('uv');
      g = mergeVertices(g, 1e-4);
      g.computeVertexNormals();
      const hull = new THREE.Mesh(g, hullMaterial);
      hull.userData.helper = true;
      hull.raycast = () => {};
      mesh.add(hull);
    }
    // Aristas duras y bordes abiertos
    const edges = new THREE.EdgesGeometry(mesh.geometry, viewMode === 'contorno' ? CONTOUR_ANGLE : CREASE_ANGLE);
    const lineGeo = new LineSegmentsGeometry().fromEdgesGeometry(edges);
    edges.dispose();
    const lines = new LineSegments2(lineGeo, creaseMaterial);
    lines.userData.helper = true;
    lines.raycast = () => {};
    mesh.add(lines);
  } else {
    mesh.material = new THREE.MeshStandardMaterial({
      color: u.color, roughness: 0.55, metalness: 0.0, side,
      emissive: isSel ? 0x2266cc : 0x000000, emissiveIntensity: 0.25,
      // empuja un poco la superficie hacia atrás para que las aristas y
      // puntos del modo edición se vean encima
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
  }
}

function clearOutline(mesh) {
  for (const child of [...mesh.children]) {
    if (!child.userData.helper) continue;
    mesh.remove(child);
    child.geometry.dispose();
  }
}

function setViewMode(mode) {
  viewMode = mode;
  localStorage.setItem('modelador.vista', mode);
  const v = VIEW[mode];
  scene.background = new THREE.Color(v.bg);
  setGridColors(v.gridMajor, v.gridMinor);
  if (mode === 'cartoon' || mode === 'contorno') {
    scene.environment = null;
    const soft = mode === 'contorno';
    hemi.intensity = soft ? 1.6 : 1.1;
    hemi.color.set(0xffffff); hemi.groundColor.set(soft ? 0x9a9fab : 0xffffff);
    sun.intensity = soft ? 1.3 : 2.2;
    renderer.toneMapping = THREE.NoToneMapping;
  } else {
    scene.environment = envTexture;
    scene.environmentIntensity = 0.45;
    hemi.intensity = 0.35;
    hemi.color.set(0xffffff); hemi.groundColor.set(0x30323a);
    sun.intensity = 2.4;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
  }
  objects.forEach(applyStyle);
  $$('#viewModes button').forEach((b) => b.classList.toggle('active', b.dataset.view === mode));
}

// ---------------------------------------------------------------------------
// Selección
// ---------------------------------------------------------------------------

function select(mesh) {
  if (edit.on && mesh !== selected) exitEdit();
  const prev = selected;
  selected = mesh;
  if (prev && objects.includes(prev)) prev.material.emissive.set(0x000000);
  if (mesh) {
    mesh.material.emissive.set(0x2266cc);
    gizmo.attach(mesh);
  } else {
    gizmo.detach();
  }
  updatePanel();
  updateButtons();
  renderList();
}

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const activePointers = new Set();
let tap = null;

renderer.domElement.addEventListener('pointerdown', (e) => {
  activePointers.add(e.pointerId);
  closeMenu();
  // El gizmo ya procesó este toque (se registró antes): si tocó un eje, no es selección
  tap = activePointers.size === 1 && gizmo.axis === null
    ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
});
renderer.domElement.addEventListener('pointerup', (e) => {
  activePointers.delete(e.pointerId);
  if (!tap) return;
  const moved = Math.hypot(e.clientX - tap.x, e.clientY - tap.y);
  const quick = performance.now() - tap.t < 600;
  tap = null;
  if (moved > 8 || !quick) return;
  if (edit.on) { editTap(e); return; }
  ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hit = raycaster.intersectObjects(objects.filter((o) => o.visible), false)[0];
  select(hit ? hit.object : null);
});
renderer.domElement.addEventListener('pointercancel', (e) => { activePointers.delete(e.pointerId); tap = null; });
// Si entra un segundo dedo, ya no es un toque simple
renderer.domElement.addEventListener('pointerdown', () => { if (activePointers.size > 1) tap = null; });

// ---------------------------------------------------------------------------
// Modo edición: seleccionar vértices, aristas y caras y moverlos
// ---------------------------------------------------------------------------

const EDIT_COLORS = { wire: new THREE.Color(0x0e0f12), sel: new THREE.Color(0xff9a2e) };
const PICK_PX = 28; // radio en píxeles para acertar con el dedo o el lápiz
const ELEM = {
  vert: { set: 'verts', one: 'vértice', many: 'vértices' },
  edge: { set: 'edges', one: 'arista', many: 'aristas' },
  face: { set: 'faces', one: 'cara', many: 'caras' },
};

const edit = {
  on: false,
  mode: 'vert',      // 'vert' | 'edge' | 'face'
  verts: new Set(),  // índices de vértices
  edges: new Set(),  // claves "a_b" (ver edgeKey en malla.js)
  faces: new Set(),  // índices de caras
  overlay: null,     // puntos, líneas y caras resaltadas dibujadas encima
  drag: null,        // datos del arrastre con el gizmo
};

// En modo edición el gizmo agarra este punto invisible, puesto en el
// centro de la selección; al moverlo, movemos los vértices con él.
const pivot = new THREE.Object3D();
scene.add(pivot);

const editLineMat = new LineMaterial({ vertexColors: true, linewidth: 1.5 * DPR, toneMapped: false });
const editPointMat = new THREE.PointsMaterial({ size: 7 * DPR, sizeAttenuation: false, vertexColors: true, toneMapped: false });

// Tamaño de los puntos de vértice: más chicos al alejarte y en mallas con
// muchos vértices, para que no tapen la forma. Se recalcula en cada cuadro.
const _ws = new THREE.Vector3();
function updatePointSize() {
  if (!edit.on || edit.mode !== 'vert' || !selected) return;
  const g = selected.geometry;
  if (!g.boundingSphere) g.computeBoundingSphere();
  selected.getWorldScale(_ws);
  const r = g.boundingSphere.radius * Math.max(_ws.x, _ws.y, _ws.z);
  const center = g.boundingSphere.center.clone().applyMatrix4(selected.matrixWorld);
  const dist = Math.max(camera.position.distanceTo(center), 1e-3);
  const radiusPx = (r / (dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))) * innerHeight / 2;
  const spacing = (2 * radiusPx) / Math.sqrt(selected.userData.poly.v.length); // distancia típica entre vértices
  editPointMat.size = THREE.MathUtils.clamp(spacing * 0.35, 2.5, 7) * DPR;
}
const editFaceMat = new THREE.MeshBasicMaterial({
  color: EDIT_COLORS.sel, transparent: true, opacity: 0.32, side: THREE.DoubleSide, toneMapped: false,
  depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
});

const currentSet = () => edit[ELEM[edit.mode].set];
const parseEdge = (k) => k.split('_').map(Number);

// Vértices que se mueven con la selección actual
function selectedVertIds() {
  const poly = selected.userData.poly, out = new Set();
  if (edit.mode === 'vert') edit.verts.forEach((i) => out.add(i));
  if (edit.mode === 'edge') edit.edges.forEach((k) => parseEdge(k).forEach((i) => out.add(i)));
  if (edit.mode === 'face') edit.faces.forEach((fi) => poly.f[fi].forEach((i) => out.add(i)));
  return out;
}

function worldOf(i, out = new THREE.Vector3()) {
  return out.fromArray(selected.userData.poly.v[i]).applyMatrix4(selected.matrixWorld);
}

function selectedWorldPoints() {
  if (!edit.on || !selected) return [];
  selected.updateMatrixWorld();
  return [...selectedVertIds()].map((i) => worldOf(i));
}

function centerOf(pts) {
  const c = new THREE.Vector3();
  pts.forEach((p) => c.add(p));
  return c.divideScalar(pts.length);
}

function saveEditSelection() {
  return { mode: edit.mode, verts: [...edit.verts], edges: [...edit.edges], faces: [...edit.faces] };
}

function enterEdit(saved) {
  if (!selected || !selected.visible) { toast('Toca primero un objeto para editarlo'); return; }
  const poly = selected.userData.poly;
  const keys = edgesOf(poly);
  edit.on = true;
  if (saved) edit.mode = saved.mode;
  edit.verts = new Set((saved?.verts || []).filter((i) => i < poly.v.length));
  edit.edges = new Set((saved?.edges || []).filter((k) => keys.has(k)));
  edit.faces = new Set((saved?.faces || []).filter((i) => i < poly.f.length));
  document.body.classList.add('editing');
  gizmo.detach();
  applyStyle(selected);
  setElemModeUI();
  refreshEdit();
  updateButtons();
  if (!saved) toast('Modo edición');
}

function exitEdit() {
  if (!edit.on) return;
  edit.on = false;
  edit.drag = null;
  removeOverlay();
  document.body.classList.remove('editing');
  gizmo.detach();
  if (selected && objects.includes(selected)) { applyStyle(selected); gizmo.attach(selected); }
  updatePanel();
  updateButtons();
}

function toggleEdit() {
  if (edit.on) { exitEdit(); toast('Modo objeto'); } else enterEdit();
}

// Cambiar entre vértices, aristas y caras conserva lo que tenías elegido
function setElemMode(mode) {
  if (edit.on && mode !== edit.mode) {
    const vs = selectedVertIds();
    const poly = selected.userData.poly;
    if (mode === 'vert') edit.verts = vs;
    if (mode === 'edge') {
      edit.edges = new Set();
      for (const [k, e] of edgesOf(poly)) if (vs.has(e.a) && vs.has(e.b)) edit.edges.add(k);
    }
    if (mode === 'face') {
      edit.faces = new Set();
      poly.f.forEach((f, i) => { if (f.every((v) => vs.has(v))) edit.faces.add(i); });
    }
  }
  edit.mode = mode;
  setElemModeUI();
  if (edit.on) refreshEdit();
}

function setElemModeUI() {
  $$('#elemModes [data-elem]').forEach((b) => b.classList.toggle('active', b.dataset.elem === edit.mode));
}

function setEditSelection(set) {
  edit[ELEM[edit.mode].set] = set;
  refreshEdit();
}

function selectAllToggle() {
  if (!edit.on) return;
  const poly = selected.userData.poly;
  const all = edit.mode === 'vert' ? poly.v.map((_, i) => i)
    : edit.mode === 'face' ? poly.f.map((_, i) => i)
    : [...edgesOf(poly).keys()];
  setEditSelection(currentSet().size === all.length ? new Set() : new Set(all));
}

// Botones "Añadir" y "Quitar": se quedan pulsados hasta que los vuelves a tocar
function toggleModifier(key) {
  const on = !modifiers[key];
  modifiers.shift = modifiers.ctrl = false;
  modifiers[key] = on;
  $$('[data-modifier-key]').forEach((b) => b.classList.toggle('active', !!modifiers[b.dataset.modifierKey]));
  toast(!on ? 'Selección normal' : key === 'shift' ? 'Tocar añade a la selección' : 'Tocar quita de la selección');
}

function refreshEdit() {
  buildOverlay();
  if (!edit.drag) placePivot();
  updatePanel();
}

function removeOverlay() {
  if (!edit.overlay) return;
  edit.overlay.parent?.remove(edit.overlay);
  edit.overlay.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  edit.overlay = null;
}

function buildOverlay() {
  removeOverlay();
  const m = selected, poly = m.userData.poly;
  const group = new THREE.Group();
  const vSel = selectedVertIds();
  const { wire, sel } = EDIT_COLORS;

  // Aristas de la malla (las de los polígonos, sin las diagonales de los triángulos)
  let edgeOn;
  if (edit.mode === 'edge') edgeOn = (k) => edit.edges.has(k);
  else if (edit.mode === 'vert') edgeOn = (k, e) => vSel.has(e.a) && vSel.has(e.b);
  else {
    const fe = new Set();
    edit.faces.forEach((fi) => { const f = poly.f[fi]; f.forEach((a, i) => fe.add(edgeKey(a, f[(i + 1) % f.length]))); });
    edgeOn = (k) => fe.has(k);
  }
  const pos = [], col = [];
  for (const [k, e] of edgesOf(poly)) {
    pos.push(...poly.v[e.a], ...poly.v[e.b]);
    const c = edgeOn(k, e) ? sel : wire;
    col.push(c.r, c.g, c.b, c.r, c.g, c.b);
  }
  const lg = new LineSegmentsGeometry();
  lg.setPositions(pos);
  lg.setColors(col);
  editLineMat.linewidth = (edit.mode === 'edge' ? 2.6 : 1.5) * DPR;
  group.add(new LineSegments2(lg, editLineMat));

  // Puntos de los vértices
  if (edit.mode === 'vert') {
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(poly.v.flat(), 3));
    const pc = [];
    poly.v.forEach((_, i) => { const c = vSel.has(i) ? sel : wire; pc.push(c.r, c.g, c.b); });
    pg.setAttribute('color', new THREE.Float32BufferAttribute(pc, 3));
    group.add(new THREE.Points(pg, editPointMat));
  }

  // Caras elegidas, pintadas en naranja transparente
  if (edit.mode === 'face' && edit.faces.size) {
    const src = m.geometry.getAttribute('position').array;
    const triFace = m.geometry.userData.triFace;
    const fp = [];
    triFace.forEach((fi, t) => { if (edit.faces.has(fi)) for (let j = 0; j < 9; j++) fp.push(src[t * 9 + j]); });
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3));
    group.add(new THREE.Mesh(fg, editFaceMat));
  }

  group.traverse((o) => { o.raycast = () => {}; });
  m.add(group);
  edit.overlay = group;
}

function placePivot() {
  const pts = selectedWorldPoints();
  if (!pts.length) { gizmo.detach(); return; }
  pivot.position.copy(centerOf(pts));
  selected.getWorldQuaternion(pivot.quaternion); // ejes "Local" = los del objeto
  pivot.scale.set(1, 1, 1);
  pivot.updateMatrixWorld();
  if (gizmo.object !== pivot) gizmo.attach(pivot);
}

// --- Edición proporcional ---------------------------------------------------
// Como la tecla O de Blender: al mover la selección, los vértices cercanos
// (dentro del radio) la siguen, con fuerza total al lado de la selección y
// cada vez menos hacia el borde del círculo.

const prop = {
  on: localStorage.getItem('modelador.prop') === '1',
  radius: +localStorage.getItem('modelador.propRadio') || 1, // metros
};
const PROP_MIN = 0.05, PROP_MAX = 10;

// Curva suave: 1 junto a la selección, 0 en el borde del radio
const falloff = (d, r) => { const t = Math.max(0, 1 - d / r); return t * t * (3 - 2 * t); };

// Vértices que se mueven y cuánto (1 = todo, 0,3 = un 30 %)
function proportionalWeights() {
  const sel = [...selectedVertIds()];
  const ids = [...sel], weights = sel.map(() => 1);
  if (!prop.on || !sel.length) return { ids, weights };
  selected.updateMatrixWorld();
  const selW = sel.map((i) => worldOf(i));
  const inSel = new Set(sel);
  const p = new THREE.Vector3(), r = prop.radius;
  selected.userData.poly.v.forEach((_, i) => {
    if (inSel.has(i)) return;
    worldOf(i, p);
    let d = Infinity;
    for (const q of selW) { const dq = p.distanceTo(q); if (dq < d) d = dq; }
    if (d < r) { ids.push(i); weights.push(falloff(d, r)); }
  });
  return { ids, weights };
}

// Círculo del radio, siempre de frente a la cámara, en el centro de la selección
const propCircle = new THREE.LineLoop(
  new THREE.BufferGeometry().setFromPoints(
    [...Array(96).keys()].map((i) => { const a = (i / 96) * Math.PI * 2; return new THREE.Vector3(Math.cos(a), Math.sin(a), 0); })
  ),
  new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 0.06, gapSize: 0.04, transparent: true, opacity: 0.85, depthTest: false, toneMapped: false })
);
propCircle.computeLineDistances();
propCircle.renderOrder = 999;
propCircle.visible = false;
propCircle.raycast = () => {};
scene.add(propCircle);

function updatePropCircle() {
  const show = edit.on && prop.on && gizmo.object === pivot;
  propCircle.visible = show;
  if (!show) return;
  propCircle.position.copy(pivot.position);
  propCircle.quaternion.copy(camera.quaternion);
  propCircle.scale.setScalar(prop.radius);
  propCircle.material.dashSize = 0.06 / prop.radius;
  propCircle.material.gapSize = 0.04 / prop.radius;
}

function setPropRadius(r) {
  prop.radius = THREE.MathUtils.clamp(r, PROP_MIN, PROP_MAX);
  localStorage.setItem('modelador.propRadio', prop.radius);
  syncPropUI();
}

function toggleProportional() {
  prop.on = !prop.on;
  localStorage.setItem('modelador.prop', prop.on ? '1' : '0');
  syncPropUI();
  toast(prop.on ? 'Edición proporcional activada' : 'Edición proporcional desactivada');
}

// El deslizador va en escala "logarítmica" para afinar radios pequeños
const sliderToR = (s) => PROP_MIN * Math.pow(PROP_MAX / PROP_MIN, s / 1000);
const rToSlider = (r) => Math.round(1000 * Math.log(r / PROP_MIN) / Math.log(PROP_MAX / PROP_MIN));

function syncPropUI() {
  $('#btnProp').classList.toggle('active', prop.on);
  $('#propRow').classList.toggle('off', !prop.on);
  $('#propSlider').style.setProperty('--t', rToSlider(prop.radius) / 1000);
  if (document.activeElement !== $('#propRadius')) $('#propRadius').value = fmt(prop.radius, 2);
}

// --- Arrastrar la selección con el gizmo ----------------------------------

const _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _p = new THREE.Vector3();

function editDragStart() {
  selected.updateMatrixWorld();
  pivot.updateMatrixWorld();
  const { ids, weights } = proportionalWeights();
  edit.drag = { inv: pivot.matrixWorld.clone().invert(), ids, weights, start: ids.map((i) => worldOf(i)) };
  // Los contornos del modo cartoon se rehacen al soltar
  for (const c of selected.children) if (c.userData.helper) c.visible = false;
}

function editDragMove() {
  const d = edit.drag;
  if (!d) return;
  pivot.updateMatrixWorld();
  _m.multiplyMatrices(pivot.matrixWorld, d.inv); // cuánto se movió el gizmo
  _inv.copy(selected.matrixWorld).invert();
  const v = selected.userData.poly.v;
  d.ids.forEach((id, k) => {
    _p.copy(d.start[k]).applyMatrix4(_m);
    // Con edición proporcional, los vecinos solo siguen una parte del movimiento
    if (d.weights[k] < 1) _p.lerp(d.start[k], 1 - d.weights[k]);
    _p.applyMatrix4(_inv);
    v[id] = [_p.x, _p.y, _p.z];
  });
  selected.userData.edited = true;
  rebuildGeometry(selected);
  buildOverlay();
}

function editDragEnd() {
  edit.drag = null;
  propCircle.visible = false;
  applyStyle(selected);
  refreshEdit();
}

// Mover el centro de la selección a una medida exacta (panel)
function moveSelectionCenter(axis, value) {
  const pts = selectedWorldPoints();
  if (!pts.length) return;
  const delta = value - centerOf(pts)[axis];
  _inv.copy(selected.matrixWorld).invert();
  const v = selected.userData.poly.v;
  const { ids, weights } = proportionalWeights();
  ids.forEach((id, k) => {
    worldOf(id, _p);
    _p[axis] += delta * weights[k];
    _p.applyMatrix4(_inv);
    v[id] = [_p.x, _p.y, _p.z];
  });
  selected.userData.edited = true;
  rebuildGeometry(selected);
  applyStyle(selected);
  refreshEdit();
  commit();
}

function updateEditPanel(set) {
  const n = currentSet().size;
  const e = ELEM[edit.mode];
  $('#editCount').textContent = n ? `${n} ${n === 1 ? e.one : e.many}` : `Ninguna selección`;
  const pts = selectedWorldPoints();
  fields.epos.forEach((input, i) => {
    input.disabled = !pts.length;
    if (!pts.length) input.value = '';
  });
  if (pts.length) {
    const c = centerOf(pts);
    ['x', 'y', 'z'].forEach((a, i) => set(fields.epos[i], fmt(c[a])));
  }
  // Largo, si hay justo 2 vértices (o una arista)
  const len = $('#editLen');
  len.classList.toggle('hidden', pts.length !== 2);
  if (pts.length === 2) len.textContent = `Largo: ${fmt(pts[0].distanceTo(pts[1]))} m`;
}

// --- Tocar para elegir ------------------------------------------------------

const _ray = new THREE.Raycaster();

function screenOf(w) {
  const p = w.clone().project(camera);
  return { x: (p.x + 1) / 2 * innerWidth, y: (1 - p.y) / 2 * innerHeight, ok: p.z > -1 && p.z < 1 };
}

// ¿Se ve este punto desde la cámara, o lo tapa otra superficie?
function isVisible(w) {
  const dir = w.clone().sub(camera.position);
  const dist = dir.length();
  _ray.set(camera.position, dir.normalize());
  _ray.far = dist;
  const hit = _ray.intersectObjects(objects.filter((o) => o.visible), false)[0];
  return !hit || hit.distance > dist * (1 - 2e-3) - 1e-4;
}

function pickElement(x, y) {
  const m = selected, poly = m.userData.poly;
  m.updateMatrixWorld();
  if (edit.mode === 'face') {
    ndc.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(objects.filter((o) => o.visible), false)[0];
    return hit && hit.object === m ? m.geometry.userData.triFace[hit.faceIndex] : null;
  }
  const world = poly.v.map((_, i) => worldOf(i));
  const scr = world.map(screenOf);
  const found = [];
  if (edit.mode === 'vert') {
    scr.forEach((s, i) => {
      const d = Math.hypot(s.x - x, s.y - y);
      if (s.ok && d < PICK_PX) found.push({ id: i, d, w: world[i] });
    });
  } else {
    for (const [k, e] of edgesOf(poly)) {
      const A = scr[e.a], B = scr[e.b];
      if (!A.ok || !B.ok) continue;
      const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy || 1;
      const t = Math.min(1, Math.max(0, ((x - A.x) * dx + (y - A.y) * dy) / L2));
      const d = Math.hypot(A.x + dx * t - x, A.y + dy * t - y);
      if (d < PICK_PX * 0.8) found.push({ id: k, d, w: world[e.a].clone().lerp(world[e.b], t) });
    }
  }
  found.sort((a, b) => a.d - b.d);
  for (const f of found) if (isVisible(f.w)) return f.id;
  return null;
}

function editTap(e) {
  const hit = pickElement(e.clientX, e.clientY);
  const add = modifiers.shift || e.shiftKey;
  const remove = modifiers.ctrl || e.ctrlKey || e.metaKey;
  const set = currentSet();
  if (remove) { if (hit !== null) set.delete(hit); }
  else if (add) { if (hit !== null) set.add(hit); }
  else { set.clear(); if (hit !== null) set.add(hit); }
  refreshEdit();
}

// ---------------------------------------------------------------------------
// Deshacer / rehacer: guardamos una "foto" de la escena tras cada cambio
// ---------------------------------------------------------------------------

const history = { stack: [], index: -1 };

function snapshot() {
  return JSON.stringify({ objs: objects.map(serialize), sel: selected ? selected.userData.id : null });
}

function commit() {
  const s = snapshot();
  if (history.stack[history.index] === s) return;
  history.stack.length = history.index + 1;
  history.stack.push(s);
  if (history.stack.length > 150) history.stack.shift();
  history.index = history.stack.length - 1;
  updateButtons();
}

function restore(s) {
  const state = JSON.parse(s);
  // Si estabas en modo edición, sigues en él con la misma selección
  const editing = edit.on ? { id: selected.userData.id, ...saveEditSelection() } : null;
  select(null);
  [...objects].forEach(removeObject);
  state.objs.forEach((d) => createObject(d));
  if (editing) {
    const o = objects.find((x) => x.userData.id === editing.id && x.visible);
    if (o) { select(o); enterEdit(editing); return; }
  }
  select(objects.find((o) => o.userData.id === state.sel) || null);
}

function undo() {
  if (history.index <= 0) return;
  history.index--;
  restore(history.stack[history.index]);
  toast('Deshecho');
}
function redo() {
  if (history.index >= history.stack.length - 1) return;
  history.index++;
  restore(history.stack[history.index]);
  toast('Rehecho');
}

// ---------------------------------------------------------------------------
// Acciones
// ---------------------------------------------------------------------------

function addPrimitive(type) {
  const info = TYPES[type];
  const snap = (v) => Math.round(v * 2) / 2; // al medio metro más cercano
  const mesh = createObject({ type, p: [snap(orbit.target.x), snap(orbit.target.y), info.h] });
  select(mesh);
  commit();
  toast(`${mesh.userData.name} añadido`);
}

function duplicate() {
  if (!selected) return;
  const d = serialize(selected);
  delete d.id;
  d.name = uniqueName(selected.userData.name.replace(/ \d+$/, ''));
  d.p[0] += 1;
  select(createObject(d));
  commit();
}

function deleteSelected() {
  if (!selected) return;
  const name = selected.userData.name;
  removeObject(selected);
  commit();
  toast(`${name} borrado`);
}

function focusView() {
  const box = new THREE.Box3();
  const pts = edit.on ? selectedWorldPoints() : [];
  if (pts.length) box.setFromPoints(pts);
  else if (selected) box.setFromObject(selected);
  else objects.filter((o) => o.visible).forEach((o) => box.expandByObject(o));
  if (box.isEmpty()) box.set(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1, 1));
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.25);
  const dist = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) * 1.6;
  const dir = camera.position.clone().sub(orbit.target).normalize();
  orbit.target.copy(center);
  camera.position.copy(center).addScaledVector(dir, dist);
  orbit.update();
}

function setMode(mode) {
  gizmo.setMode(mode);
  $$('#tools [data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
}

function toggleSpace() {
  gizmo.setSpace(gizmo.space === 'world' ? 'local' : 'world');
  $('#spaceLabel').textContent = gizmo.space === 'world' ? 'Global' : 'Local';
  toast(gizmo.space === 'world' ? 'Ejes del mundo' : 'Ejes del objeto');
}

// ---------------------------------------------------------------------------
// Panel de medidas
// ---------------------------------------------------------------------------

const fields = {}; // fields.pos = [inX, inY, inZ], etc.
for (const box of $$('.xyz')) {
  const prop = box.dataset.prop;
  fields[prop] = ['X', 'Y', 'Z'].map((axis, i) => {
    const label = document.createElement('label');
    label.innerHTML = `<b>${axis}</b>`;
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'decimal';
    input.autocomplete = 'off';
    input.addEventListener('change', () => applyField(prop, i, input));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    input.addEventListener('focus', () => input.select());
    label.appendChild(input);
    box.appendChild(label);
    return input;
  });
}

// Acepta "1,5", "1.5" y cuentas simples como "2*0.75" o "3/2"
function parseNumber(text) {
  const t = String(text).trim().replace(/,/g, '.');
  if (!/^[\d.+\-*/()\s]+$/.test(t)) return NaN;
  try {
    const v = Function(`"use strict"; return (${t});`)();
    return typeof v === 'number' && isFinite(v) ? v : NaN;
  } catch { return NaN; }
}

const fmt = (v, d = 3) => {
  const n = +v.toFixed(d);
  return (Object.is(n, -0) ? 0 : n).toString();
};

function applyField(prop, i, input) {
  if (!selected) return;
  const v = parseNumber(input.value);
  if (isNaN(v)) { updatePanel(); toast('Número no válido'); return; }
  const axis = 'xyz'[i];
  if (prop === 'epos') { moveSelectionCenter(axis, v); return; }
  if (prop === 'pos') selected.position[axis] = v;
  if (prop === 'rot') selected.rotation[axis] = THREE.MathUtils.degToRad(v);
  if (prop === 'size') {
    if (Math.abs(v) < 0.0001) { updatePanel(); toast('El tamaño no puede ser 0'); return; }
    selected.scale[axis] = v;
  }
  updatePanel();
  commit();
}

function updatePanel() {
  const has = !!selected;
  const set = (input, val) => { if (document.activeElement !== input) input.value = val; };
  $('#noSel').classList.toggle('hidden', has);
  $('#props').classList.toggle('hidden', !has || edit.on);
  $('#editProps').classList.toggle('hidden', !edit.on);
  if (edit.on) { updateEditPanel(set); return; }
  if (!has) return;
  const m = selected, u = m.userData;
  ['x', 'y', 'z'].forEach((a, i) => {
    set(fields.pos[i], fmt(m.position[a]));
    set(fields.rot[i], fmt(THREE.MathUtils.radToDeg(m.rotation[a]), 2));
    set(fields.size[i], fmt(m.scale[a]));
  });
  // El plano no tiene grosor
  fields.size[2].disabled = u.type === 'plano';
  if (u.type === 'plano') fields.size[2].value = '0';
  set($('#pName'), u.name);
  $('#pColor').value = u.color;
  $('#segRow').classList.toggle('hidden', !u.seg || u.edited);
  if (u.seg) set($('#pSeg'), u.seg);
}

// Botón ↺: posición y rotación a 0, tamaño a 1
const RESET_MSG = { pos: 'Posición a 0', rot: 'Rotación a 0', size: 'Tamaño a 1' };
$$('[data-reset]').forEach((b) => b.addEventListener('click', () => {
  if (!selected) return;
  const prop = b.dataset.reset;
  if (prop === 'pos') selected.position.set(0, 0, 0);
  if (prop === 'rot') selected.rotation.set(0, 0, 0);
  if (prop === 'size') selected.scale.set(1, 1, 1);
  updatePanel();
  commit();
  toast(RESET_MSG[prop]);
}));

$('#pName').addEventListener('change', (e) => {
  if (!selected) return;
  selected.userData.name = e.target.value.trim() || selected.userData.name;
  updatePanel();
  renderList();
  commit();
});
$('#pName').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

$('#pColor').addEventListener('input', (e) => {
  if (!selected) return;
  selected.userData.color = e.target.value;
  selected.material.color.set(e.target.value);
});
$('#pColor').addEventListener('change', () => commit());

$('#pSeg').addEventListener('change', (e) => {
  if (!selected) return;
  const v = Math.round(parseNumber(e.target.value));
  if (!(v >= 3 && v <= 128)) { updatePanel(); toast('Entre 3 y 128 lados'); return; }
  const m = selected;
  m.userData.seg = v;
  m.userData.poly = makePoly(m.userData.type, v);
  m.geometry.dispose();
  m.geometry = buildGeometry(m.userData.poly, CREASE_ANGLE);
  applyStyle(m);
  commit();
});
$('#pSeg').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });

// ---------------------------------------------------------------------------
// Lista de objetos (tocar el nombre selecciona, el ojo oculta / muestra)
// ---------------------------------------------------------------------------

const EYE_OPEN = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_CLOSED = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3l18 18"/><path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
const TYPE_ICON = { cubo: '▣', plano: '▭', cilindro: '⌭', cono: '△', esfera: '◯' };

function renderList() {
  const list = document.querySelector('#objList');
  if (!list) return;
  document.querySelector('#objCount').textContent = objects.length;
  list.innerHTML = '';
  for (const o of objects) {
    const row = document.createElement('div');
    row.className = 'obj' + (o === selected ? ' sel' : '') + (o.visible ? '' : ' off');
    const name = document.createElement('button');
    name.className = 'objName';
    name.innerHTML = `<i>${TYPE_ICON[o.userData.type]}</i><span></span>`;
    name.querySelector('span').textContent = o.userData.name;
    name.addEventListener('click', () => select(o === selected ? null : o));
    const eye = document.createElement('button');
    eye.className = 'eye';
    eye.title = o.visible ? 'Ocultar' : 'Mostrar';
    eye.innerHTML = o.visible ? EYE_OPEN : EYE_CLOSED;
    eye.addEventListener('click', () => {
      o.visible = !o.visible;
      if (!o.visible && o === selected) select(null);
      renderList();
      commit();
    });
    row.append(name, eye);
    list.appendChild(row);
  }
  if (!objects.length) list.innerHTML = '<div class="hint">Todavía no hay objetos.</div>';
}

// ---------------------------------------------------------------------------
// Interfaz
// ---------------------------------------------------------------------------

function updateButtons() {
  $('#btnUndo').disabled = history.index <= 0;
  $('#btnRedo').disabled = history.index >= history.stack.length - 1;
  for (const id of ['#btnDup', '#btnDel']) $(id).disabled = !selected || edit.on;
  $('#btnEdit').disabled = !selected && !edit.on;
  $('#btnEdit').classList.toggle('active', edit.on);
}

const addMenu = $('#addMenu');
function closeMenu() { addMenu.classList.add('hidden'); }
$('#btnAdd').addEventListener('click', (e) => { e.stopPropagation(); addMenu.classList.toggle('hidden'); });
addMenu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-add]');
  if (!b) return;
  closeMenu();
  addPrimitive(b.dataset.add);
});
document.addEventListener('click', (e) => { if (!e.target.closest('#topbar .group')) closeMenu(); });

$('#btnUndo').addEventListener('click', undo);
$('#btnRedo').addEventListener('click', redo);
$('#btnDup').addEventListener('click', duplicate);
$('#btnDel').addEventListener('click', deleteSelected);
$('#btnFocus').addEventListener('click', focusView);
$('#btnSpace').addEventListener('click', toggleSpace);
$('#btnSnap').addEventListener('click', () => {
  modifiers.stepsLock = !modifiers.stepsLock;
  $('#btnSnap').classList.toggle('active', modifiers.stepsLock);
  toast(modifiers.stepsLock ? 'Pasos fijos activados' : 'Movimiento libre');
  updateSnap();
});
$('#btnEdit').addEventListener('click', toggleEdit);
$$('#elemModes [data-elem]').forEach((b) => b.addEventListener('click', () => setElemMode(b.dataset.elem)));
$$('[data-modifier-key]').forEach((b) => b.addEventListener('click', () => toggleModifier(b.dataset.modifierKey)));
$('#btnSelAll').addEventListener('click', selectAllToggle);
$('#btnProp').addEventListener('click', toggleProportional);
// Deslizador propio (el de Safari se iba a cero con el Pencil): sigue al
// dedo o al lápiz desde que lo tocas hasta que lo sueltas.
{
  const slider = $('#propSlider');
  let dragId = null;
  const fromX = (x) => {
    const r = slider.getBoundingClientRect();
    const t = THREE.MathUtils.clamp((x - r.left) / r.width, 0, 1);
    setPropRadius(sliderToR(t * 1000));
  };
  slider.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragId = e.pointerId;
    slider.setPointerCapture(e.pointerId);
    fromX(e.clientX);
  });
  slider.addEventListener('pointermove', (e) => { if (e.pointerId === dragId) { e.preventDefault(); fromX(e.clientX); } });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    slider.addEventListener(ev, (e) => { if (e.pointerId === dragId) dragId = null; });
  }
}
$('#propRadius').addEventListener('change', (e) => {
  const v = parseNumber(e.target.value);
  if (!(v > 0)) { toast('Radio no válido'); syncPropUI(); return; }
  setPropRadius(v);
  e.target.blur();
});
$('#propRadius').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.blur(); });
syncPropUI();
$('#btnPanel').addEventListener('click', () => $('#panel').classList.toggle('closed'));
$$('#tools [data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
$$('#viewModes button').forEach((b) => b.addEventListener('click', () => setViewMode(b.dataset.view)));

// Atajos de teclado (por si usas teclado con el iPad)
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'tab') { e.preventDefault(); toggleEdit(); return; }
  if (edit.on && !e.metaKey && !e.ctrlKey) {
    if (k === '1') { setElemMode('vert'); return; }
    if (k === '2') { setElemMode('edge'); return; }
    if (k === '3') { setElemMode('face'); return; }
    if (k === 'a') { selectAllToggle(); return; }
    if (k === 'o') { toggleProportional(); return; }
    if (k === 'escape') { setEditSelection(new Set()); return; }
    if (k === 'delete' || k === 'backspace' || k === 'x') return; // borrar llega en la etapa 3
  }
  if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if ((e.metaKey || e.ctrlKey) && k === 'd') { e.preventDefault(); duplicate(); return; }
  if (e.metaKey || e.ctrlKey) return;
  if (k === 'g' || k === 'w') setMode('translate');
  if (k === 'r' || k === 'e') setMode('rotate');
  if (k === 's') setMode('scale');
  if (k === 'f') focusView();
  if (k === 'delete' || k === 'backspace' || k === 'x') deleteSelected();
  if (k === 'escape') select(null);
});

// Evita el zoom de página de Safari con gestos
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(ev, (e) => e.preventDefault());
}

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1400);
}

function onResize() {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  updateOutlineThickness();
  if (innerWidth < 700) $('#panel').classList.add('closed');
}
addEventListener('resize', onResize);

// ---------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------

setViewMode(viewMode);
onResize();
createObject({ type: 'cubo' });
commit();
updatePanel();
updateButtons();

renderer.setAnimationLoop(() => {
  orbit.update();
  updatePropCircle();
  updatePointSize();
  renderer.render(scene, camera);
});

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Para pruebas desde la consola
window.modelador = { scene, camera, objects, select, addPrimitive, setViewMode, undo, redo, setMode, focusView, edit, enterEdit, exitEdit, setElemMode };
