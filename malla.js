// Malla propia del modelador: vértices + caras de cualquier número de lados
// (triángulos, cuadrados "quads" o polígonos). three.js solo entiende
// triángulos, así que aquí también está la conversión para dibujarla.
//
//   poly = { v: [[x, y, z], ...], f: [[i0, i1, i2, i3], ...] }
//
// Las caras van en sentido antihorario vistas desde fuera (normal hacia fuera).
// Z es "arriba", como en Blender.

import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Primitivas
// ---------------------------------------------------------------------------

export function makePoly(type, seg = 32) {
  switch (type) {
    case 'cubo': return cube();
    case 'plano': return plane();
    case 'cilindro': return cylinder(seg);
    case 'cono': return cone(seg);
    case 'esfera': return sphere(seg, Math.max(2, Math.round(seg / 2)));
  }
  throw new Error('Tipo desconocido: ' + type);
}

function cube() {
  const v = [];
  for (const z of [-0.5, 0.5]) {
    v.push([-0.5, -0.5, z], [0.5, -0.5, z], [0.5, 0.5, z], [-0.5, 0.5, z]);
  }
  const f = [
    [0, 3, 2, 1], // abajo
    [4, 5, 6, 7], // arriba
    [0, 1, 5, 4], // frente (-Y)
    [2, 3, 7, 6], // atrás (+Y)
    [1, 2, 6, 5], // derecha (+X)
    [3, 0, 4, 7], // izquierda (-X)
  ];
  return { v, f };
}

function plane() {
  return { v: [[-0.5, -0.5, 0], [0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0]], f: [[0, 1, 2, 3]] };
}

function ring(n, r, z) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([clean(r * Math.cos(a)), clean(r * Math.sin(a)), z]);
  }
  return out;
}
const clean = (x) => (Math.abs(x) < 1e-12 ? 0 : x);

function cylinder(n) {
  const v = [...ring(n, 0.5, -0.5), ...ring(n, 0.5, 0.5)];
  const f = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    f.push([i, j, n + j, n + i]);
  }
  f.push([...Array(n).keys()].reverse());            // tapa de abajo
  f.push([...Array(n).keys()].map((i) => n + i));    // tapa de arriba
  return { v, f };
}

function cone(n) {
  const v = [...ring(n, 0.5, -0.5), [0, 0, 0.5]];
  const f = [];
  for (let i = 0; i < n; i++) f.push([i, (i + 1) % n, n]);
  f.push([...Array(n).keys()].reverse());
  return { v, f };
}

