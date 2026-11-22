import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { NZ_PATH } from "@/lib/nz";

/*
 * "Mobilni tim u Sarajevu": jednostavan film od sjajnih 3D objekata (fazon remedy-agency.com).
 * Jedan laptop prolazi kroz 6 koraka, sve je deterministička funkcija skrola s (0..6):
 *
 *  0 Kvar          ekran pukne, dim
 *  1 Poziv         izroni telefon koji zvoni (talasi)
 *  2 Preuzimanje   mini mapa Sarajeva, auto vozi rutom do pribadače i pokupi laptop
 *  3 Dijagnostika  laptop se vrati, prsten skenira, traka napretka na ekranu
 *  4 Popravka      rastavljeni prikaz: dijelovi se razdvoje, nova baterija i RAM, pa se složi
 *  5 Povratak      ekran sa kvačicom, bedž i 5 zvjezdica
 */

export type FilmOptions = {
  canvas: HTMLCanvasElement;
  /** Koordinata scene, 0..6 (neprigušena; scena sama prigušuje). */
  getStage: () => number;
  /** Pomak kadra (udio širine/visine), čita se svaki frame: [x udesno, y naviše]. */
  offset?: (w: number, h: number) => [number, number];
};

const C = {
  amber: 0xffc300,
  navy: 0x00142d,
  navy7: 0x0a2a4d,
  blue: 0x0084ff,
  body: 0xe9edf3,
  white: 0xf7f9fc,
  green: 0x2fa36b,
  worn: 0x6f7886,
  smoke: 0x9aa6b8,
};

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** Smootherstep rampa x između a i b. */
const seg = (x: number, a: number, b: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * t * (t * (t * 6 - 15) + 10);
};
/** Iskoči sa malim prebačajem (0..~1.08..1). */
const pop = (x: number, a: number, b: number) => {
  const t = clamp((x - a) / (b - a));
  return t === 0 ? 0 : 1 + 2.2 * Math.pow(t - 1, 3) + 1.2 * Math.pow(t - 1, 2);
};
const damp = (a: number, b: number, k: number, dt: number) => a + (b - a) * (1 - Math.exp(-k * dt));
const tiny = (v: number) => Math.max(0.0001, v);

/* Kamera po koordinati scene: [s, pozicija, pogled] */
const KEYS: [number, [number, number, number], [number, number, number]][] = [
  [0, [0, 1.7, 8.8], [0, 0.85, 0]], // uvod
  [0.6, [-1.7, 1.9, 7.4], [0, 0.85, 0]], // kvar, bliže
  [1.6, [0.6, 2.0, 8.6], [-0.7, 1.0, 0]], // poziv, telefon lijevo
  [2.6, [0, 8.2, 11.2], [0, 0.1, 0.2]], // mapa odozgo
  [3.6, [0.3, 2.5, 8.4], [0, 0.95, 0]], // dijagnostika
  [4.6, [5.6, 5.0, 9.8], [0, 1.75, 0]], // rastavljeno, tri četvrtine
  [5.6, [0, 2.1, 10.4], [0.3, 1.5, 0]], // povratak, odmak
];

const W = 3.2;
const D = 2.2;
const BH = 0.16;
const LID_OPEN = -1.88;