function sphere(n, m) {
  const v = [[0, 0, 0.5]];
  for (let k = 1; k < m; k++) {
    const phi = (k / m) * Math.PI;
    v.push(...ring(n, 0.5 * Math.sin(phi), clean(0.5 * Math.cos(phi))));
  }
  const bottom = v.length;
  v.push([0, 0, -0.5]);
  const at = (k, i) => 1 + (k - 1) * n + (i % n); // anillo k (1..m-1)
  const f = [];
  for (let i = 0; i < n; i++) f.push([0, at(1, i), at(1, i + 1)]);
  for (let k = 1; k < m - 1; k++) {
    for (let i = 0; i < n; i++) f.push([at(k, i), at(k + 1, i), at(k + 1, i + 1), at(k, i + 1)]);
  }
  for (let i = 0; i < n; i++) f.push([bottom, at(m - 1, i + 1), at(m - 1, i)]);
  return { v, f };
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

export const edgeKey = (a, b) => (a < b ? a + '_' + b : b + '_' + a);

// Lista de aristas únicas: [[a, b], ...] y cuántas caras tocan cada una
export function edgesOf(poly) {
  const map = new Map();
  for (const face of poly.f) {
    for (let i = 0; i < face.length; i++) {
      const a = face[i], b = face[(i + 1) % face.length];
      const k = edgeKey(a, b);
      const e = map.get(k);
      if (e) e.faces++; else map.set(k, { a: Math.min(a, b), b: Math.max(a, b), faces: 1 });
    }
  }
  return map;
}

// ¿Tiene bordes abiertos? (como el plano)
export function isOpen(poly) {
  for (const e of edgesOf(poly).values()) if (e.faces < 2) return true;
  return false;
}

// Normal de una cara (método de Newell: sirve para caras de cualquier forma)
export function faceNormal(poly, face, out = new THREE.Vector3()) {
  out.set(0, 0, 0);
  for (let i = 0; i < face.length; i++) {
    const p = poly.v[face[i]], q = poly.v[face[(i + 1) % face.length]];
    out.x += (p[1] - q[1]) * (p[2] + q[2]);
    out.y += (p[2] - q[2]) * (p[0] + q[0]);
    out.z += (p[0] - q[0]) * (p[1] + q[1]);
  }
  return out; // sin normalizar: su largo es el doble del área
}

export function clonePoly(poly) {
  return { v: poly.v.map((p) => p.slice()), f: poly.f.map((f) => f.slice()) };
}

// ---------------------------------------------------------------------------
// Pasar a triángulos para three.js
// ---------------------------------------------------------------------------

// Parte una cara en triángulos. Funciona aunque la cara quede "doblada"
// hacia dentro (cóncava) después de mover vértices.
function triangulate(poly, face, n) {
  if (face.length === 3) return [[face[0], face[1], face[2]]];
  // Proyectamos la cara sobre su plano y usamos earcut (viene con three.js)
  const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
  const drop = az >= ax && az >= ay ? 2 : ax >= ay ? 0 : 1;
  const u = drop === 0 ? 1 : 0, w = drop === 2 ? 1 : 2;
  const pts = face.map((i) => new THREE.Vector2(poly.v[i][u], poly.v[i][w]));
  let tris;
  try { tris = THREE.ShapeUtils.triangulateShape(pts, []); } catch { tris = []; }
  if (tris.length !== face.length - 2) {
    tris = [];
    for (let i = 1; i < face.length - 1; i++) tris.push([0, i, i + 1]);
  }
  // Que cada triángulo mire hacia el mismo lado que la cara
  const out = [];
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (const [a, b, c] of tris) {
    const A = poly.v[face[a]], B = poly.v[face[b]], C = poly.v[face[c]];
    e1.set(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
    e2.set(C[0] - A[0], C[1] - A[1], C[2] - A[2]);
    const flip = e1.cross(e2).dot(n) < 0;
    out.push(flip ? [face[a], face[c], face[b]] : [face[a], face[b], face[c]]);
  }
  return out;
}

// Construye la geometría de three.js. Las aristas con un ángulo menor que
// smoothDeg se ven suaves (como el costado del cilindro) y las demás, marcadas.
// Devuelve también triFace: para cada triángulo, a qué cara pertenece.
export function buildGeometry(poly, smoothDeg = 30, geometry = null) {
  const cosLimit = Math.cos(THREE.MathUtils.degToRad(smoothDeg));
  const normals = poly.f.map((face) => faceNormal(poly, face));
  const units = normals.map((n) => (n.lengthSq() > 0 ? n.clone().normalize() : new THREE.Vector3(0, 0, 1)));

  // Caras que tocan cada vértice
  const around = poly.v.map(() => []);
  poly.f.forEach((face, fi) => face.forEach((vi) => around[vi].push(fi)));

  const pos = [], nor = [], triFace = [];
  const tmp = new THREE.Vector3();
  poly.f.forEach((face, fi) => {
    const nf = units[fi];
    // Normal de cada esquina: media de las caras vecinas que no están muy dobladas
    const corner = new Map();
    for (const vi of face) {
      tmp.set(0, 0, 0);
      for (const fj of around[vi]) if (units[fj].dot(nf) >= cosLimit) tmp.add(normals[fj]);
      if (tmp.lengthSq() === 0) tmp.copy(nf);
      corner.set(vi, tmp.clone().normalize());
    }
    for (const tri of triangulate(poly, face, units[fi])) {
      for (const vi of tri) {
        pos.push(...poly.v[vi]);
        const c = corner.get(vi);
        nor.push(c.x, c.y, c.z);
      }
      triFace.push(fi);
    }
  });

  const g = geometry || new THREE.BufferGeometry();
  const posAttr = g.getAttribute('position');
  if (posAttr && posAttr.array.length === pos.length) {
    posAttr.array.set(pos); posAttr.needsUpdate = true;
    const n = g.getAttribute('normal'); n.array.set(nor); n.needsUpdate = true;
  } else {
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  g.userData.triFace = triFace;
  return g;
}