export function mountFilmScene({ canvas, getStage, offset }: FilmOptions) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = env;
  scene.environmentIntensity = 0.85;

  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 200);
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(4, 8, 6);
  const rim = new THREE.DirectionalLight(0x9cc7ff, 0.8);
  rim.position.set(-6, 3, -4);
  scene.add(key, rim, new THREE.HemisphereLight(0xdceeff, 0x0a2a4d, 0.5));

  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => (disposables.push(x), x);
  const gloss = (color: number, extra: THREE.MeshPhysicalMaterialParameters = {}) =>
    keep(new THREE.MeshPhysicalMaterial({ color, roughness: 0.28, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08, ...extra }));
  const flat = (color: number, extra: THREE.MeshBasicMaterialParameters = {}) => keep(new THREE.MeshBasicMaterial({ color, toneMapped: false, ...extra }));
  const box = (w: number, h: number, d: number, r = 0.05, s = 4) => keep(new RoundedBoxGeometry(w, h, d, s, r));
  const mesh = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0) => {
    const o = new THREE.Mesh(g, m);
    o.position.set(x, y, z);
    return o;
  };

  // ---------------------------------------------------------------- ekran (canvas tekstura)
  const nz = new Path2D(NZ_PATH);
  const sc = document.createElement("canvas");
  sc.width = 1024;
  sc.height = 640;
  const g2 = sc.getContext("2d")!;
  const screenTex = keep(new THREE.CanvasTexture(sc));
  screenTex.colorSpace = THREE.SRGBColorSpace;
  screenTex.anisotropy = 4;
  let screenKey = "";

  function logo(x: number, y: number, size: number, color: string) {
    g2.save();
    g2.translate(x - size / 2, y - (size * 203) / 219 / 2);
    g2.scale(size / 219, size / 219);
    g2.fillStyle = color;
    g2.fill(nz);
    g2.restore();
  }
  function round(x: number, y: number, w: number, h: number, r: number) {
    g2.beginPath();
    g2.roundRect(x, y, w, h, r);
  }
  function drawScreen(mode: "logo" | "crack" | "off" | "scan" | "ok", k = 0) {
    const id = `${mode}:${Math.round(k * 50)}`;
    if (id === screenKey) return;
    screenKey = id;
    const w = sc.width;
    const h = sc.height;
    const bg = g2.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, mode === "crack" || mode === "off" ? "#050c18" : "#0a2a4d");
    bg.addColorStop(1, mode === "crack" || mode === "off" ? "#0b1628" : "#00142d");
    g2.fillStyle = bg;
    g2.fillRect(0, 0, w, h);
    if (mode === "logo") {
      logo(w / 2, h / 2 - 20, 210, "#ffc300");
    } else if (mode === "crack") {
      logo(w / 2, h / 2, 170, "rgba(255,195,0,0.12)");
      g2.strokeStyle = "rgba(235,242,252,0.9)";
      g2.lineCap = "round";
      const cx = w * 0.62;
      const cy = h * 0.42;
      const rays = [
        [-2.6, 520], [-1.9, 330], [-1.2, 420], [-0.5, 300], [0.2, 460], [0.9, 260], [1.6, 380], [2.4, 300], [3.0, 420],
      ];
      rays.forEach(([a, len], i) => {
        g2.lineWidth = i % 2 ? 4 : 6;
        g2.beginPath();
        g2.moveTo(cx, cy);
        let x = cx;
        let y = cy;
        for (let j = 1; j <= 4; j++) {
          const r = (len / 4) * j;
          const wob = Math.sin(i * 3.1 + j * 1.7) * 0.12;
          x = cx + Math.cos(a + wob) * r;
          y = cy + Math.sin(a + wob) * r;
          g2.lineTo(x, y);
        }
        g2.stroke();
      });
      g2.lineWidth = 3;
      [70, 130].forEach((r) => {
        g2.beginPath();
        for (let j = 0; j <= 12; j++) {
          const a = (j / 12) * Math.PI * 2;
          const rr = r + Math.sin(j * 2.3) * 14;
          const x = cx + Math.cos(a) * rr;
          const y = cy + Math.sin(a) * rr;
          if (j) g2.lineTo(x, y);
          else g2.moveTo(x, y);
        }
        g2.stroke();
      });
    } else if (mode === "scan") {
      logo(140, 120, 90, "#ffc300");
      g2.fillStyle = "#ffffff";
      g2.font = "600 54px system-ui, sans-serif";
      g2.fillText("Dijagnostika", 220, 140);
      const items = ["Ekran", "Baterija", "Disk", "Memorija"];
      items.forEach((t, i) => {
        const done = k > (i + 1) / (items.length + 1);
        const y = 240 + i * 74;
        g2.fillStyle = done ? "#2fa36b" : "rgba(255,255,255,0.14)";
        g2.beginPath();
        g2.arc(118, y - 16, 22, 0, Math.PI * 2);
        g2.fill();
        g2.fillStyle = done ? "#ffffff" : "rgba(255,255,255,0.45)";
        g2.font = "500 40px system-ui, sans-serif";
        g2.fillText(t, 162, y);
      });
      round(92, 556, 840, 26, 13);
      g2.fillStyle = "rgba(255,255,255,0.14)";
      g2.fill();
      if (k > 0.01) {
        round(92, 556, 840 * k, 26, 13);
        g2.fillStyle = "#ffc300";
        g2.fill();
      }
    } else if (mode === "ok") {
      g2.fillStyle = "#2fa36b";
      g2.beginPath();
      g2.arc(w / 2, h / 2 - 40, 130, 0, Math.PI * 2);
      g2.fill();
      g2.strokeStyle = "#ffffff";
      g2.lineWidth = 30;
      g2.lineCap = "round";
      g2.lineJoin = "round";
      g2.beginPath();
      g2.moveTo(w / 2 - 58, h / 2 - 40);
      g2.lineTo(w / 2 - 14, h / 2 + 4);
      g2.lineTo(w / 2 + 64, h / 2 - 86);
      g2.stroke();
      g2.fillStyle = "#ffffff";
      g2.font = "600 56px system-ui, sans-serif";
      g2.textAlign = "center";
      g2.fillText("Radi kao nov", w / 2, h - 90);
      g2.textAlign = "start";
    }
    screenTex.needsUpdate = true;
  }

  // ---------------------------------------------------------------- laptop
  const laptop = new THREE.Group();
  scene.add(laptop);
  const bodyMat = gloss(C.body, { roughness: 0.32 });
  const navyMat = gloss(C.navy7, { roughness: 0.4 });
  laptop.add(mesh(box(W, BH, D, 0.07), bodyMat, 0, BH / 2, 0));

  // unutrašnjost (skrivena u kućištu dok je laptop sklopljen)
  const batteryMat = gloss(C.worn, { roughness: 0.45 });
  const battery = mesh(box(1.7, 0.07, 0.72, 0.03), batteryMat, 0, 0.06, 0.55);
  const board = new THREE.Group();
  board.position.set(0, 0.07, -0.38);
  board.add(mesh(box(2.7, 0.035, 1.05, 0.02), gloss(C.blue, { roughness: 0.4 })));
  const ramMat = gloss(C.green, { roughness: 0.35 });
  const rams = [-0.12, 0.16].map((z) => {
    const r = mesh(box(0.56, 0.05, 0.16, 0.02), ramMat, 0.7, 0.045, z);
    board.add(r);
    return r;
  });
  board.add(mesh(box(0.6, 0.03, 0.32, 0.02), gloss(C.white), -0.75, 0.035, -0.05));
  board.add(mesh(keep(new THREE.CylinderGeometry(0.3, 0.3, 0.05, 40)), navyMat, -0.05, 0.04, 0.05));
  laptop.add(battery, board);

  // gornja ploča: tastatura i touchpad
  const deck = new THREE.Group();
  deck.position.y = BH;
  deck.add(mesh(box(W - 0.08, 0.03, D - 0.08, 0.04), gloss(C.body, { roughness: 0.3 }), 0, 0.012, 0));
  const keys = new THREE.InstancedMesh(box(0.19, 0.04, 0.19, 0.03, 2), navyMat, 13 * 5);
  const dummy = new THREE.Object3D();
  for (let r = 0; r < 5; r++)
    for (let c = 0; c < 13; c++) {
      dummy.position.set((c - 6) * 0.225, 0.035, -0.82 + r * 0.225);
      dummy.updateMatrix();
      keys.setMatrixAt(r * 13 + c, dummy.matrix);
    }
  deck.add(keys);
  deck.add(mesh(box(0.95, 0.012, 0.56, 0.04), gloss(0xdde3eb), 0, 0.03, 0.66));
  laptop.add(deck);

  // poklopac sa ekranom, šarka na zadnjoj ivici
  const lid = new THREE.Group();
  lid.position.set(0, BH, -D / 2 + 0.03);
  const LD = D - 0.04;
  lid.add(mesh(box(W, 0.08, LD, 0.06), bodyMat, 0, 0.04, LD / 2));
  const screen = mesh(keep(new THREE.PlaneGeometry(W - 0.26, LD - 0.28).rotateX(Math.PI / 2)), keep(new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false })), 0, -0.003, LD / 2);
  lid.add(screen);
  const lidLogo = mesh(
    keep(new THREE.ShapeGeometry(nzShape(), 12)).rotateX(-Math.PI / 2),
    flat(C.amber),
    0,
    0.083,
    LD / 2,
  );
  lid.add(lidLogo);
  laptop.add(lid);

  // meka sjena ispod
  const shadowTex = keep(radialTexture("rgba(0,8,20,0.55)"));
  const shadow = mesh(keep(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)), flat(0xffffff, { map: shadowTex, transparent: true, depthWrite: false }), 0, -0.02, 0);
  scene.add(shadow);

  // dim
  const SMOKE = 9;
  const smokeMat = gloss(C.smoke, { roughness: 0.9, clearcoat: 0, transparent: true, opacity: 0.85 });
  const smoke = new THREE.InstancedMesh(keep(new THREE.SphereGeometry(0.2, 20, 14)), smokeMat, SMOKE);
  smoke.frustumCulled = false;
  scene.add(smoke);

  // ---------------------------------------------------------------- telefon
  const phone = new THREE.Group();
  phone.add(mesh(box(0.98, 1.95, 0.13, 0.12), gloss(C.white)));
  const pc = document.createElement("canvas");
  pc.width = 256;
  pc.height = 512;
  {
    const p = pc.getContext("2d")!;
    const bg = p.createLinearGradient(0, 0, 0, 512);
    bg.addColorStop(0, "#0a2a4d");
    bg.addColorStop(1, "#00142d");
    p.fillStyle = bg;
    p.fillRect(0, 0, 256, 512);
    p.fillStyle = "#ffc300";
    p.beginPath();
    p.arc(128, 150, 62, 0, Math.PI * 2);
    p.fill();
    p.save();
    p.translate(128 - 40, 150 - 37);
    p.scale(80 / 219, 80 / 219);
    p.fillStyle = "#00142d";
    p.fill(nz);
    p.restore();
    p.fillStyle = "#ffffff";
    p.font = "600 26px system-ui, sans-serif";
    p.textAlign = "center";
    p.fillText("Nešo Računari", 128, 262);
    p.fillStyle = "rgba(255,255,255,0.6)";
    p.font = "400 20px system-ui, sans-serif";
    p.fillText("poziv…", 128, 294);
    p.fillStyle = "#2fa36b";
    p.beginPath();
    p.arc(128, 420, 36, 0, Math.PI * 2);
    p.fill();
  }
  const phoneTex = keep(new THREE.CanvasTexture(pc));
  phoneTex.colorSpace = THREE.SRGBColorSpace;
  phone.add(mesh(keep(new THREE.PlaneGeometry(0.86, 1.72)), keep(new THREE.MeshBasicMaterial({ map: phoneTex, toneMapped: false })), 0, 0, 0.068));
  const RINGS = 3;
  const ringMat = Array.from({ length: RINGS }, () => flat(C.amber, { transparent: true, depthWrite: false }));
  const ringGeo = keep(new THREE.TorusGeometry(0.62, 0.022, 10, 90));
  const rings = ringMat.map((m) => {
    const r = new THREE.Mesh(ringGeo, m);
    phone.add(r);
    return r;
  });
  scene.add(phone);

  // ---------------------------------------------------------------- mapa grada
  const city = new THREE.Group();
  scene.add(city);
  city.add(mesh(box(9.4, 0.3, 6.6, 0.14), gloss(0x163d6a, { roughness: 0.6 }), 0, -0.15, 0));
  const BX = 6;
  const BZ = 4;
  const blockData: { x: number; z: number; h: number; d: number }[] = [];
  const pinX = 1.5;
  const pinZ = 0;
  for (let i = 0; i < BX; i++)
    for (let j = 0; j < BZ; j++) {
      const x = -3.75 + i * 1.5;
      const z = -2.25 + j * 1.5;
      const h = 0.25 + Math.abs(Math.sin(i * 12.9 + j * 78.2)) * 0.75;
      blockData.push({ x, z, h, d: blockData.length * 0.012 });
    }
  const blocks = new THREE.InstancedMesh(box(1, 1, 1, 0.1, 3), gloss(0xffffff, { roughness: 0.5 }), blockData.length);
  blocks.frustumCulled = false;
  const tones = [0x1d4b7f, 0x2c5f97, 0x24558c, 0x3a73b3, 0x2c5f97];
  const col = new THREE.Color();
  blockData.forEach((_, k) => blocks.setColorAt(k, col.set(tones[k % tones.length])));
  city.add(blocks);
  // ruta po ulicama do pribadače
  const curve = new THREE.CatmullRomCurve3(
    [
      [-4.7, 1.5],
      [-2.0, 1.5],
      [-1.6, 1.42],
      [-1.5, 1.0],
      [-1.5, 0.4],
      [-1.42, 0.06],
      [-1.0, 0],
      [pinX - 0.55, 0],
    ].map(([x, z]) => new THREE.Vector3(x, 0.03, z)),
    false,
    "centripetal",
  );
  const ROUTE_SEG = 220;
  const route = mesh(keep(new THREE.TubeGeometry(curve, ROUTE_SEG, 0.055, 8, false)), flat(C.amber));
  city.add(route);
  const pin = new THREE.Group();
  pin.position.set(pinX, 0, pinZ);
  pin.add(mesh(keep(new THREE.SphereGeometry(0.3, 32, 20)), gloss(C.amber), 0, 1.15, 0));
  pin.add(mesh(keep(new THREE.ConeGeometry(0.22, 0.62, 32).rotateX(Math.PI)), gloss(C.amber), 0, 0.78, 0));
  pin.add(mesh(keep(new THREE.SphereGeometry(0.12, 20, 12)), gloss(C.white), 0, 1.15, 0.26));
  pin.add(mesh(keep(new THREE.CircleGeometry(0.34, 40).rotateX(-Math.PI / 2)), flat(C.amber, { transparent: true, opacity: 0.35, depthWrite: false }), 0, 0.02, 0));
  city.add(pin);
  // auto
  const car = new THREE.Group();
  const carBody = new THREE.Group();
  carBody.add(mesh(box(0.98, 0.3, 0.52, 0.1), gloss(C.white), 0, 0.27, 0));
  carBody.add(mesh(box(0.56, 0.24, 0.48, 0.09), gloss(C.navy7, { roughness: 0.15 }), -0.08, 0.5, 0));
  carBody.add(mesh(box(1.0, 0.06, 0.535, 0.02), gloss(C.amber), 0, 0.24, 0));
  const wheelGeo = keep(new THREE.CylinderGeometry(0.12, 0.12, 0.1, 24).rotateX(Math.PI / 2));
  [
    [-0.3, 0.26],
    [0.3, 0.26],
    [-0.3, -0.26],
    [0.3, -0.26],
  ].forEach(([x, z]) => carBody.add(mesh(wheelGeo, navyMat, x, 0.12, z)));
  car.add(carBody);
  car.scale.setScalar(1.15);
  city.add(car);

  // ---------------------------------------------------------------- skener (dijagnostika)
  const scanner = new THREE.Group();
  scanner.add(mesh(keep(new THREE.TorusGeometry(2.25, 0.02, 10, 160).rotateX(Math.PI / 2)), flat(C.amber)));
  scanner.add(mesh(keep(new THREE.TorusGeometry(2.25, 0.08, 10, 160).rotateX(Math.PI / 2)), flat(C.amber, { transparent: true, opacity: 0.2, depthWrite: false })));
  scanner.add(mesh(keep(new THREE.CircleGeometry(2.2, 64).rotateX(-Math.PI / 2)), flat(C.amber, { transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false })));
  const TICKS = 48;
  const ticks = new THREE.InstancedMesh(keep(new THREE.BoxGeometry(0.14, 0.018, 0.018)), flat(C.white), TICKS);
  ticks.frustumCulled = false;
  scanner.add(ticks);
  scene.add(scanner);

  // varnice (nova baterija)
  const SPARKS = 18;
  const sparks = new THREE.InstancedMesh(keep(new THREE.OctahedronGeometry(0.06)), flat(C.amber), SPARKS);
  sparks.frustumCulled = false;
  scene.add(sparks);

  // ---------------------------------------------------------------- kraj: bedž i zvjezdice
  const badge = new THREE.Group();
  badge.add(mesh(keep(new THREE.CylinderGeometry(0.46, 0.46, 0.14, 48).rotateX(Math.PI / 2)), gloss(C.green)));
  const tickA = mesh(box(0.13, 0.32, 0.08, 0.04), gloss(C.white), -0.1, -0.05, 0.08);
  tickA.rotation.z = 0.8;
  const tickB = mesh(box(0.13, 0.56, 0.08, 0.04), gloss(C.white), 0.1, 0.05, 0.08);
  tickB.rotation.z = -0.62;
  badge.add(tickA, tickB);
  scene.add(badge);
  const starGeo = keep(new THREE.ExtrudeGeometry(starShape(0.26, 0.11), { depth: 0.08, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.03, bevelSegments: 3 }));
  starGeo.center();
  const starMat = gloss(C.amber);
  const stars = Array.from({ length: 5 }, () => {
    const st = new THREE.Mesh(starGeo, starMat);
    scene.add(st);
    return st;
  });

  // ---------------------------------------------------------------- veličina i kadar
  let vw = 0;
  let vh = 0;
  let distMul = 1;
  let ox = NaN;
  let oy = NaN;
  function applyOffset() {
    if (!offset || !vw || !vh) return;
    const [fx, fy] = offset(vw, vh);
    const nx = Math.round(-fx * vw);
    const ny = Math.round(fy * vh);
    if (nx === ox && ny === oy) return;
    ox = nx;
    oy = ny;
    camera.setViewOffset(vw, vh, nx, ny, vw, vh);
    camera.updateProjectionMatrix();
  }
  function resize() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    // uži/uspravni ekrani trebaju više odmaka da kompozicija stane
    distMul = camera.aspect < 1.25 ? 1 + (1.25 - camera.aspect) * 1.25 : camera.aspect > 1.9 ? 1 + (camera.aspect - 1.9) * 0.25 : 1;
    vw = w;
    vh = h;
    ox = oy = NaN;
    camera.updateProjectionMatrix();
    applyOffset();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();
  let visible = true;
  const io = new IntersectionObserver(([e]) => (visible = e.isIntersecting));
  io.observe(canvas);

  // ---------------------------------------------------------------- film
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const camTgt = new THREE.Vector3();
  const tan = new THREE.Vector3();
  const cWorn = new THREE.Color(C.worn);
  const cNew = new THREE.Color(C.amber);
  let S = clamp(getStage(), 0, 6);
  let raf = 0;
  let last = performance.now();

  function frame(now: number) {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!visible || document.hidden) return;
    const t = now / 1000;
    const target = clamp(getStage(), 0, 6);
    S = Math.abs(target - S) > 1.5 ? target : damp(S, target, 6, dt);
    const s = S;
    const portrait = camera.aspect < 1;

    /* ---- laptop: položaj, veličina, poklopac ---- */
    const toMap = seg(s, 2.05, 2.45); // laptop odlazi na mapu
    const pickup = seg(s, 2.78, 2.92); // ulazi u auto
    const back = seg(s, 3.02, 3.4); // vraća se u centar
    const onMap = toMap * (1 - back);
    const side = seg(s, 1.0, 1.4) * (1 - seg(s, 1.8, 2.1)); // pomakne se udesno za telefon
    const sMap = lerp(1, 0.26, toMap);
    let lsc = onMap > 0.5 ? sMap * (1 - pickup) : 1;
    if (s >= 3.02) lsc = lerp(0.0001, 1, back);
    laptop.visible = lsc > 0.002;
    laptop.scale.setScalar(tiny(lsc));
    const bob = Math.sin(t * 0.9) * 0.06 * (1 - onMap);
    laptop.position.set(lerp(lerp(0, portrait ? 0.6 : 0.85, side), pinX, onMap), bob + seg(s, 5.05, 5.2) * (1 - seg(s, 5.2, 5.4)) * 0.3, lerp(0, pinZ, onMap));
    const hero = 1 - seg(s, 0, 0.5);
    laptop.rotation.set(0, lerp(Math.sin(t * 0.35) * 0.35 * hero - 0.18 * seg(s, 0, 0.5), 0.5, onMap) + Math.PI * 2 * seg(s, 5.05, 5.45), lerp(0, -0.05, seg(s, 0.2, 0.5)) * (1 - seg(s, 1.0, 1.3)));
    const close = seg(s, 2.0, 2.3) * (1 - seg(s, 3.25, 3.6));
    lid.rotation.x = lerp(LID_OPEN, -0.02, close);
    lidLogo.visible = close > 0.6;

    /* ---- rastavljeni prikaz (popravka) ---- */
    const ex = seg(s, 4.0, 4.4) * (1 - seg(s, 4.72, 5.0));
    battery.position.y = 0.06 + 0.55 * ex;
    board.position.y = 0.07 + 1.05 * ex;
    deck.position.y = BH + 1.6 * ex;
    lid.position.y = BH + 1.6 * ex;
    const swap = seg(s, 4.34, 4.52);
    batteryMat.color.copy(cWorn).lerp(cNew, swap);
    // drugi RAM modul je nov: nestane pa iskoči
    rams[1].scale.setScalar(tiny(s < 4.38 ? 1 : s < 4.44 ? 0 : pop(s, 4.44, 4.6)));

    /* ---- ekran ---- */
    if (s < 0.12) drawScreen("logo");
    else if (s < 0.32) drawScreen(Math.sin(t * 22) > 0 ? "crack" : "off");
    else if (s < 3.3) drawScreen("crack");
    else if (s < 5.05) drawScreen("scan", seg(s, 3.45, 3.95));
    else drawScreen("ok");

    /* ---- sjena ---- */
    shadow.visible = laptop.visible && onMap < 0.5;
    shadow.position.set(laptop.position.x, -0.02, laptop.position.z + 0.1);
    shadow.scale.set(5.2 * lsc, 1, 3.6 * lsc);

    /* ---- dim ---- */
    const smk = seg(s, 0.2, 0.5) * (1 - seg(s, 0.95, 1.25));
    smoke.visible = smk > 0.01;
    if (smoke.visible) {
      for (let i = 0; i < SMOKE; i++) {
        const cyc = (t * 0.28 + i / SMOKE) % 1;
        dummy.position.set(laptop.position.x + 0.5 + Math.sin(t * 0.8 + i * 1.9) * 0.25 + cyc * 0.3, 1.2 + cyc * 1.4, -0.4 + Math.cos(i * 2.7) * 0.25);
        dummy.scale.setScalar(tiny(smk * Math.sin(Math.PI * cyc) * (0.7 + (i % 3) * 0.25)));
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        smoke.setMatrixAt(i, dummy.matrix);
      }
      smoke.instanceMatrix.needsUpdate = true;
    }

    /* ---- telefon ---- */
    const ph = seg(s, 0.95, 1.3) * (1 - seg(s, 1.8, 2.05));
    phone.visible = ph > 0.002;
    if (phone.visible) {
      phone.position.set(portrait ? -1.3 : -1.75, lerp(-0.6, 1.3, ph) + Math.sin(t * 1.3) * 0.05, 0.9);
      phone.rotation.set(0, lerp(0.9, 0.32, ph) + Math.sin(t * 14) * 0.03 * ph, Math.sin(t * 18) * 0.04 * ph);
      phone.scale.setScalar(tiny(ph));
      const ring = seg(s, 1.1, 1.3) * (1 - seg(s, 1.7, 1.9));
      rings.forEach((r, i) => {
        const c = (t * 0.7 + i / RINGS) % 1;
        r.scale.setScalar(1 + c * 1.6);
        (r.material as THREE.MeshBasicMaterial).opacity = ring * (1 - c) * 0.9;
      });
    }

    /* ---- mapa grada ---- */
    const cityIn = seg(s, 1.9, 2.3);
    const cityOut = seg(s, 3.0, 3.35);
    const cv = cityIn * (1 - cityOut);
    city.visible = cv > 0.002;
    if (city.visible) {
      city.position.y = lerp(-1.2, 0, cityIn) - 1.2 * cityOut;
      city.scale.setScalar(tiny(lerp(0.85, 1, cityIn) * (1 - 0.15 * cityOut)));
      blockData.forEach((b, k) => {
        const gIn = seg(s, 1.95 + b.d, 2.25 + b.d);
        const gOut = 1 - seg(s, 3.0 + b.d * 0.5, 3.2 + b.d * 0.5);
        const h = tiny(b.h * gIn * gOut);
        dummy.position.set(b.x, h / 2, b.z);
        dummy.scale.set(1.05, h, 1.05);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        blocks.setMatrixAt(k, dummy.matrix);
      });
      blocks.instanceMatrix.needsUpdate = true;
      const drive = seg(s, 2.3, 2.78);
      route.geometry.setDrawRange(0, Math.floor(seg(s, 2.2, 2.7) * ROUTE_SEG) * 8 * 6);
      const leave = seg(s, 2.92, 3.15);
      const u = Math.max(0.0001, Math.min(0.9999, drive));
      curve.getPointAt(u, vA);
      curve.getTangentAt(u, tan);
      car.position.set(vA.x + leave * 2.5, 0, vA.z);
      car.rotation.y = Math.atan2(-tan.z, tan.x);
      car.visible = drive > 0.001;
      carBody.position.y = Math.abs(Math.sin(t * 14)) * 0.02 * (drive < 0.999 || leave > 0 ? 1 : 0);
      pin.scale.setScalar(tiny(pop(s, 2.15, 2.4) * (1 - seg(s, 2.85, 3.0))));
      pin.children[0].position.y = 1.15 + Math.sin(t * 3) * 0.06;
      pin.children[1].position.y = 0.78 + Math.sin(t * 3) * 0.06;
      pin.children[2].position.y = 1.15 + Math.sin(t * 3) * 0.06;
    }

    /* ---- skener ---- */
    const scan = seg(s, 3.35, 3.5) * (1 - seg(s, 3.92, 4.05));
    scanner.visible = scan > 0.002;
    if (scanner.visible) {
      const u = clamp((s - 3.38) / 0.55);
      scanner.position.set(0, 0.15 + 1.6 * (0.5 - 0.5 * Math.cos(u * Math.PI * 2)), 0);
      scanner.rotation.y = t * 0.4;
      scanner.scale.setScalar(tiny(scan));
      const tp = seg(s, 3.4, 3.9) * TICKS;
      for (let i = 0; i < TICKS; i++) {
        const a = (i / TICKS) * Math.PI * 2;
        const k = clamp(tp - i);
        const long = i % 6 === 0 ? 1.9 : 1;
        dummy.position.set(Math.cos(a) * 2.45, 0, Math.sin(a) * 2.45);
        dummy.rotation.set(0, -a, 0);
        dummy.scale.set(tiny(k * long), tiny(k), tiny(k));
        dummy.updateMatrix();
        ticks.setMatrixAt(i, dummy.matrix);
      }
      ticks.instanceMatrix.needsUpdate = true;
    }

    /* ---- varnice ---- */
    const sp = clamp((s - 4.34) / 0.3);
    sparks.visible = sp > 0 && sp < 1;
    if (sparks.visible) {
      battery.getWorldPosition(vB);
      for (let i = 0; i < SPARKS; i++) {
        const a = (i / SPARKS) * Math.PI * 2;
        const r = 0.4 + sp * 1.6;
        dummy.position.set(vB.x + Math.cos(a) * r, vB.y + Math.sin(i * 1.7) * 0.25 + sp * 0.4, vB.z + Math.sin(a) * r * 0.6);
        dummy.rotation.set(t * 3 + i, t * 2, 0);
        dummy.scale.setScalar(tiny(Math.sin(Math.PI * sp) * 1.4));
        dummy.updateMatrix();
        sparks.setMatrixAt(i, dummy.matrix);
      }
      sparks.instanceMatrix.needsUpdate = true;
    }

    /* ---- kraj ---- */
    const bd = pop(s, 5.15, 5.4);
    badge.visible = bd > 0.002;
    badge.position.set(2.05, 1.05 + Math.sin(t * 1.4) * 0.07, 1.0);
    badge.rotation.set(0, Math.sin(t * 0.9) * 0.35 - 0.3, 0);
    badge.scale.setScalar(tiny(bd));
    stars.forEach((st, i) => {
      const k = pop(s, 5.3 + i * 0.07, 5.55 + i * 0.07);
      st.visible = k > 0.002;
      st.position.set((i - 2) * 0.66, 2.9 + Math.abs(i - 2) * -0.1 + Math.sin(t * 1.6 + i) * 0.05, -0.5);
      st.rotation.set(0, Math.sin(t * 1.1 + i) * 0.4, Math.sin(t * 0.8 + i) * 0.1);
      st.scale.setScalar(tiny(k));
    });

    /* ---- kamera ---- */
    let i = 0;
    while (i < KEYS.length - 2 && s > KEYS[i + 1][0]) i++;
    const k0 = KEYS[i];
    const k1 = KEYS[i + 1];
    const u = seg(s, k0[0], k1[0]);
    camPos.fromArray(k0[1]).lerp(vA.fromArray(k1[1]), u);
    camTgt.fromArray(k0[2]).lerp(vB.fromArray(k1[2]), u);
    camPos.x += Math.sin(t * 0.21) * 0.1;
    camPos.y += Math.sin(t * 0.17) * 0.06;
    camera.position.copy(camTgt).add(vA.subVectors(camPos, camTgt).multiplyScalar(distMul));
    camera.lookAt(camTgt);
    applyOffset();
    renderer.render(scene, camera);
  }
  raf = requestAnimationFrame(frame);

  return {
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      disposables.forEach((d) => d.dispose());
      env.dispose();
      pmrem.dispose();
      renderer.dispose();
    },
  };
}

function nzShape() {
  // NZ znak kao THREE.Shape preko SVG putanje (pojednostavljeno: krugovi za krivulje nisu potrebni na ovoj veličini)
  const s = new THREE.Shape();
  const k = 0.55 / 219;
  const pts: [number, number][] = [
    [184.3, 0.9], [213.2, 61.3], [217.9, 93.0], [171.9, 93.1], [218.1, 120.3], [200.3, 202.9], [93.9, 136.8], [109.0, 202.9],
    [33.7, 202.9], [4.7, 142.5], [0.1, 110.8], [50.2, 110.7], [0.1, 81.6], [29.6, 1.4], [123.2, 63.1], [109.0, 0.9],
  ];
  pts.forEach(([x, y], i) => {
    const X = (x - 109.5) * k;
    const Y = -(y - 101.5) * k;
    if (i) s.lineTo(X, Y);
    else s.moveTo(X, Y);
  });
  return s;
}

function starShape(R: number, r: number) {
  const s = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r : R;
    const x = Math.cos(a) * rr;
    const y = Math.sin(a) * rr;
    if (i) s.lineTo(x, y);
    else s.moveTo(x, y);
  }
  return s;
}

function radialTexture(color: string) {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, color);
  gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
