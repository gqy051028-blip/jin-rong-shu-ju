// Real-time 3D isometric cutaway "金融指挥大楼" (Three.js).
// Christmas skin (default, toggleable back to the original in one tap):
// snow roof/ground, garland string lights, big tree with a BTC topper,
// snowman, red carpet, Santa hats and falling snow live in a separate
// decoration layer, so the original building/data/characters stay intact.
// Dark navy night building, 3 glass floors, glowing data screens drawn from
// the live dashboard data, and the 7 scheduled-task characters walking
// around their rooms with floating speech-bubble labels (HTML overlay
// projected from 3D positions). Drag to rotate, pinch/wheel/buttons to zoom,
// floor focus animates the camera. Pauses when the tab is hidden and
// calms down under prefers-reduced-motion.

import { useEffect, useRef } from "react";
import * as THREE from "three";

export interface Crew3DInput {
  id: string;
  name: string;
  doing: string;
  next: string;
  color: string;
  floor: "4F" | "3F" | "2F" | "1F";
  expanded: boolean;
  dimmed: boolean;
  selected: boolean;
  follow: boolean;
  focusDesk: boolean;
}

export interface ScreenData {
  btcPrice: string;
  btcPct: string;
  btcUp: boolean;
  spark: number[];
  ethLine: string;
  fgLine: string;
  tiles: { symbol: string; pct: number | null; pctText: string }[];
  vaultLine: string;
  fedRate: string;
  fedLine: string;
  calendarLine: string;
  qqqLine: string;
  nextEventLine: string;
  tasksLine: string;
  sourceLine: string;
}

// Data screens redraw in place when ScreenData changes; day/night switches
// update lights/fog/themed materials in place. The scene is built once, so
// characters/camera never reset.
type DrawScreen = (g: CanvasRenderingContext2D, s: ScreenData) => void;
type RegisterTexture = (tex: THREE.CanvasTexture, draw: DrawScreen) => THREE.CanvasTexture;

interface Props {
  day: boolean;
  christmas: boolean;
  crew: Crew3DInput[];
  screen: ScreenData;
  floor: "all" | "4F" | "3F" | "2F" | "1F";
  zoom: number;
  onSelect: (id: string, mode?: "follow" | "desk") => void;
  onPatrolStatus?: (status: string | null) => void;
}

const FLOOR_BASE = { "1F": 0, "2F": 3.3, "3F": 6.6, "4F": 9.9 } as const;
const FLOOR_CENTER_Y = { all: 6.05, "1F": 1.6, "2F": 4.9, "3F": 8.2, "4F": 11.5 } as const;

// Walk areas per character (x range, z range on their floor), keyed by name.
const WALK: Record<string, { x: [number, number]; z: [number, number]; speed: number }> = {
  gqy: { x: [-3.6, 3.8], z: [0.25, 1.4], speed: 0.5 },
  性感女秘书: { x: [-0.6, 4.9], z: [0.25, 1.35], speed: 0.62 },
  晨间简报: { x: [-4.9, -2.4], z: [-0.4, 1.5], speed: 0.55 },
  "BTC 利多利空": { x: [0.6, 4.6], z: [0.3, 1.45], speed: 0.6 },
  美股跟踪: { x: [-5.5, -3.4], z: [0.4, 1.45], speed: 0.65 },
  快速检查: { x: [-1.5, 0.1], z: [0.6, 1.5], speed: 1.05 },
  财库公司: { x: [3.7, 5.5], z: [0.2, 1.4], speed: 0.5 },
  特朗普: { x: [-5.2, -2.9], z: [0.25, 1.3], speed: 0.55 },
  马斯克: { x: [0.1, 2.5], z: [0.45, 1.4], speed: 0.7 },
  孙宇晨: { x: [2.2, 4.9], z: [-0.35, 0.3], speed: 0.55 },
};

// Roof sign follows Beijing time, like every other clock in the space
// (task schedule, calendar), so it never disagrees with them.
function shiftLabel(now = new Date()): string {
  const h = Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", hourCycle: "h23" }).format(now),
  );
  if (h >= 5 && h < 9) return "晨间盯盘中";
  if (h >= 9 && h < 18) return "白班盯盘中";
  return "夜班盯盘中";
}

// Christmas board greeting follows the Beijing date: 平安夜 on Dec 24,
// 圣诞快乐 on Dec 25 and any other date the 圣诞版 skin is shown.
function xmasGreeting(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);
  return month === 12 && day === 24 ? "平安夜快乐" : "圣诞快乐";
}

function beijingClock(now = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(now);
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  if (g) draw(g);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// ---------- text auto-fit: shrink + wrap so screen text never truncates ----------
// Wrap to maxWidth, breaking CJK per character and Latin at spaces when possible.
function wrapText(g: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const rows: string[] = [];
  let line = "";
  for (const ch of text) {
    if (line && g.measureText(line + ch).width > maxWidth) {
      if ("，。·：；、）】%".includes(ch)) { line += ch; continue; }
      rows.push(line.trimEnd());
      line = ch === " " ? "" : ch;
    } else {
      line += ch;
    }
  }
  if (line.trim()) rows.push(line.trimEnd());
  return rows.length ? rows : [text];
}

interface FitOpts { size: number; weight?: number; maxLines?: number; minSize?: number }

// Draw text starting at baseline y, shrinking the font until the wrapped
// rows fit maxLines (default 2). Returns the y baseline after the last row.
function fitText(
  g: CanvasRenderingContext2D, text: string, x: number, y: number,
  maxWidth: number, opts: FitOpts,
): number {
  const weight = opts.weight ?? 600;
  const maxLines = opts.maxLines ?? 2;
  const minSize = opts.minSize ?? Math.max(13, Math.round(opts.size * 0.55));
  let size = opts.size;
  let rows: string[] = [text];
  for (; size >= minSize; size -= 1) {
    g.font = `${weight} ${size}px sans-serif`;
    rows = wrapText(g, text, maxWidth);
    if (rows.length <= maxLines) break;
  }
  g.font = `${weight} ${size}px sans-serif`;
  const lineHeight = Math.round(size * 1.32);
  rows.slice(0, maxLines).forEach((row, i) => g.fillText(row, x, y + i * lineHeight));
  return y + Math.min(rows.length, maxLines) * lineHeight;
}

// Single line that shrinks until it fits maxWidth (respects g.textAlign).
function fitLine(
  g: CanvasRenderingContext2D, text: string, x: number, y: number,
  maxWidth: number, opts: FitOpts,
): void {
  const weight = opts.weight ?? 600;
  const minSize = opts.minSize ?? Math.max(12, Math.round(opts.size * 0.5));
  let size = opts.size;
  for (; size > minSize; size -= 1) {
    g.font = `${weight} ${size}px sans-serif`;
    if (g.measureText(text).width <= maxWidth) break;
  }
  g.font = `${weight} ${size}px sans-serif`;
  g.fillText(text, x, y);
}

function screenPlane(w: number, h: number, tex: THREE.Texture): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  );
  return mesh;
}

// Module-level caches shared by every box() in the scene. The scene
// cleanup disposes their contents AND clears both maps, so a remount
// (incl. StrictMode double-mount) never reuses disposed resources.
const boxGeoCache = new Map<string, THREE.BoxGeometry>();
const boxMatCache = new Map<string, THREE.MeshStandardMaterial>();
function box(
  w: number, h: number, d: number, color: number,
  opts: { rough?: number; metal?: number; emissive?: number; emissiveIntensity?: number } = {},
): THREE.Mesh {
  const geoKey = `${w}|${h}|${d}`;
  let geo = boxGeoCache.get(geoKey);
  if (!geo) { geo = new THREE.BoxGeometry(w, h, d); boxGeoCache.set(geoKey, geo); }
  const matKey = `${color}|${opts.rough ?? 0.75}|${opts.metal ?? 0.05}|${opts.emissive ?? ""}|${opts.emissiveIntensity ?? ""}`;
  let mat = boxMatCache.get(matKey);
  if (!mat) {
    mat = new THREE.MeshStandardMaterial({
      color,
      roughness: opts.rough ?? 0.75,
      metalness: opts.metal ?? 0.05,
      ...(opts.emissive != null
        ? { emissive: opts.emissive, emissiveIntensity: opts.emissiveIntensity ?? 1 }
        : {}),
    });
    boxMatCache.set(matKey, mat);
  }
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function place<T extends THREE.Object3D>(obj: T, x: number, y: number, z: number): T {
  obj.position.set(x, y, z);
  return obj;
}

// ---------- furniture ----------
function makeDesk(monitorTex?: THREE.Texture): THREE.Group {
  const grp = new THREE.Group();
  grp.add(place(box(1.5, 0.08, 0.62, 0x274a7d), 0, 0.62, 0));
  grp.add(place(box(0.08, 0.62, 0.55, 0x1b3560), -0.66, 0.31, 0));
  grp.add(place(box(0.08, 0.62, 0.55, 0x1b3560), 0.66, 0.31, 0));
  const monTex = monitorTex ?? canvasTexture(256, 160, (g) => {
    g.fillStyle = "#071426";
    g.fillRect(0, 0, 256, 160);
    g.strokeStyle = "#2ebd85";
    g.lineWidth = 5;
    g.beginPath();
    [120, 92, 104, 60, 74, 38].forEach((y, i) => {
      const x = 16 + i * 45;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    });
    g.stroke();
    g.fillStyle = "rgba(147,167,201,0.8)";
    for (let i = 0; i < 4; i++) g.fillRect(16, 14 + i * 16, 70 - i * 10, 7);
  });
  // bezel BEHIND the content plane (camera looks from +z): content on front face
  grp.add(place(box(0.98, 0.64, 0.04, 0x0d1a33), 0, 1.0, -0.27));
  grp.add(place(box(0.1, 0.34, 0.05, 0x1b3560), 0, 0.72, -0.24));
  const mon = screenPlane(0.9, 0.56, monTex);
  place(mon, 0, 1.0, -0.19);
  grp.add(mon);
  return grp;
}

// Only the boss floor keeps a lamp (user request); all other plants/lamps removed.
function makeLamp(): THREE.Group {
  const grp = new THREE.Group();
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.025, 0.025, 1.15, 8),
    new THREE.MeshStandardMaterial({ color: 0x3d6db3, roughness: 0.4, metalness: 0.6 }),
  );
  pole.position.y = 0.58;
  grp.add(pole);
  const shade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.13, 0.2, 0.26, 14, 1, true),
    new THREE.MeshStandardMaterial({
      color: 0xffd98a, emissive: 0xffbe55, emissiveIntensity: 1.6, side: THREE.DoubleSide,
    }),
  );
  shade.position.y = 1.22;
  grp.add(shade);
  return grp;
}

function makeSofa(): THREE.Group {
  const grp = new THREE.Group();
  grp.add(place(box(1.7, 0.42, 0.72, 0x2f5796), 0, 0.32, 0));
  grp.add(place(box(1.7, 0.62, 0.2, 0x274a7d), 0, 0.62, -0.28));
  grp.add(place(box(0.24, 0.55, 0.72, 0x274a7d), -0.82, 0.48, 0));
  grp.add(place(box(0.24, 0.55, 0.72, 0x274a7d), 0.82, 0.48, 0));
  return grp;
}

// ---------- personal workstations ----------
const WORKSTATIONS: Record<string, { x: number; z: number }> = {
  gqy: { x: -3.95, z: -0.75 },
  性感女秘书: { x: 6.15, z: -0.55 },
  晨间简报: { x: -5.35, z: -1.0 },
  特朗普: { x: -3.1, z: -1.0 },
  "BTC 利多利空": { x: 5.0, z: 0.7 },
  美股跟踪: { x: -5.8, z: 0.95 },
  快速检查: { x: -2.35, z: 0.95 },
  马斯克: { x: 1.35, z: 0.95 },
  财库公司: { x: 5.3, z: 0.95 },
  孙宇晨: { x: 5.45, z: -1.05 },
};

function drawMonitor(g: CanvasRenderingContext2D, name: string, color: string, s: ScreenData): void {
    g.fillStyle = "#0b2148";
    g.fillRect(0, 0, 320, 200);
    g.fillStyle = color;
    g.fillRect(0, 0, 320, 42);
    g.fillStyle = "#ffffff";
    fitLine(g, name === "gqy" ? "gqy · 老板" : name, 14, 31, 292, { size: 27, weight: 800 });
    g.fillStyle = "#cfe2ff";
    const lines: Record<string, string[]> = {
      晨间简报: ["晨报要点整理中", s.ethLine, s.fgLine],
      特朗普: ["发言动态监测", "演讲 / 社交媒体", "重要发言立刻报"],
      "BTC 利多利空": [`BTC ${s.btcPrice}`, s.btcPct, "利多 / 利空分开记"],
      美股跟踪: ["七姐妹 + 自选", ...s.tiles.slice(0, 2).map((t) => `${t.symbol} ${t.pctText}`)],
      快速检查: ["全楼快速扫描", "BTC · 美股 · 发言", "重大消息立刻喊"],
      马斯克: ["X 发言监测", "特斯拉 / SpaceX", "重要帖子立刻报"],
      财库公司: ["财库金库", s.vaultLine, "买卖披露盯紧"],
      孙宇晨: ["采访动态监测", "博主 / 播客采访", "BTC 未来看法"],
      gqy: ["今日总览", s.qqqLine, s.nextEventLine],
      性感女秘书: ["茶水服务", "给老板倒茶", "陪老板办公"],
    };
    // Body: pick the largest font where every line wraps within the screen
    // (max 4 rows total above the mini chart), so nothing is ever cut off.
    const body = lines[name] ?? ["盯盘中"];
    let bodySize = 15;
    let wrapped: string[][] = body.map((l) => [l]);
    for (const size of [23, 21, 19, 17, 15, 13]) {
      g.font = `600 ${size}px sans-serif`;
      const rows = body.map((l) => wrapText(g, l, 292));
      if (rows.reduce((n, r) => n + r.length, 0) <= 4) { bodySize = size; wrapped = rows; break; }
      bodySize = size; wrapped = rows;
    }
    g.font = `600 ${bodySize}px sans-serif`;
    let y = 76;
    for (const rows of wrapped) {
      for (const row of rows) {
        if (y > 158) break;
        g.fillText(row, 14, y);
        y += Math.round(bodySize * 1.32);
      }
    }
    // mini chart
    g.strokeStyle = "#2ebd85";
    g.lineWidth = 4;
    g.beginPath();
    const pts = name === "BTC 利多利空" && s.spark.length > 1
      ? s.spark
      : [3, 5, 4, 7, 6, 9, 8];
    const min = Math.min(...pts);
    const max = Math.max(...pts);
    pts.forEach((v, i) => {
      const x = 16 + (i / (pts.length - 1)) * 288;
      const y = 188 - ((v - min) / (max - min || 1)) * 26;
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    });
    g.stroke();
}

function monitorTexture(name: string, color: string, s: ScreenData): THREE.CanvasTexture {
  return canvasTexture(320, 200, (g) => drawMonitor(g, name, color, s));
}

function makeWorkstation(name: string, color: string, s: ScreenData, register?: RegisterTexture): THREE.Group {
  const grp = new THREE.Group();
  const monTex = monitorTexture(name, color, s);
  register?.(monTex, (g, ss) => drawMonitor(g, name, color, ss));
  const desk = makeDesk(monTex);
  desk.traverse((o) => { o.userData.monitorOf = name; });
  grp.add(desk);
  // exactly one monitor per workstation (no duplicate/overlapping screens)
  // chair (seat is where the character sits, z +0.55)
  const chair = new THREE.Group();
  chair.add(place(box(0.5, 0.09, 0.48, 0x274a7d), 0, 0.46, 0));
  chair.add(place(box(0.4, 0.4, 0.08, 0x1b3560), 0, 0.68, 0.34));
  const post = new THREE.Mesh(
    new THREE.CylinderGeometry(0.04, 0.04, 0.44, 8),
    new THREE.MeshStandardMaterial({ color: 0x3d6db3, metalness: 0.6, roughness: 0.4 }),
  );
  post.position.y = 0.22;
  chair.add(post);
  chair.add(place(box(0.56, 0.05, 0.56, 0x1b3560), 0, 0.03, 0));
  place(chair, 0, 0, 0.8);
  grp.add(chair);
  // nameplate on the desk front edge
  const plateTex = canvasTexture(320, 80, (g) => {
    g.fillStyle = "#0d1a33";
    g.fillRect(0, 0, 320, 80);
    g.strokeStyle = color;
    g.lineWidth = 5;
    g.strokeRect(3, 3, 314, 74);
    g.fillStyle = "#ffffff";
    g.textAlign = "center";
    fitLine(g, name, 160, 55, 292, { size: 40, weight: 700 });
  });
  const plate = screenPlane(0.66, 0.165, plateTex);
  place(plate, 0, 0.52, 0.34);
  plate.rotation.x = -0.35;
  grp.add(plate);
  // personal touches: mug + tiny plant / coin / rocket
  const mug = new THREE.Mesh(
    new THREE.CylinderGeometry(0.06, 0.05, 0.11, 12),
    new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.5 }),
  );
  mug.position.set(-0.55, 0.72, 0.12);
  mug.castShadow = false;
  grp.add(mug);
  if (name === "财库公司") {
    const coin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.11, 0.035, 20),
      new THREE.MeshStandardMaterial({ color: 0xf0b90b, metalness: 0.8, roughness: 0.3 }),
    );
    coin.position.set(0.52, 0.68, 0.14);
    grp.add(coin);
  } else if (name === "马斯克") {
    const rocket = new THREE.Mesh(
      new THREE.ConeGeometry(0.07, 0.3, 12),
      new THREE.MeshStandardMaterial({ color: 0xeaf1ff, roughness: 0.35, metalness: 0.4 }),
    );
    rocket.position.set(0.55, 0.82, 0.1);
    rocket.castShadow = false;
    grp.add(rocket);
  }
  return grp;
}

// ---------- character ----------
interface CharRig {
  group: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  head: THREE.Group;
  body: THREE.Group;
  trayGroup: THREE.Group | null;
}

function makeCharacter(colorCss: string, name = ""): CharRig {
  const color = new THREE.Color(colorCss);
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);

  const legMat = new THREE.MeshStandardMaterial({
    color: name === "性感女秘书" ? 0x2a1a22 : 0x1b2c4d, roughness: name === "性感女秘书" ? 0.45 : 0.85,
  });
  const mkLeg = (x: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.36, 0);
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.2, 4, 10), legMat);
    leg.position.y = -0.17;
    leg.castShadow = false;
    pivot.add(leg);
    const shoe = box(0.15, 0.07, 0.24, name === "性感女秘书" ? 0xd92d20 : 0xeaf1ff);
    if (name === "性感女秘书") {
      const heel = box(0.05, 0.12, 0.05, 0xd92d20);
      heel.position.set(0, -0.4, -0.06);
      pivot.add(heel);
    }
    shoe.position.set(0, -0.33, 0.04);
    pivot.add(shoe);
    body.add(pivot);
    return pivot;
  };
  const legL = mkLeg(-0.11);
  const legR = mkLeg(0.11);

  const torsoColor = name === "保安" ? new THREE.Color(0x1d3a6e)
    : name === "特朗普" ? new THREE.Color(0x1e3a6e)
    : name === "马斯克" ? new THREE.Color(0x14181f)
    : name === "gqy" ? new THREE.Color(0x232c3d) : color;
  const torso = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.21, 0.3, 6, 14),
    new THREE.MeshStandardMaterial({ color: torsoColor, roughness: 0.65 }),
  );
  torso.position.y = 0.62;
  torso.castShadow = true;
  body.add(torso);
  if (name === "特朗普") {
    const shirt = box(0.2, 0.34, 0.05, 0xffffff);
    shirt.position.set(0, 0.68, 0.22);
    body.add(shirt);
    const tie = box(0.09, 0.42, 0.05, 0xd92d20, { emissive: 0xd92d20, emissiveIntensity: 0.25 });
    tie.position.set(0, 0.6, 0.26);
    body.add(tie);
  }
  if (name === "性感女秘书") {
    const skirt = new THREE.Mesh(
      new THREE.ConeGeometry(0.26, 0.36, 16),
      new THREE.MeshStandardMaterial({ color: 0x8e2a4d, roughness: 0.7 }),
    );
    skirt.position.y = 0.47;
    skirt.castShadow = false;
    body.add(skirt);
  }
  if (name === "gqy") {
    const shirt = box(0.18, 0.32, 0.05, 0xeaf1ff);
    shirt.position.set(0, 0.68, 0.22);
    body.add(shirt);
    const pocket = box(0.11, 0.07, 0.05, 0xff8a2a, { emissive: 0xff8a2a, emissiveIntensity: 0.5 });
    pocket.position.set(-0.15, 0.8, 0.22);
    body.add(pocket);
  }
  if (name === "马斯克") {
    const logo = box(0.16, 0.16, 0.04, 0xeaf1ff, { emissive: 0x9fc2ff, emissiveIntensity: 0.5 });
    logo.position.set(0, 0.72, 0.23);
    logo.rotation.z = Math.PI / 4;
    body.add(logo);
  }

  const armMat = new THREE.MeshStandardMaterial({ color, roughness: 0.65 });
  const mkArm = (x: number) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.8, 0);
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.24, 4, 10), armMat);
    arm.position.y = -0.18;
    arm.castShadow = false;
    pivot.add(arm);
    const hand = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xffd9b8, roughness: 0.7 }),
    );
    hand.position.y = -0.36;
    pivot.add(hand);
    pivot.rotation.z = x < 0 ? 0.18 : -0.18;
    body.add(pivot);
    return pivot;
  };
  let trayGroup: THREE.Group | null = null;
  const armL = mkArm(-0.3);
  const armR = mkArm(0.3);

  const head = new THREE.Group();
  head.position.y = 1.08;
  const skull = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 20, 16),
    new THREE.MeshStandardMaterial({ color: 0xffd9b8, roughness: 0.65 }),
  );
  skull.castShadow = true;
  head.add(skull);
  const hair = new THREE.Mesh(
    new THREE.SphereGeometry(0.23, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.52),
    new THREE.MeshStandardMaterial({ color: name === "特朗普" ? 0xf2c14e : name === "性感女秘书" ? 0x3a2318 : 0x2a2118, roughness: 0.9 }),
  );
  hair.position.set(0, 0.035, -0.02);
  hair.rotation.x = -0.25;
  head.add(hair);
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0x1a1408 });
  [-0.085, 0.085].forEach((x) => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.026, 8, 8), eyeMat);
    eye.position.set(x, 0.01, 0.215);
    head.add(eye);
  });
  const cheekMat = new THREE.MeshBasicMaterial({ color: 0xffa08a, transparent: true, opacity: 0.75 });
  [-0.14, 0.14].forEach((x) => {
    const cheek = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), cheekMat);
    cheek.position.set(x, -0.07, 0.19);
    cheek.scale.z = 0.4;
    head.add(cheek);
  });
  if (name === "保安") {
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.25, 0.26, 0.13, 16),
      new THREE.MeshStandardMaterial({ color: 0x14294d, roughness: 0.7 }),
    );
    cap.position.y = 0.17;
    head.add(cap);
    const brim = box(0.34, 0.035, 0.2, 0x0d1a33);
    brim.position.set(0, 0.11, 0.26);
    head.add(brim);
    const badge = box(0.09, 0.09, 0.04, 0xf0b90b, { emissive: 0xf0b90b, emissiveIntensity: 0.6 });
    badge.position.set(0.13, 0.74, 0.23);
    body.add(badge);
    const belt = box(0.42, 0.09, 0.42, 0x0d1a33);
    belt.position.y = 0.4;
    body.add(belt);
  }
  if (name === "性感女秘书") {
    const longHair = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.125, 0.24, 4, 10),
      new THREE.MeshStandardMaterial({ color: 0x6b4026, roughness: 0.9 }),
    );
    longHair.position.set(0, -0.18, -0.21);
    head.add(longHair);
    // tea tray with cup in right hand (hidden while seated at desk)
    trayGroup = new THREE.Group();
    armR.add(trayGroup);
    const tray = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.16, 0.025, 18),
      new THREE.MeshStandardMaterial({ color: 0xc9a24d, metalness: 0.7, roughness: 0.35 }),
    );
    tray.position.set(0.04, -0.38, 0.12);
    trayGroup.add(tray);
    const cup = new THREE.Mesh(
      new THREE.CylinderGeometry(0.055, 0.045, 0.09, 12),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 }),
    );
    cup.position.set(0.09, -0.32, 0.12);
    trayGroup.add(cup);
    const teapot = new THREE.Mesh(
      new THREE.SphereGeometry(0.075, 12, 10),
      new THREE.MeshStandardMaterial({ color: 0x2ebd85, roughness: 0.4 }),
    );
    teapot.position.set(-0.05, -0.31, 0.12);
    trayGroup.add(teapot);
  }
  body.add(head);
  return { group, legL, legR, armL, armR, head, body, trayGroup };
}


// ---------- Christmas decoration builders (toggleable layer) ----------
const SNOW = 0xf4f8fc;
const PINE = 0x1e5c3a;
const PINE_DARK = 0x17452c;

function makeSantaHat(): THREE.Group {
  const hat = new THREE.Group();
  const brim = new THREE.Mesh(
    new THREE.CylinderGeometry(0.24, 0.25, 0.09, 16),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 }),
  );
  brim.position.y = 0.14;
  hat.add(brim);
  const cone = new THREE.Mesh(
    new THREE.ConeGeometry(0.21, 0.38, 16),
    new THREE.MeshStandardMaterial({ color: 0xc0392b, roughness: 0.75 }),
  );
  cone.position.set(0.05, 0.34, 0);
  cone.rotation.z = -0.38;
  cone.castShadow = false;
  hat.add(cone);
  const pom = new THREE.Mesh(
    new THREE.SphereGeometry(0.075, 10, 8),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 }),
  );
  pom.position.set(0.2, 0.47, 0);
  hat.add(pom);
  hat.rotation.z = 0.1;
  return hat;
}

// Layered pine with snow-dusted tiers; optional ornaments for the big tree.
function makePine(height: number, ornaments = false): THREE.Group {
  const tree = new THREE.Group();
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(height * 0.045, height * 0.06, height * 0.16, 10),
    new THREE.MeshStandardMaterial({ color: 0x5a3d24, roughness: 0.9 }),
  );
  trunk.position.y = height * 0.08;
  tree.add(trunk);
  const tiers = 4;
  const ornColors = [0xd92d20, 0xf0b90b, 0x4f8ff7, 0xff7aa8, 0xffd27a];
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers;
    const r = height * 0.34 * (1 - t * 0.62);
    const tierH = height * 0.34;
    const y = height * 0.14 + i * height * 0.2;
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(r, tierH, 18),
      new THREE.MeshStandardMaterial({ color: i % 2 ? PINE : PINE_DARK, roughness: 0.95 }),
    );
    cone.position.y = y + tierH / 2;
    cone.castShadow = true;
    tree.add(cone);
    // snow resting on the upper part of each tier
    const snowCap = new THREE.Mesh(
      new THREE.ConeGeometry(r * 0.62, tierH * 0.55, 18),
      new THREE.MeshStandardMaterial({ color: SNOW, roughness: 0.95 }),
    );
    snowCap.position.y = y + tierH * 0.72;
    snowCap.castShadow = false;
    tree.add(snowCap);
    if (ornaments) {
      const n = 9 - i;
      for (let j = 0; j < n; j++) {
        const a = (j / n) * Math.PI * 2 + i * 0.7;
        const rr = r * 0.88;
        const orn = new THREE.Mesh(
          new THREE.SphereGeometry(height * 0.028, 10, 8),
          new THREE.MeshStandardMaterial({
            color: ornColors[(i * 3 + j) % ornColors.length],
            roughness: 0.3, metalness: 0.5,
            emissive: ornColors[(i * 3 + j) % ornColors.length], emissiveIntensity: 0.35,
          }),
        );
        orn.position.set(Math.cos(a) * rr, y + tierH * 0.22, Math.sin(a) * rr);
        orn.castShadow = false;
        tree.add(orn);
      }
    }
  }
  return tree;
}

function makeGift(size: number, color: number, ribbon: number): THREE.Group {
  const gift = new THREE.Group();
  gift.add(place(box(size, size * 0.72, size, color, { rough: 0.55 }), 0, size * 0.36, 0));
  gift.add(place(box(size * 1.04, size * 0.16, size * 1.04, color, { rough: 0.5 }), 0, size * 0.78, 0));
  const rib = { emissive: ribbon, emissiveIntensity: 0.25, rough: 0.4 };
  gift.add(place(box(size * 0.2, size * 0.9, size * 1.06, ribbon, rib), 0, size * 0.45, 0));
  gift.add(place(box(size * 1.06, size * 0.9, size * 0.2, ribbon, rib), 0, size * 0.45, 0));
  const bow = new THREE.Mesh(
    new THREE.SphereGeometry(size * 0.14, 10, 8),
    new THREE.MeshStandardMaterial({ color: ribbon, roughness: 0.45 }),
  );
  bow.position.y = size * 0.92;
  bow.scale.y = 0.6;
  gift.add(bow);
  return gift;
}

function makeSnowman(): THREE.Group {
  const man = new THREE.Group();
  const snowMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 });
  [[0.52, 0.46], [0.38, 1.18], [0.27, 1.72]].forEach(([r = 0.4, y = 0]) => {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 16), snowMat);
    ball.position.y = y;
    ball.castShadow = true;
    man.add(ball);
  });
  const coal = new THREE.MeshBasicMaterial({ color: 0x14181f });
  [-0.09, 0.09].forEach((x) => {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.032, 8, 8), coal);
    eye.position.set(x, 1.8, 0.25);
    man.add(eye);
  });
  [1.32, 1.14].forEach((y) => {
    const btn = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), coal);
    btn.position.set(0, y, 0.36);
    man.add(btn);
  });
  const nose = new THREE.Mesh(
    new THREE.ConeGeometry(0.055, 0.34, 10),
    new THREE.MeshStandardMaterial({ color: 0xf07d1a, roughness: 0.7 }),
  );
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, 1.71, 0.38);
  man.add(nose);
  // red scarf: ring + hanging tail
  const scarfMat = new THREE.MeshStandardMaterial({ color: 0xc0392b, roughness: 0.85 });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.09, 10, 20), scarfMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 1.47;
  man.add(ring);
  man.add(place(box(0.17, 0.52, 0.06, 0xc0392b, { rough: 0.85 }), 0.16, 1.18, 0.34));
  // stick arms
  [-1, 1].forEach((side) => {
    const arm = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.035, 0.85, 8),
      new THREE.MeshStandardMaterial({ color: 0x5a3d24, roughness: 0.95 }),
    );
    arm.position.set(side * 0.55, 1.32, 0);
    arm.rotation.z = side * 1.05;
    man.add(arm);
  });
  const hat = makeSantaHat();
  hat.scale.setScalar(1.15);
  hat.position.y = 1.78;
  man.add(hat);
  return man;
}

function makeLampPost(): THREE.Group {
  const lamp = new THREE.Group();
  const iron = { metal: 0.6, rough: 0.45 };
  lamp.add(place(box(0.3, 0.12, 0.3, 0x1b2c4d, iron), 0, 0.06, 0));
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(0.045, 0.06, 1.9, 10),
    new THREE.MeshStandardMaterial({ color: 0x1b2c4d, metalness: 0.6, roughness: 0.45 }),
  );
  pole.position.y = 1.05;
  pole.castShadow = true;
  lamp.add(pole);
  const globe = new THREE.Mesh(
    new THREE.SphereGeometry(0.17, 16, 12),
    new THREE.MeshBasicMaterial({ color: 0xffd9a0 }),
  );
  globe.position.y = 2.12;
  lamp.add(globe);
  const cap = new THREE.Mesh(
    new THREE.ConeGeometry(0.28, 0.22, 12),
    new THREE.MeshStandardMaterial({ color: 0x14294d, roughness: 0.6 }),
  );
  cap.position.y = 2.36;
  lamp.add(cap);
  const snowTop = new THREE.Mesh(
    new THREE.ConeGeometry(0.2, 0.14, 12),
    new THREE.MeshStandardMaterial({ color: SNOW, roughness: 0.95 }),
  );
  snowTop.position.y = 2.44;
  lamp.add(snowTop);
  return lamp;
}

// ---------- screens ----------
function drawBigScreen(g: CanvasRenderingContext2D, s: ScreenData): void {
    g.fillStyle = "#050f22";
    g.fillRect(0, 0, 1024, 320);
    g.strokeStyle = "#ff8a2a";
    g.lineWidth = 6;
    g.strokeRect(4, 4, 1016, 312);
    g.fillStyle = "#93a7c9";
    fitLine(g, `指挥大屏 · 三层共享一面${s.sourceLine ? ` · ${s.sourceLine}` : ""}`, 36, 48, 952, { size: 30 });
    g.fillStyle = "#ffffff";
    g.font = "800 44px sans-serif";
    g.fillText("BTC", 36, 118);
    fitLine(g, s.btcPrice, 180, 122, 440, { size: 64, weight: 800 });
    g.fillStyle = s.btcUp ? "#2ebd85" : "#ff5a5f";
    fitLine(g, s.btcPct, 640, 120, 348, { size: 48, weight: 800 });
    if (s.spark.length > 1) {
      const min = Math.min(...s.spark);
      const max = Math.max(...s.spark);
      const range = max - min || 1;
      g.strokeStyle = s.btcUp ? "#2ebd85" : "#ff5a5f";
      g.lineWidth = 5;
      g.beginPath();
      s.spark.forEach((v, i) => {
        const x = 40 + (i / (s.spark.length - 1)) * 944;
        const y = 232 - ((v - min) / range) * 72;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      });
      g.stroke();
    }
    g.fillStyle = "#cfe2ff";
    fitLine(g, s.ethLine, 36, 290, 480, { size: 33 });
    fitLine(g, s.fgLine, 545, 290, 443, { size: 33 });
}

function bigScreenTexture(s: ScreenData): THREE.CanvasTexture {
  return canvasTexture(1024, 320, (g) => drawBigScreen(g, s));
}

function drawBossScreen(g: CanvasRenderingContext2D, s: ScreenData): void {
    g.fillStyle = "#050f22";
    g.fillRect(0, 0, 1200, 340);
    g.strokeStyle = "#ff8a2a";
    g.lineWidth = 6;
    g.strokeRect(4, 4, 1192, 332);
    g.fillStyle = "#93a7c9";
    fitLine(g, `老板总览 · 今日全局${s.sourceLine ? ` · ${s.sourceLine}` : ""}`, 36, 52, 1128, { size: 32 });
    g.fillStyle = "#ffffff";
    fitLine(g, `BTC ${s.btcPrice}`, 36, 128, 500, { size: 58, weight: 800 });
    g.fillStyle = s.btcUp ? "#2ebd85" : "#ff5a5f";
    fitLine(g, s.btcPct, 560, 126, 604, { size: 48, weight: 800 });
    g.fillStyle = "#cfe2ff";
    fitLine(g, s.ethLine, 36, 196, 560, { size: 40 });
    fitLine(g, s.qqqLine, 620, 196, 544, { size: 40 });
    g.fillStyle = "#f0b90b";
    fitText(g, s.nextEventLine, 36, 252, 1128, { size: 34, maxLines: 2 });
    g.fillStyle = "#93a7c9";
    fitLine(g, s.tasksLine, 36, 322, 1128, { size: 31, weight: 500 });
}

function bossScreenTexture(s: ScreenData): THREE.CanvasTexture {
  return canvasTexture(1200, 340, (g) => drawBossScreen(g, s));
}

function drawTileWall(g: CanvasRenderingContext2D, s: ScreenData): void {
    g.fillStyle = "#071426";
    g.fillRect(0, 0, 1400, 340);
    const cols = 7;
    const cw = 1400 / cols;
    const ch = 170;
    s.tiles.slice(0, 13).forEach((t, i) => {
      const x = (i % cols) * cw;
      const y = Math.floor(i / cols) * ch;
      const pct = t.pct ?? 0;
      const alpha = Math.min(0.9, 0.3 + Math.abs(pct) / 13);
      g.fillStyle = pct >= 0 ? `rgba(18,161,80,${alpha})` : `rgba(229,72,77,${alpha})`;
      g.beginPath();
      g.roundRect(x + 7, y + 7, cw - 14, ch - 14, 16);
      g.fill();
      g.fillStyle = "#ffffff";
      g.textAlign = "center";
      fitLine(g, t.symbol, x + cw / 2, y + 78, cw - 28, { size: 46, weight: 800 });
      fitLine(g, t.pctText, x + cw / 2, y + 132, cw - 28, { size: 40, weight: 700 });
      g.textAlign = "left";
    });
}

function tileWallTexture(s: ScreenData): THREE.CanvasTexture {
  return canvasTexture(1400, 340, (g) => drawTileWall(g, s));
}

function drawFed(g: CanvasRenderingContext2D, s: ScreenData): void {
    g.fillStyle = "#050f22";
    g.fillRect(0, 0, 720, 340);
    g.strokeStyle = "#3d6db3";
    g.lineWidth = 5;
    g.strokeRect(4, 4, 712, 332);
    g.fillStyle = "#93a7c9";
    fitLine(g, "联邦基金目标利率", 36, 62, 648, { size: 34 });
    g.fillStyle = "#ffffff";
    fitLine(g, s.fedRate, 34, 162, 652, { size: 84, weight: 800 });
    g.fillStyle = "#cfe2ff";
    fitLine(g, "主席 凯文·沃什", 36, 232, 648, { size: 40 });
    g.fillStyle = "#93a7c9";
    fitText(g, s.fedLine, 36, 284, 648, { size: 34, weight: 500, maxLines: 2 });
}

function fedTexture(s: ScreenData): THREE.CanvasTexture {
  return canvasTexture(720, 340, (g) => drawFed(g, s));
}

function drawCalendar(g: CanvasRenderingContext2D, s: ScreenData): void {
    g.fillStyle = "#0a1e40";
    g.fillRect(0, 0, 560, 400);
    g.strokeStyle = "#2b4d85";
    g.lineWidth = 5;
    g.strokeRect(4, 4, 552, 392);
    g.fillStyle = "#cfe2ff";
    fitLine(g, "数据日历", 34, 64, 492, { size: 42, weight: 700 });
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 7; c++) {
        const n = r * 7 + c;
        g.fillStyle = n % 9 === 0 ? "#ff8a2a" : n % 5 === 0 ? "#4f8ff7" : "#274a7d";
        g.beginPath();
        g.arc(58 + c * 74, 124 + r * 52, 15, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.fillStyle = "#93a7c9";
    fitText(g, s.calendarLine, 34, 348, 492, { size: 32, weight: 500, maxLines: 2 });
}

function calendarTexture(s: ScreenData): THREE.CanvasTexture {
  return canvasTexture(560, 400, (g) => drawCalendar(g, s));
}

function labelTexture(text: string): THREE.Texture {
  return canvasTexture(640, 96, (g) => {
    g.clearRect(0, 0, 640, 96);
    g.fillStyle = "#ff8a2a";
    g.fillRect(0, 18, 8, 60);
    g.fillStyle = "#eaf1ff";
    fitLine(g, text, 28, 66, 584, { size: 52, weight: 700 });
  });
}

function coinTexture(): THREE.Texture {
  // Official Bitcoin mark: solid orange disc, white ₿ tilted clockwise.
  return canvasTexture(512, 512, (g) => {
    g.fillStyle = "#f7931a";
    g.beginPath();
    g.arc(256, 256, 252, 0, Math.PI * 2);
    g.fill();
    g.save();
    g.translate(256, 256);
    g.rotate(0.24 - Math.PI / 2); // cylinder cap UV turns the glyph 90° CW; compensate
    g.fillStyle = "#ffffff";
    g.font = "800 320px sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("B", 6, 16);
    // vertical strokes through the B, extending past top and bottom
    g.fillRect(-60, -138, 20, 292);
    g.fillRect(-6, -138, 20, 292);
    g.restore();
  });
}

// ---------- scene ----------
interface CharState {
  input: Crew3DInput;
  rig: CharRig;
  pos: THREE.Vector3;
  target: THREE.Vector3;
  mode: "idle" | "walk" | "sit" | "toDesk" | "trip";
  seat: THREE.Vector3;
  timer: number;
  phase: number;
  heading: number;
  tripWalking?: boolean;
  stuckTimer?: number;
  lastX?: number;
  lastZ?: number;
}

export function Building3D({ day, christmas, crew, screen, floor, zoom, onSelect, onPatrolStatus }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const bubbleRefs = useRef(new Map<string, HTMLButtonElement>());
  const stateRef = useRef({ floor, zoom, onSelect, crew, onPatrolStatus });
  stateRef.current = { floor, zoom, onSelect, crew, onPatrolStatus };
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const redrawRef = useRef<{ tex: THREE.CanvasTexture; draw: DrawScreen }[]>([]);
  const dayRef = useRef(day);
  dayRef.current = day;
  const christmasRef = useRef(christmas);
  christmasRef.current = christmas;
  const applyThemeRef = useRef<((d: boolean) => void) | null>(null);
  const applyChristmasRef = useRef<((x: boolean) => void) | null>(null);
  // Lightweight change key from the fields the screens actually draw,
  // instead of serializing the whole ScreenData object every render.
  // Length-prefixed fields make the encoding injective: field text that
  // contains separators can never collide with a different field split.
  const enc = (v: string) => `${v.length}:${v}`;
  const screenKey = [
    screen.btcPrice, screen.btcPct, String(screen.btcUp), screen.ethLine, screen.fgLine,
    screen.vaultLine, screen.fedRate, screen.fedLine, screen.calendarLine,
    screen.qqqLine, screen.nextEventLine, screen.tasksLine, screen.sourceLine,
    `${screen.spark.length}#${screen.spark.join(",")}`,
    `${screen.tiles.length}#${screen.tiles.map((t) => `${enc(t.symbol)}${enc(t.pctText)}`).join("")}`,
  ].map(enc).join("");

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    // Build once with the initial theme; later day/night switches run the
    // registered updaters in place (no WebGL scene rebuild).
    const day = dayRef.current;
    let themeDay = day;
    let xmas = christmasRef.current;
    // Updaters receive (day, christmas) so either toggle re-applies cleanly;
    // the original look is exactly the christmas=false branch.
    const themeUpdaters: ((d: boolean, x: boolean) => void)[] = [];
    const onTheme = (fn: (d: boolean, x: boolean) => void) => { themeUpdaters.push(fn); };
    // Give a mesh its own material clone (box() materials are cached/shared)
    // and recolor it on theme switch.
    const themedColor = (mesh: THREE.Mesh, dayColor: number, nightColor: number) => {
      const m = (mesh.material as THREE.MeshStandardMaterial).clone();
      mesh.material = m;
      onTheme((d) => m.color.setHex(d ? dayColor : nightColor));
    };
    // Like themedColor, with a separate snow palette for the Christmas skin.
    const themedXmasColor = (
      mesh: THREE.Mesh,
      orig: { day: number; night: number },
      snow: { day: number; night: number },
    ) => {
      const m = (mesh.material as THREE.MeshStandardMaterial).clone();
      mesh.material = m;
      const apply = (d: boolean, x: boolean) => {
        const c = x ? snow : orig;
        m.color.setHex(d ? c.day : c.night);
      };
      apply(themeDay, xmas);
      onTheme(apply);
    };
    // Christmas decoration layer + toggle state, declared up front because
    // guards/sign/characters register into it while the scene is built.
    const xmasGroup = new THREE.Group();
    xmasGroup.visible = xmas;
    const santaHats: THREE.Group[] = [];
    const twinkleMats: THREE.MeshBasicMaterial[] = [];
    let origSign: THREE.Mesh | null = null;
    let redrawXmasSign: (() => void) | null = null;
    let treeCoin: THREE.Mesh | null = null;
    let snowfall: { points: THREE.Points; speeds: Float32Array } | null = null;
    let fitRecompute: (() => void) | null = null;
    const applyChristmas = (x: boolean) => {
      xmas = x;
      xmasGroup.visible = x;
      santaHats.forEach((h) => { h.visible = x; });
      if (origSign) origSign.visible = !x;
      for (const fn of themeUpdaters) fn(themeDay, x);
      fitRecompute?.();
    };
    applyChristmasRef.current = applyChristmas;
    applyThemeRef.current = (d) => {
      themeDay = d;
      for (const fn of themeUpdaters) fn(d, xmas);
    };
    const redrawables: { tex: THREE.CanvasTexture; draw: DrawScreen }[] = [];
    const register: RegisterTexture = (tex, draw) => {
      redrawables.push({ tex, draw });
      return tex;
    };
    redrawRef.current = redrawables;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.touchAction = "none";
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.add(xmasGroup);
    const fog = new THREE.Fog(day ? 0xdcecf8 : 0x050b1a, 34, 78);
    scene.fog = fog;
    onTheme((d) => fog.color.setHex(d ? 0xdcecf8 : 0x050b1a));
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 160);

    // lights
    const hemi = new THREE.HemisphereLight(day ? 0xeaf4ff : 0x8fb4ff, day ? 0x9db8d6 : 0x0a1428, day ? 1.55 : 1.05);
    scene.add(hemi);
    onTheme((d) => {
      hemi.color.setHex(d ? 0xeaf4ff : 0x8fb4ff);
      hemi.groundColor.setHex(d ? 0x9db8d6 : 0x0a1428);
      hemi.intensity = d ? 1.55 : 1.05;
    });
    const moon = new THREE.DirectionalLight(day ? 0xfff2d8 : 0xcfe2ff, day ? 2.1 : 1.5);
    onTheme((d) => {
      moon.color.setHex(d ? 0xfff2d8 : 0xcfe2ff);
      moon.intensity = d ? 2.1 : 1.5;
    });
    moon.position.set(10, 18, 12);
    moon.castShadow = true;
    moon.shadow.mapSize.set(1024, 1024);
    moon.shadow.camera.left = -11;
    moon.shadow.camera.right = 11;
    moon.shadow.camera.top = 15;
    moon.shadow.camera.bottom = -4;
    moon.shadow.camera.far = 55;
    moon.shadow.bias = -0.0002;
    moon.shadow.normalBias = 0.04;
    scene.add(moon);
    const fill = new THREE.DirectionalLight(0x4f8ff7, day ? 0.55 : 0.35);
    onTheme((d) => { fill.intensity = d ? 0.55 : 0.35; });
    fill.position.set(-12, 8, 14);
    scene.add(fill);
    [1.9, 4.8, 7.7, 10.55].forEach((y) => {
      const p = new THREE.PointLight(0xffc37a, xmas ? 31 : 22, 12, 1.8);
      p.position.set(0, y, 0.6);
      scene.add(p);
      onTheme((_d, x) => { p.intensity = x ? 31 : 22; });
    });

    // environment: ground, stars, moon, distant towers
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(46, 40),
      new THREE.MeshStandardMaterial({ color: day ? 0xb9cfe4 : 0x07142c, roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.32;
    ground.receiveShadow = true;
    scene.add(ground);
    themedXmasColor(ground, { day: 0xb9cfe4, night: 0x07142c }, { day: 0xe9f1f9, night: 0x2c4266 });
    const plaza = box(15.5, 0.3, 10.4, day ? 0x8fb0d4 : 0x0a1e40, { rough: 0.95 });
    themedXmasColor(plaza, { day: 0x8fb0d4, night: 0x0a1e40 }, { day: 0xf2f6fb, night: 0x5a7198 });
    place(plaza, 0, -0.16, 1.0);
    scene.add(plaza);

    // ---------- ground: entrance, parking, cars, guards ----------
    const guards: { rig: CharRig; x: number; phase: number }[] = [];
    {
      // main entrance on 1F front (center)
      const doorGrp = new THREE.Group();
      doorGrp.add(place(box(2.3, 2.35, 0.16, 0x0d2148), 0, 1.17, 0));
      [-0.52, 0.52].forEach((x) => {
        const leaf = box(0.94, 2.1, 0.08, 0x2b5ea8, { emissive: 0xffc37a, emissiveIntensity: 0.55, rough: 0.25 });
        leaf.castShadow = false;
        doorGrp.add(place(leaf, x, 1.05, 0.1));
        doorGrp.add(place(box(0.05, 0.7, 0.05, 0xf0b90b, { emissive: 0xf0b90b, emissiveIntensity: 0.8 }), x > 0 ? 0.14 : -0.14, 1.05, 0.18));
      });
      const canopy = box(3.1, 0.14, 1.15, 0x16335f);
      doorGrp.add(place(canopy, 0, 2.5, 0.55));
      const canopyStrip = box(3.1, 0.06, 0.06, 0xff8a2a, { emissive: 0xff8a2a, emissiveIntensity: 1.8 });
      canopyStrip.castShadow = false;
      doorGrp.add(place(canopyStrip, 0, 2.44, 1.12));
      // steps down to plaza
      doorGrp.add(place(box(2.8, 0.14, 0.7, 0x274a7d), 0, 0.07, 0.55));
      doorGrp.add(place(box(3.2, 0.08, 1.0, 0x1d4076), 0, 0.02, 0.8));
      place(doorGrp, 0, 0, 1.98);
      scene.add(doorGrp);
      const doorLight = new THREE.PointLight(0xffc37a, xmas ? 20 : 14, 7, 1.8);
      doorLight.position.set(0, 2.3, 3.2);
      scene.add(doorLight);
      onTheme((_d, x) => { doorLight.intensity = x ? 20 : 14; });

      // two guards flanking the door
      [-1.05, 1.05].forEach((x, i) => {
        const rig = makeCharacter("#4f8ff7", "保安");
        const hat = makeSantaHat();
        hat.visible = xmas;
        rig.head.add(hat);
        santaHats.push(hat);
        rig.group.position.set(x, 0, 2.85);
        scene.add(rig.group);
        guards.push({ rig, x, phase: i * 2.4 });
      });

      // parking spaces + cars
      const mkCar = (kind: "bmw" | "rover"): THREE.Group => {
        const car = new THREE.Group();
        const suv = kind === "rover";
        const paint = suv ? 0x39414c : 0x1d2c52;
        const bodyH = suv ? 0.62 : 0.44;
        const bodyY = suv ? 0.55 : 0.42;
        car.add(place(box(1.28, bodyH, 2.75, paint, { rough: 0.3, metal: 0.55 }), 0, bodyY, 0));
        // cabin
        car.add(place(
          box(1.14, suv ? 0.58 : 0.42, suv ? 1.9 : 1.55, 0x274a7d, { emissive: 0x2b5ea8, emissiveIntensity: 0.45, rough: 0.15, metal: 0.4 }),
          0, bodyY + bodyH / 2 + (suv ? 0.27 : 0.19), suv ? -0.18 : -0.12,
        ));
        // windshield + rear window slabs
        const shield = box(1.05, suv ? 0.5 : 0.38, 0.06, 0x9fc2ff, { emissive: 0x5aa0ff, emissiveIntensity: 0.55, rough: 0.15 });
        shield.castShadow = false;
        shield.rotation.x = -0.42;
        car.add(place(shield, 0, bodyY + bodyH / 2 + (suv ? 0.24 : 0.16), suv ? 0.72 : 0.62));
        // chrome side trim + window band so the silhouette reads as a car
        [-0.65, 0.65].forEach((x) => {
          const trim = box(0.03, 0.06, 2.5, 0xc9d6ee, { emissive: 0x9fc2ff, emissiveIntensity: 0.5, metal: 0.8, rough: 0.3 });
          trim.castShadow = false;
          car.add(place(trim, x, bodyY + 0.12, 0));
        });
        // wheels
        [[-0.62, 0.92], [0.62, 0.92], [-0.62, -0.92], [0.62, -0.92]].forEach(([x = 0, z = 0]) => {
          const wheel = new THREE.Mesh(
            new THREE.CylinderGeometry(suv ? 0.3 : 0.26, suv ? 0.3 : 0.26, 0.16, 18),
            new THREE.MeshStandardMaterial({ color: 0x0a0a0e, roughness: 0.9 }),
          );
          wheel.rotation.z = Math.PI / 2;
          wheel.position.set(x, suv ? 0.3 : 0.26, z);
          wheel.castShadow = true;
          car.add(wheel);
          const hub = new THREE.Mesh(
            new THREE.CylinderGeometry(0.16, 0.16, 0.18, 12),
            new THREE.MeshStandardMaterial({ color: 0xc9d6ee, metalness: 0.85, roughness: 0.25 }),
          );
          hub.rotation.z = Math.PI / 2;
          hub.position.copy(wheel.position);
          car.add(hub);
        });
        const frontZ = 1.39;
        if (kind === "bmw") {
          // kidney grille + light bar (i7 signature)
          [-0.21, 0.21].forEach((x) => {
            const kidney = box(0.3, 0.34, 0.06, 0x05080f, { emissive: 0x9fc2ff, emissiveIntensity: 0.35, rough: 0.3 });
            kidney.castShadow = false;
            car.add(place(kidney, x, 0.42, frontZ));
          });
          const bar = box(1.24, 0.07, 0.05, 0xd6e6ff, { emissive: 0xcfe2ff, emissiveIntensity: 2.2 });
          bar.castShadow = false;
          car.add(place(bar, 0, 0.62, frontZ));
        } else {
          // Range Rover: wide grille + slim LED lights
          const grille = box(0.86, 0.3, 0.06, 0x11151c, { rough: 0.4, metal: 0.5 });
          grille.castShadow = false;
          car.add(place(grille, 0, 0.62, frontZ));
          [-0.48, 0.48].forEach((x) => {
            const lamp = box(0.3, 0.09, 0.05, 0xd6e6ff, { emissive: 0xcfe2ff, emissiveIntensity: 2.0 });
            lamp.castShadow = false;
            car.add(place(lamp, x, 0.78, frontZ));
          });
          const roofRail = box(1.0, 0.05, 1.8, 0x3a4048, { metal: 0.6, rough: 0.4 });
          car.add(place(roofRail, 0, bodyY + bodyH / 2 + 0.58, -0.18));
        }
        // rear light bar
        const tail = box(1.2, 0.07, 0.05, 0xff5a5f, { emissive: 0xff5a5f, emissiveIntensity: 1.4 });
        tail.castShadow = false;
        car.add(place(tail, 0, suv ? 0.72 : 0.55, -1.39));
        return car;
      };
      const spots: { x: number; kind: "bmw" | "rover"; label: string }[] = [
        { x: -3.9, kind: "bmw", label: "BMW i7" },
        { x: 3.9, kind: "rover", label: "路虎揽胜行政加长" },
      ];
      spots.forEach(({ x, kind, label }) => {
        // marked space lines on plaza
        const lineMat = { emissive: 0xeaf1ff, emissiveIntensity: 0.55, rough: 0.8 };
        [-0.95, 0.95].forEach((dx) => {
          const line = box(0.09, 0.03, 3.3, 0xeaf1ff, lineMat);
          line.castShadow = false;
          line.receiveShadow = false;
          scene.add(place(line, x + dx, 0.015, 3.85));
        });
        const backLine = box(1.99, 0.03, 0.09, 0xeaf1ff, lineMat);
        backLine.castShadow = false;
        backLine.receiveShadow = false;
        scene.add(place(backLine, x, 0.015, 2.22));
        const car = mkCar(kind);
        place(car, x, 0, 4.45);
        scene.add(car);
        const labW = kind === "bmw" ? 1.75 : 2.3;
        const labX = x < 0 ? -2.0 : 1.95;
        const lab = screenPlane(labW, 0.5, labelTexture(label));
        (lab.material as THREE.MeshBasicMaterial).transparent = true;
        lab.rotation.y = x < 0 ? 0.15 : -0.15;
        place(lab, labX, 0.72, 4.6);
        scene.add(lab);
        const labBack = box(labW + 0.08, 0.58, 0.05, 0x0d1a33);
        labBack.rotation.y = x < 0 ? 0.15 : -0.15;
        place(labBack, labX, 0.72, 4.56);
        scene.add(labBack);
        scene.add(place(box(0.07, 0.62, 0.07, 0x2b4d85, { metal: 0.5, rough: 0.4 }), labX, 0.31, 4.56));
      });
    }

    const starGeo = new THREE.BufferGeometry();
    const starPos = new Float32Array(420 * 3);
    for (let i = 0; i < 420; i++) {
      starPos[i * 3] = (Math.random() - 0.5) * 130;
      starPos[i * 3 + 1] = 6 + Math.random() * 42;
      starPos[i * 3 + 2] = -28 - Math.random() * 34;
    }
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    const starTex = canvasTexture(64, 64, (g) => {
      const grad = g.createRadialGradient(32, 32, 0, 32, 32, 30);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(0.4, "rgba(207,226,255,0.8)");
      grad.addColorStop(1, "rgba(207,226,255,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, 64, 64);
    });
    const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({
      size: 0.55, map: starTex, transparent: true, depthWrite: false, color: 0xcfe2ff,
    }));
    stars.visible = !day;
    scene.add(stars);
    onTheme((d) => { stars.visible = !d; });
    const moonBall = new THREE.Mesh(
      new THREE.SphereGeometry(1.5, 20, 16),
      new THREE.MeshBasicMaterial({ color: day ? 0xffd76a : 0xf4ecd2 }),
    );
    moonBall.position.set(19, 15.5, -30);
    scene.add(moonBall);
    themedColor(moonBall, 0xffd76a, 0xf4ecd2);

    // Fixed window pattern so a theme switch recolors the same towers
    // instead of reshuffling lit windows.
    const towerWindows = Array.from({ length: 14 * 5 }, () => ({
      lit: Math.random() > 0.45,
      warm: Math.random() > 0.3,
    }));
    const drawTowers = (g: CanvasRenderingContext2D, d: boolean) => {
      g.fillStyle = d ? "#9db9d9" : "#071228";
      g.fillRect(0, 0, 128, 256);
      for (let r = 0; r < 14; r++) {
        for (let c = 0; c < 5; c++) {
          const win = towerWindows[r * 5 + c];
          if (win?.lit) {
            g.fillStyle = d ? "rgba(230,242,255,0.85)" : win.warm ? "rgba(240,185,11,0.9)" : "rgba(147,197,253,0.9)";
            g.fillRect(12 + c * 24, 14 + r * 17, 12, 9);
          }
        }
      }
    };
    const towerTex = canvasTexture(128, 256, (g) => drawTowers(g, day));
    onTheme((d) => {
      const g = (towerTex.image as HTMLCanvasElement).getContext("2d");
      if (g) { drawTowers(g, d); towerTex.needsUpdate = true; }
    });
    [[-17, 4.6, -18, 4.5, 9.6], [17.5, 3.8, -17, 5, 8], [-22, 3, -12, 4, 6.4], [22.5, 2.6, -11, 4, 5.6], [-13, 2.4, -21, 4, 5.2], [13.5, 2.6, -22, 4.4, 5.6]].forEach(
      ([x = 0, y = 0, z = 0, w = 4, h = 8]) => {
        const t = new THREE.Mesh(
          new THREE.BoxGeometry(w, h, w),
          new THREE.MeshBasicMaterial({ map: towerTex }),
        );
        t.position.set(x, y, z);
        scene.add(t);
      },
    );

    // ---------- building shell ----------
    const building = new THREE.Group();
    scene.add(building);
    const WALL = day ? 0xd7e5f4 : 0x16335f;
    const SLAB = day ? 0xb9cfe8 : 0x16305c;
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: xmas ? 0xffd9a0 : 0x5aa0ff, transparent: true, opacity: xmas ? 0.12 : 0.09,
      roughness: 0.15, metalness: 0, depthWrite: false, side: THREE.DoubleSide,
    });
    onTheme((_d, x) => {
      glassMat.color.setHex(x ? 0xffd9a0 : 0x5aa0ff);
      glassMat.opacity = x ? 0.12 : 0.09;
    });

    (Object.keys(FLOOR_BASE) as ("1F" | "2F" | "3F" | "4F")[]).forEach((f) => {
      const base = FLOOR_BASE[f];
      // floor slab + orange edge light
      const slab = box(15.9, 0.28, 4.9, SLAB);
      themedColor(slab, 0xb9cfe8, 0x16305c);
      building.add(place(slab, 0, base - 0.14, -0.22));
      const floorTop = box(15.5, 0.04, 5.0, day ? 0xe8f0fa : 0x1d4076, { rough: 0.9 });
      themedColor(floorTop, 0xe8f0fa, 0x1d4076);
      building.add(place(floorTop, 0, base + 0.02, -0.1));
      const strip = box(15.9, 0.07, 0.07, 0xff8a2a, { emissive: 0xff8a2a, emissiveIntensity: 1.8 });
      strip.castShadow = false;
      building.add(place(strip, 0, base - 0.05, 1.93));
      // back wall
      const backWall = box(15.6, 3.05, 0.18, WALL);
      themedColor(backWall, 0xd7e5f4, 0x16335f);
      building.add(place(backWall, 0, base + 1.52, -2.25));
      // left wall (full) + right wall (back half, cutaway)
      const leftWall = box(0.18, 3.05, 5.0, day ? 0xc9daf0 : 0x0d2148);
      themedColor(leftWall, 0xc9daf0, 0x0d2148);
      building.add(place(leftWall, -7.75, base + 1.52, -0.15));
      const rightWall = box(0.18, 3.05, 2.6, day ? 0xc9daf0 : 0x0d2148);
      themedColor(rightWall, 0xc9daf0, 0x0d2148);
      building.add(place(rightWall, 7.75, base + 1.52, -1.05));
      // glass front + mullions
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(15.5, 2.95), glassMat);
      glass.position.set(0, base + 1.52, 2.1);
      glass.renderOrder = 5;
      building.add(glass);
      (f === "1F" ? [-7.7, -1.55, 0, 1.55, 7.7] : [-7.7, -5.85, 5.85, 7.7]).forEach((x) => {
        building.add(place(box(0.09, 3.05, 0.09, 0x2b4d85, { metal: 0.5, rough: 0.4 }), x, base + 1.52, 2.1));
      });
      // ceiling light strip
      const ceil = box(11, 0.05, 0.3, 0xfff2d8, { emissive: 0xffe9bd, emissiveIntensity: 1.5 });
      ceil.castShadow = false;
      building.add(place(ceil, 0, base + 2.92, 0.4));
    });
    // roof
    const roof = box(15.9, 0.3, 5.1, SLAB);
    themedColor(roof, 0xb9cfe8, 0x16305c);
    building.add(place(roof, 0, 13.05, -0.15));
    const roofStrip = box(15.9, 0.07, 0.07, 0xff8a2a, { emissive: 0xff8a2a, emissiveIntensity: 1.8 });
    roofStrip.castShadow = false;
    building.add(place(roofStrip, 0, 13.16, 2.35));
    let signShift = shiftLabel();
    const drawSign = (g: CanvasRenderingContext2D) => {
      g.clearRect(0, 0, 1024, 128);
      g.fillStyle = themeDay ? "#12233f" : "#ffffff";
      fitLine(g, "金融指挥大楼", 10, 88, 530, { size: 76, weight: 800 });
      g.fillStyle = themeDay ? "#4d6488" : "#93a7c9";
      fitLine(g, signShift, 560, 84, 454, { size: 44, weight: 500 });
    };
    const signTex = canvasTexture(1024, 128, drawSign);
    onTheme(() => {
      const g = (signTex.image as HTMLCanvasElement).getContext("2d");
      if (g) { drawSign(g); signTex.needsUpdate = true; }
    });
    // Keep the sign in step with the viewer's clock (check every 30s).
    const signTimer = window.setInterval(() => {
      redrawXmasSign?.(); // Beijing clock on the Christmas board
      const next = shiftLabel();
      if (next === signShift) return;
      signShift = next;
      const g = (signTex.image as HTMLCanvasElement).getContext("2d");
      if (g) {
        drawSign(g);
        signTex.needsUpdate = true;
      }
    }, 30_000);
    const sign = screenPlane(5.6, 0.7, signTex);
    (sign.material as THREE.MeshBasicMaterial).transparent = true;
    place(sign, -3.2, 13.62, 2.25);
    sign.visible = !xmas;
    origSign = sign;
    building.add(sign);
    const antenna = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.03, 1.7, 8),
      new THREE.MeshStandardMaterial({ color: 0x3d6db3, metalness: 0.7, roughness: 0.35 }),
    );
    antenna.position.set(6.2, 14.05, -1.8);
    building.add(antenna);
    const beaconMat = new THREE.MeshBasicMaterial({ color: 0xff5a5f });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), beaconMat);
    beacon.position.set(6.2, 14.95, -1.8);
    building.add(beacon);

    // side windows (right wall, lit)
    const winMat = new THREE.MeshBasicMaterial({ color: 0xf0b90b });
    const winDim = new THREE.MeshBasicMaterial({ color: 0x2b4d85 });
    (Object.keys(FLOOR_BASE) as ("1F" | "2F" | "3F" | "4F")[]).forEach((f, fi) => {
      for (let r = 0; r < 3; r++) {
        const win = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.7), (fi + r) % 3 === 0 ? winDim : winMat);
        win.position.set(7.45, FLOOR_BASE[f] + 0.65 + r * 0.75, -1.75 + r * 0.75);
        win.rotation.y = Math.PI / 2;
        building.add(win);
      }
    });

    // floor labels
    const labels: [string, "1F" | "2F" | "3F" | "4F"][] = [
      ["4F · 老板层", "4F"],
      ["3F · 指挥大屏", "3F"],
      ["2F · 交易大厅", "2F"],
      ["1F · 美联储与日历", "1F"],
    ];
    labels.forEach(([text, f]) => {
      const lab = screenPlane(2.9, 0.44, labelTexture(text));
      (lab.material as THREE.MeshBasicMaterial).transparent = true;
      place(lab, -5.6, FLOOR_BASE[f] + 2.68, -2.1);
      building.add(lab);
    });

    // ---------- 4F: boss floor (gqy) ----------
    const b4 = FLOOR_BASE["4F"];
    const bossScreen = screenPlane(6.2, 2.1, register(bossScreenTexture(screen), drawBossScreen));
    place(bossScreen, 1.55, b4 + 1.52, -0.36);
    building.add(bossScreen);
    building.add(place(box(6.4, 2.28, 0.1, 0x0d1a33), 1.55, b4 + 1.52, -0.55));
    // 老板办公室 nameplate sign on the wall
    const bossSignTex = canvasTexture(640, 110, (g) => {
      g.clearRect(0, 0, 640, 110);
      g.fillStyle = "rgba(13,26,51,0.92)";
      g.beginPath(); g.roundRect(4, 4, 632, 102, 18); g.fill();
      g.strokeStyle = "#ff8a2a"; g.lineWidth = 5;
      g.beginPath(); g.roundRect(4, 4, 632, 102, 18); g.stroke();
      g.fillStyle = "#ffffff";
      g.textAlign = "center";
      fitLine(g, "老板办公室 · gqy", 320, 76, 600, { size: 56, weight: 800 });
    });
    const bossSign = screenPlane(2.7, 0.46, bossSignTex);
    (bossSign.material as THREE.MeshBasicMaterial).transparent = true;
    place(bossSign, -4.2, b4 + 2.15, -1.9);
    building.add(bossSign);
    // solid low rug sitting on the floor top (base+0.04); a flat disc
    // 0.01 above the floor z-fought and clipped through the desk area
    const bossRug = box(2.7, 0.045, 1.85, 0x33244a, { rough: 1 });
    bossRug.castShadow = false;
    bossRug.receiveShadow = false;
    bossRug.position.set(-3.35, b4 + 0.063, -0.1);
    building.add(bossRug);
    building.add(place(makeLamp(), -5.5, b4, -0.8));
    // rest bed in the boss office corner
    const bed = new THREE.Group();
    bed.add(place(box(2.3, 0.32, 1.35, 0x274a7d), 0, 0.28, 0));
    bed.add(place(box(2.2, 0.22, 1.25, 0xeaf1ff), 0, 0.52, 0));
    bed.add(place(box(1.45, 0.14, 1.28, 0xff7aa8, { emissive: 0xff7aa8, emissiveIntensity: 0.12 }), 0.35, 0.62, 0));
    bed.add(place(box(0.55, 0.16, 0.42, 0xffffff), -0.78, 0.66, -0.32));
    bed.add(place(box(0.55, 0.16, 0.42, 0xffffff), -0.78, 0.66, 0.32));
    bed.add(place(box(0.14, 1.05, 1.35, 0x1b3560), -1.18, 0.62, 0));
    // vertical against the left wall, long side along the wall, headboard at back
    bed.rotation.y = -Math.PI / 2;
    place(bed, -6.95, b4, 0.55);
    building.add(bed);
    const bedLab = screenPlane(1.5, 0.34, labelTexture("休息区"));
    (bedLab.material as THREE.MeshBasicMaterial).transparent = true;
    place(bedLab, -6.6, b4 + 1.55, 0.55);
    building.add(bedLab);
    // bookshelf
    building.add(place(box(1.1, 1.7, 0.34, 0x0a1e40), -5.45, b4 + 0.85, -1.78));
    [0xff8a2a, 0x4f8ff7, 0x2ebd85, 0xf0b90b, 0xb78bff].forEach((c, i) => {
      building.add(place(box(0.15, 0.55, 0.26, c, { emissive: c, emissiveIntensity: 0.35 }), -5.82 + i * 0.19, b4 + 1.2, -1.75));
    });

    // ---------- 3F: command screen ----------
    const b3 = FLOOR_BASE["3F"];
    const bigScreen = screenPlane(6.6, 2.06, register(bigScreenTexture(screen), drawBigScreen));
    place(bigScreen, 1.7, b3 + 1.42, -0.36);
    building.add(bigScreen);
    building.add(place(box(6.8, 2.24, 0.1, 0x0d1a33), 1.7, b3 + 1.42, -0.55));
    // shelf with glowing binders
    building.add(place(box(0.9, 1.5, 0.32, 0x0a1e40), -5.6, b3 + 0.75, -1.75));
    [0xff8a2a, 0x4f8ff7, 0x2ebd85, 0xf0b90b].forEach((c, i) => {
      building.add(place(box(0.14, 0.5, 0.24, c, { emissive: c, emissiveIntensity: 0.35 }), -5.85 + i * 0.18, b3 + 1.05, -1.72));
    });

    // ---------- 2F: trading hall ----------
    const b2 = FLOOR_BASE["2F"];
    const tiles = screenPlane(7.7, 1.87, register(tileWallTexture(screen), drawTileWall));
    place(tiles, -1.55, b2 + 1.42, -0.36);
    building.add(tiles);
    building.add(place(box(7.9, 2.03, 0.1, 0x0d1a33), -1.55, b2 + 1.42, -0.55));
    // treasury vault coin
    const coin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.66, 0.66, 0.16, 36),
      [
        new THREE.MeshBasicMaterial({ color: 0xd97c10 }),
        new THREE.MeshBasicMaterial({ map: coinTexture() }),
        new THREE.MeshBasicMaterial({ color: 0xf7931a }),
      ],
    );
    coin.rotation.x = Math.PI / 2;
    coin.position.set(4.35, b2 + 1.66, -0.5);
    coin.castShadow = false;
    building.add(coin);
    const vaultTex = canvasTexture(640, 110, (g) => {
      g.clearRect(0, 0, 640, 110);
      g.fillStyle = "#cfe2ff";
      g.textAlign = "center";
      fitLine(g, "财库金库", 320, 76, 600, { size: 62, weight: 700 });
    });
    const vaultLab = screenPlane(2.3, 0.4, vaultTex);
    (vaultLab.material as THREE.MeshBasicMaterial).transparent = true;
    place(vaultLab, 4.35, b2 + 2.56, -0.55);
    building.add(vaultLab);
    // coin stacks
    [[3.5, -0.5], [5.2, -0.45], [4.35, -0.15]].forEach(([x = 0, z = 0], si) => {
      const n = 3 + si;
      for (let i = 0; i < n; i++) {
        const c = new THREE.Mesh(
          new THREE.CylinderGeometry(0.21, 0.21, 0.07, 20),
          new THREE.MeshStandardMaterial({ color: 0xf0b90b, metalness: 0.8, roughness: 0.28 }),
        );
        c.position.set(x, b2 + 0.04 + i * 0.075, z);
        c.castShadow = false;
        building.add(c);
      }
    });
    const rug = box(2.3, 0.045, 1.55, 0x1d4076, { rough: 1 });
    rug.castShadow = false;
    rug.receiveShadow = false;
    rug.position.set(-1.2, b2 + 0.063, 0.75);
    building.add(rug);

    // ---------- 1F: Fed + calendar + lounge ----------
    const b1 = FLOOR_BASE["1F"];
    // columns sit on floor top (b1+0.04), clear of the meeting table
    [-5.95, 5.95].forEach((x) => {
      const col = new THREE.Mesh(
        new THREE.CylinderGeometry(0.13, 0.13, 2.42, 14),
        new THREE.MeshStandardMaterial({ color: 0x274a7d, roughness: 0.55 }),
      );
      col.position.set(x, b1 + 1.32, 1.58);
      col.castShadow = true;
      building.add(col);
      building.add(place(box(0.38, 0.14, 0.38, 0x3d6db3), x, b1 + 2.56, 1.58));
      building.add(place(box(0.38, 0.14, 0.38, 0x3d6db3), x, b1 + 0.11, 1.58));
    });
    // freestanding boards flanking the door, forward of the slab shadow line
    const fed = screenPlane(3.5, 1.62, register(fedTexture(screen), drawFed));
    place(fed, -3.6, b1 + 1.78, 0.85);
    building.add(fed);
    building.add(place(box(3.66, 1.78, 0.1, 0x0d1a33), -3.6, b1 + 1.78, 0.74));
    const cal = screenPlane(2.35, 1.68, register(calendarTexture(screen), drawCalendar));
    place(cal, 3.05, b1 + 1.78, 0.85);
    building.add(cal);
    building.add(place(box(2.52, 1.84, 0.1, 0x0d1a33), 3.05, b1 + 1.78, 0.74));
    [-5.0, -2.2, 2.15, 3.95].forEach((x) => {
      building.add(place(box(0.09, 0.9, 0.09, 0x2b4d85, { metal: 0.5, rough: 0.4 }), x, b1 + 0.45, 0.8));
    });
    const sofa = makeSofa();
    place(sofa, 5.72, b1, -1.1);
    sofa.rotation.y = -Math.PI / 2;
    building.add(sofa);
    // 1F meeting table
    const meet = new THREE.Group();
    const meetTop = new THREE.Mesh(
      new THREE.CylinderGeometry(0.85, 0.85, 0.08, 24),
      new THREE.MeshStandardMaterial({ color: 0x274a7d, roughness: 0.6 }),
    );
    meetTop.position.y = 0.62;
    meetTop.castShadow = true;
    meet.add(meetTop);
    const meetLeg = new THREE.Mesh(
      new THREE.CylinderGeometry(0.09, 0.13, 0.6, 10),
      new THREE.MeshStandardMaterial({ color: 0x1b3560, roughness: 0.7 }),
    );
    meetLeg.position.y = 0.3;
    meet.add(meetLeg);
    place(meet, -4.7, b1, 1.45);
    building.add(meet);

    // ---------- glass elevator (right side) ----------
    const ELEV_X = 8.45;
    const ELEV_Z = 0.55;
    const elevatorGroup = new THREE.Group();
    elevatorGroup.userData.elevator = true;
    scene.add(elevatorGroup);
    // shaft glass + frame
    const shaftGlass = new THREE.Mesh(
      new THREE.BoxGeometry(1.15, 13.3, 1.25),
      new THREE.MeshPhysicalMaterial({
        color: 0x5aa0ff, transparent: true, opacity: 0.13, roughness: 0.12,
        depthWrite: false, side: THREE.DoubleSide,
      }),
    );
    shaftGlass.position.set(ELEV_X, 6.65, ELEV_Z);
    shaftGlass.renderOrder = 6;
    elevatorGroup.add(shaftGlass);
    [[-0.58, -0.63], [0.58, -0.63], [-0.58, 0.63], [0.58, 0.63]].forEach(([dx = 0, dz = 0]) => {
      elevatorGroup.add(place(box(0.09, 13.3, 0.09, 0x2b4d85, { metal: 0.6, rough: 0.35 }), ELEV_X + dx, 6.65, ELEV_Z + dz));
    });
    elevatorGroup.add(place(box(1.35, 0.22, 1.45, SLAB), ELEV_X, 13.4, ELEV_Z));
    const elevSignTex = canvasTexture(256, 96, (g) => {
      g.clearRect(0, 0, 256, 96);
      g.fillStyle = "#ff8a2a";
      g.textAlign = "center";
      fitLine(g, "电梯 ▲▼", 128, 66, 236, { size: 56, weight: 800 });
    });
    const elevSign = screenPlane(1.15, 0.43, elevSignTex);
    (elevSign.material as THREE.MeshBasicMaterial).transparent = true;
    place(elevSign, ELEV_X, 12.95, ELEV_Z + 0.68);
    elevatorGroup.add(elevSign);
    // floor indicator lights + landing strips
    const indicatorMats: THREE.MeshBasicMaterial[] = [];
    (["1F", "2F", "3F", "4F"] as const).forEach((f) => {
      const base = FLOOR_BASE[f];
      const strip = box(1.25, 0.06, 0.06, 0xff8a2a, { emissive: 0xff8a2a, emissiveIntensity: 1.4 });
      strip.castShadow = false;
      elevatorGroup.add(place(strip, ELEV_X, base + 2.62, ELEV_Z + 0.64));
      const mat = new THREE.MeshBasicMaterial({ color: 0x2b4d85 });
      indicatorMats.push(mat);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10), mat);
      dot.position.set(ELEV_X + 0.72, base + 2.35, ELEV_Z + 0.4);
      elevatorGroup.add(dot);
      const lab = screenPlane(0.62, 0.3, labelTexture(f));
      (lab.material as THREE.MeshBasicMaterial).transparent = true;
      place(lab, ELEV_X - 0.1, base + 2.35, ELEV_Z + 0.66);
      elevatorGroup.add(lab);
    });
    // cabin: floor, ceiling light, glass walls, sliding doors (front, facing -x into building... doors on -x side)
    const cabin = new THREE.Group();
    cabin.userData.elevator = true;
    elevatorGroup.add(cabin);
    cabin.add(place(box(1.02, 0.09, 1.12, 0x274a7d), 0, 0.05, 0));
    const cabinLight = box(0.8, 0.05, 0.8, 0xfff2d8, { emissive: 0xffe9bd, emissiveIntensity: 2.2 });
    cabinLight.castShadow = false;
    cabin.add(place(cabinLight, 0, 2.18, 0));
    cabin.add(place(box(1.02, 0.09, 1.12, 0x16305c), 0, 2.26, 0));
    const cabinGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0x9fc2ff, transparent: true, opacity: 0.2, roughness: 0.1, depthWrite: false, side: THREE.DoubleSide,
    });
    const cabinGlass = new THREE.Mesh(new THREE.BoxGeometry(1.0, 2.1, 1.1), cabinGlassMat);
    cabinGlass.position.y = 1.15;
    cabinGlass.renderOrder = 7;
    cabin.add(cabinGlass);
    const doorL = box(0.05, 2.05, 0.52, 0x3d6db3, { metal: 0.55, rough: 0.35, emissive: 0xff8a2a, emissiveIntensity: 0.12 });
    const doorR = box(0.05, 2.05, 0.52, 0x3d6db3, { metal: 0.55, rough: 0.35, emissive: 0xff8a2a, emissiveIntensity: 0.12 });
    doorL.position.set(-0.52, 1.12, -0.27);
    doorR.position.set(-0.52, 1.12, 0.27);
    cabin.add(doorL, doorR);
    cabin.position.set(ELEV_X, 0, ELEV_Z);

    // floating hearts (boss + girlfriend)
    const heartTex = canvasTexture(128, 128, (g) => {
      g.clearRect(0, 0, 128, 128);
      g.fillStyle = "#ff5a8a";
      g.beginPath();
      g.moveTo(64, 112);
      g.bezierCurveTo(8, 72, 14, 18, 42, 18);
      g.bezierCurveTo(56, 18, 64, 30, 64, 40);
      g.bezierCurveTo(64, 30, 72, 18, 86, 18);
      g.bezierCurveTo(114, 18, 120, 72, 64, 112);
      g.fill();
    });
    const hearts: THREE.Mesh[] = [];
    for (let i = 0; i < 5; i++) {
      const h = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ map: heartTex, transparent: true, depthWrite: false }),
      );
      h.visible = false;
      h.renderOrder = 9;
      scene.add(h);
      hearts.push(h);
    }


    // ---------- Christmas skin (separate layer; original stays intact) ----------
    {
      const snowMat = new THREE.MeshStandardMaterial({ color: SNOW, roughness: 0.95 });
      const snowBox = (w: number, h: number, d: number, x: number, y: number, z: number) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), snowMat);
        m.position.set(x, y, z);
        m.castShadow = false;
        m.receiveShadow = true;
        xmasGroup.add(m);
        return m;
      };

      // snow caps: roof, floor ledges, elevator top, door canopy, cars, labels
      snowBox(16.0, 0.14, 5.2, 0, 13.27, -0.15);
      (["2F", "3F", "4F"] as const).forEach((f) => {
        snowBox(15.95, 0.09, 0.42, 0, FLOOR_BASE[f] + 0.03, 2.08);
      });
      snowBox(1.45, 0.12, 1.55, ELEV_X, 13.57, ELEV_Z);
      snowBox(3.2, 0.1, 1.25, 0, 2.62, 2.53);
      snowBox(1.05, 0.07, 1.45, -3.9, 1.05, 4.33); // BMW i7 roof
      snowBox(1.05, 0.07, 1.75, 3.9, 1.43, 4.27); // Range Rover roof
      snowBox(1.9, 0.08, 0.14, -2.0, 1.05, 4.56);
      snowBox(2.45, 0.08, 0.14, 1.95, 1.05, 4.56);
      // snow drifts along the plaza front and building base
      [[-6.4, 5.9, 2.6], [0.2, 6.05, 3.4], [6.6, 5.9, 2.4], [-7.3, 2.6, 1.6], [7.35, 1.4, 1.4]].forEach(([x = 0, z = 0, w = 2]) => {
        const drift = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 10), snowMat);
        drift.scale.set(w / 2, 0.16, 0.42);
        drift.position.set(x, 0.02, z);
        drift.receiveShadow = true;
        xmasGroup.add(drift);
      });

      // ---- garland + string lights (instanced, twinkling) ----
      const garlandPts: THREE.Vector3[] = [];
      const bulbPts: { pos: THREE.Vector3; color: number }[] = [];
      const bulbPalette = [0xffd27a, 0xffd27a, 0xff5a5f, 0xffd27a, 0xf0b90b, 0xffd27a, 0x2ebd85, 0xffd27a, 0x4f8ff7, 0xffd27a];
      let bulbIdx = 0;
      const addBulb = (pos: THREE.Vector3) => {
        bulbPts.push({ pos, color: bulbPalette[bulbIdx % bulbPalette.length] ?? 0xffd27a });
        bulbIdx += 1;
      };
      // swagged run between two points (sag in the middle of each swag)
      const garlandRun = (from: THREE.Vector3, to: THREE.Vector3, swags: number, sag = 0.2) => {
        const len = from.distanceTo(to);
        const steps = Math.max(4, Math.round(len / 0.17));
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const pos = from.clone().lerp(to, t);
          pos.y -= Math.sin((t * swags % 1) * Math.PI) * sag;
          garlandPts.push(pos);
          if (i % 2 === 0) addBulb(pos.clone().add(new THREE.Vector3(0, -0.07, 0.05)));
        }
      };
      // front edge of every floor slab + roof
      [FLOOR_BASE["2F"], FLOOR_BASE["3F"], FLOOR_BASE["4F"]].forEach((base) => {
        garlandRun(new THREE.Vector3(-7.85, base - 0.24, 2.3), new THREE.Vector3(7.85, base - 0.24, 2.3), 8);
      });
      garlandRun(new THREE.Vector3(-7.9, 13.08, 2.42), new THREE.Vector3(7.9, 13.08, 2.42), 8);
      // left side edges (visible when rotating)
      [FLOOR_BASE["2F"], FLOOR_BASE["3F"], FLOOR_BASE["4F"]].forEach((base) => {
        garlandRun(new THREE.Vector3(-7.98, base - 0.24, 2.2), new THREE.Vector3(-7.98, base - 0.24, -2.5), 3);
      });
      garlandRun(new THREE.Vector3(-7.98, 13.08, 2.35), new THREE.Vector3(-7.98, 13.08, -2.65), 3);
      // door canopy front
      garlandRun(new THREE.Vector3(-1.55, 2.42, 3.14), new THREE.Vector3(1.55, 2.42, 3.14), 2, 0.14);
      // elevator shaft front corners: vertical light strings
      [ELEV_X - 0.62, ELEV_X + 0.62].forEach((x) => {
        for (let y = 0.35; y < 13.2; y += 0.42) {
          garlandPts.push(new THREE.Vector3(x, y, ELEV_Z + 0.68));
          addBulb(new THREE.Vector3(x, y - 0.08, ELEV_Z + 0.73));
        }
      });

      // ---- roof sign board: 节日祝福（按北京时间日期）/ gqy 的金融指挥大楼 · 班次 ----
      const drawXmasSign = (g: CanvasRenderingContext2D) => {
        g.clearRect(0, 0, 1400, 280);
        g.fillStyle = "#0a1830";
        g.beginPath(); g.roundRect(6, 6, 1388, 268, 36); g.fill();
        g.strokeStyle = "#ff8a2a"; g.lineWidth = 7;
        g.beginPath(); g.roundRect(6, 6, 1388, 268, 36); g.stroke();
        g.textAlign = "center";
        g.shadowColor = "rgba(255,170,60,0.95)";
        g.shadowBlur = 34;
        g.fillStyle = "#ffe3ae";
        fitLine(g, xmasGreeting(), 700, 138, 1250, { size: 128, weight: 800 });
        g.shadowBlur = 18;
        g.fillStyle = "#ffd27a";
        fitLine(g, `gqy 的金融指挥大楼 · 北京时间 ${beijingClock()} · ${shiftLabel()}`, 700, 228, 1250, { size: 62, weight: 700 });
        g.shadowBlur = 0;
      };
      const xmasSignTex = canvasTexture(1400, 280, drawXmasSign);
      redrawXmasSign = () => {
        const g = (xmasSignTex.image as HTMLCanvasElement).getContext("2d");
        if (g) { drawXmasSign(g); xmasSignTex.needsUpdate = true; }
      };
      const signBoard = screenPlane(7.8, 1.5, xmasSignTex);
      (signBoard.material as THREE.MeshBasicMaterial).transparent = true;
      place(signBoard, 0.1, 14.18, 1.92);
      xmasGroup.add(signBoard);
      const boardBack = box(7.95, 1.62, 0.12, 0x0d2148);
      place(boardBack, 0.1, 14.18, 1.8);
      xmasGroup.add(boardBack);
      snowBox(8.0, 0.12, 0.24, 0.1, 15.05, 1.82);
      [-3.3, 3.5].forEach((x) => {
        xmasGroup.add(place(box(0.12, 1.0, 0.12, 0x2b4d85, { metal: 0.55, rough: 0.4 }), x, 13.7, 1.78));
      });
      garlandRun(new THREE.Vector3(-3.75, 13.38, 2.02), new THREE.Vector3(3.95, 13.38, 2.02), 5, 0.16);
      const signGlow = new THREE.PointLight(0xffb45e, 13, 11, 1.8);
      signGlow.position.set(0.1, 14.2, 4.6);
      xmasGroup.add(signGlow);

      // roof pines
      [[-6.9, -1.7, 1.55], [-5.7, 1.15, 1.1], [6.95, -1.75, 1.45], [5.85, 1.2, 1.05]].forEach(([x = 0, z = 0, h = 1.5]) => {
        const pine = makePine(h, true);
        pine.position.set(x, 13.34, z);
        xmasGroup.add(pine);
      });

      // ---- big Christmas tree, front-left, BTC coin topper ----
      const treePos = new THREE.Vector3(-6.55, 0, 4.35);
      const bigTree = makePine(4.5, true);
      bigTree.position.copy(treePos);
      xmasGroup.add(bigTree);
      // spiral warm lights around the tree (world coords into the bulb set)
      for (let i = 0; i < 72; i++) {
        const t = i / 72;
        const a = t * Math.PI * 7;
        const r = 1.42 * (1 - t * 0.72);
        addBulb(new THREE.Vector3(
          treePos.x + Math.cos(a) * r,
          0.55 + t * 3.7,
          treePos.z + Math.sin(a) * r,
        ));
      }
      const topper = new THREE.Mesh(
        new THREE.CylinderGeometry(0.44, 0.44, 0.11, 36),
        [
          new THREE.MeshBasicMaterial({ color: 0xd97c10 }),
          new THREE.MeshBasicMaterial({ map: coinTexture() }),
          new THREE.MeshBasicMaterial({ color: 0xf7931a }),
        ],
      );
      topper.rotation.x = Math.PI / 2;
      topper.position.set(treePos.x, 4.95, treePos.z);
      topper.castShadow = false;
      treeCoin = topper;
      xmasGroup.add(topper);
      const treeGlow = new THREE.PointLight(0xffb45e, 17, 9, 1.8);
      treeGlow.position.set(treePos.x + 0.6, 2.4, treePos.z + 1.4);
      xmasGroup.add(treeGlow);
      // gifts under the tree + by the door
      const giftSpecs: [number, number, number, number, number][] = [
        [-7.45, 5.35, 0.55, 0xc0392b, 0xf0b90b], [-6.7, 5.65, 0.42, 0x1e5c3a, 0xffd27a],
        [-5.85, 5.4, 0.5, 0x2456a8, 0xeaf1ff], [-7.6, 4.35, 0.4, 0xf0b90b, 0xc0392b],
        [-5.7, 4.5, 0.36, 0x8e2a4d, 0xffd27a], [1.72, 3.35, 0.4, 0xc0392b, 0xf0b90b],
        [-1.75, 3.4, 0.36, 0x1e5c3a, 0xeaf1ff],
      ];
      giftSpecs.forEach(([x = 0, z = 0, size = 0.4, color = 0xc0392b, ribbon = 0xf0b90b], i) => {
        const gift = makeGift(size, color, ribbon);
        gift.position.set(x, 0, z);
        gift.rotation.y = i * 0.55;
        xmasGroup.add(gift);
      });

      // snowman, street lamps, red carpet, door pines, side pine
      const snowman = makeSnowman();
      snowman.position.set(6.6, 0, 5.05);
      snowman.rotation.y = -0.35;
      xmasGroup.add(snowman);
      [[-5.35, 5.85], [5.5, 5.9]].forEach(([x = 0, z = 0]) => {
        const lamp = makeLampPost();
        lamp.position.set(x, 0, z);
        xmasGroup.add(lamp);
      });
      const carpet = box(1.7, 0.045, 2.7, 0xa8232a, { rough: 0.95 });
      carpet.castShadow = false;
      place(carpet, 0, 0.035, 4.35);
      xmasGroup.add(carpet);
      [-0.8, 0.8].forEach((x) => {
        const trim = box(0.09, 0.055, 2.7, 0xf0b90b, { emissive: 0xf0b90b, emissiveIntensity: 0.35 });
        trim.castShadow = false;
        place(trim, x, 0.04, 4.35);
        xmasGroup.add(trim);
      });
      [-1.95, 1.95].forEach((x) => {
        const pot = new THREE.Mesh(
          new THREE.CylinderGeometry(0.24, 0.19, 0.34, 12),
          new THREE.MeshStandardMaterial({ color: 0x8e2a2a, roughness: 0.8 }),
        );
        pot.position.set(x, 0.17, 2.8);
        xmasGroup.add(pot);
        const pine = makePine(1.25, true);
        pine.position.set(x, 0.3, 2.8);
        xmasGroup.add(pine);
      });
      const sidePine = makePine(2.6, true);
      sidePine.position.set(-7.25, 0, 0.9);
      xmasGroup.add(sidePine);
      const rightPine = makePine(2.1, true);
      rightPine.position.set(7.15, 0, 3.55);
      xmasGroup.add(rightPine);

      // wreath above the door, red bow + berries
      const wreath = new THREE.Group();
      const ringMesh = new THREE.Mesh(
        new THREE.TorusGeometry(0.5, 0.17, 12, 28),
        new THREE.MeshStandardMaterial({ color: PINE_DARK, roughness: 0.95 }),
      );
      ringMesh.castShadow = false;
      wreath.add(ringMesh);
      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2;
        const berry = new THREE.Mesh(
          new THREE.SphereGeometry(0.055, 8, 8),
          new THREE.MeshStandardMaterial({
            color: i % 3 ? 0xd92d20 : 0xffd27a, roughness: 0.35,
            emissive: i % 3 ? 0xd92d20 : 0xffd27a, emissiveIntensity: 0.5,
          }),
        );
        berry.position.set(Math.cos(a) * 0.5, Math.sin(a) * 0.5, 0.16);
        wreath.add(berry);
      }
      const bowMat = new THREE.MeshStandardMaterial({ color: 0xc0392b, roughness: 0.7 });
      [-0.5, 0.5].forEach((rz) => {
        const loop = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.34, 10), bowMat);
        loop.position.set(rz * 0.32, -0.58, 0.14);
        loop.rotation.z = rz * 2.2;
        wreath.add(loop);
      });
      const bowKnot = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), bowMat);
      bowKnot.position.set(0, -0.52, 0.16);
      wreath.add(bowKnot);
      wreath.position.set(0, 3.08, 2.38);
      xmasGroup.add(wreath);

      // mini trees inside, clear of workstations/boards
      const miniSpots: [number, number, number][] = [
        [6.85, FLOOR_BASE["4F"], -1.55], [-6.95, FLOOR_BASE["3F"], -1.5],
        [6.95, FLOOR_BASE["2F"], -1.55], [6.9, 0, 0.55], [-6.95, 0, -1.5],
      ];
      miniSpots.forEach(([x = 0, y = 0, z = 0]) => {
        const pine = makePine(1.15, true);
        pine.position.set(x, y + 0.04, z);
        xmasGroup.add(pine);
      });

      // icicles under the roof front edge
      const icicleGeo = new THREE.ConeGeometry(0.045, 1, 8);
      const icicles = new THREE.InstancedMesh(icicleGeo, snowMat, 44);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < 44; i++) {
        const len = 0.16 + ((i * 37) % 10) / 10 * 0.3;
        dummy.position.set(-7.7 + i * 0.358, 13.02 - len / 2, 2.44);
        dummy.scale.set(1, len, 1);
        dummy.rotation.set(Math.PI, 0, 0);
        dummy.updateMatrix();
        icicles.setMatrixAt(i, dummy.matrix);
      }
      icicles.castShadow = false;
      xmasGroup.add(icicles);

      // build the instanced garland + twinkling bulbs
      const garland = new THREE.InstancedMesh(
        new THREE.SphereGeometry(0.085, 8, 6),
        new THREE.MeshStandardMaterial({ roughness: 0.95 }),
        garlandPts.length,
      );
      garlandPts.forEach((pos, i) => {
        dummy.position.copy(pos);
        dummy.scale.setScalar(1);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        garland.setMatrixAt(i, dummy.matrix);
        garland.setColorAt(i, new THREE.Color(i % 2 ? PINE : PINE_DARK));
      });
      garland.castShadow = false;
      xmasGroup.add(garland);
      [0, 1].forEach((parity) => {
        const subset = bulbPts.filter((_, i) => i % 2 === parity);
        const mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
        twinkleMats.push(mat);
        const bulbs = new THREE.InstancedMesh(new THREE.SphereGeometry(0.066, 10, 8), mat, subset.length);
        subset.forEach((b, i) => {
          dummy.position.copy(b.pos);
          dummy.scale.setScalar(1);
          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          bulbs.setMatrixAt(i, dummy.matrix);
          bulbs.setColorAt(i, new THREE.Color(b.color));
        });
        bulbs.castShadow = false;
        xmasGroup.add(bulbs);
      });

      // falling snow
      const SNOW_COUNT = 750;
      const snowPos = new Float32Array(SNOW_COUNT * 3);
      const speeds = new Float32Array(SNOW_COUNT);
      for (let i = 0; i < SNOW_COUNT; i++) {
        snowPos[i * 3] = (Math.random() - 0.5) * 30;
        snowPos[i * 3 + 1] = Math.random() * 17;
        snowPos[i * 3 + 2] = -7 + Math.random() * 18;
        speeds[i] = 0.55 + Math.random() * 0.9;
      }
      const snowGeo = new THREE.BufferGeometry();
      snowGeo.setAttribute("position", new THREE.BufferAttribute(snowPos, 3));
      const points = new THREE.Points(snowGeo, new THREE.PointsMaterial({
        size: 0.16, map: starTex, transparent: true, opacity: 0.9,
        depthWrite: false, color: 0xffffff,
      }));
      points.renderOrder = 8;
      snowfall = { points, speeds };
      xmasGroup.add(points);
    }

    // ---------- characters ----------
    const workstationGroups: THREE.Group[] = [];
    const chars: CharState[] = stateRef.current.crew.map((input, i) => {
      const rig = makeCharacter(input.color, input.name);
      const hat = makeSantaHat();
      hat.visible = xmas;
      rig.head.add(hat);
      santaHats.push(hat);
      const area = WALK[input.name] ?? { x: [-3, 3] as [number, number], z: [0, 1.6] as [number, number], speed: 0.6 };
      const base = FLOOR_BASE[input.floor];
      const ws = WORKSTATIONS[input.name];
      const seat = ws
        ? new THREE.Vector3(ws.x, base, ws.z + (input.name === "gqy" ? 0.92 : 0.58))
        : new THREE.Vector3(0, base, 1);
      if (ws) {
        const station = makeWorkstation(input.name, input.color, screen, register);
        if (input.name === "gqy") station.scale.setScalar(1.48);
        place(station, ws.x, base, ws.z);
        station.userData.crewId = input.id;
        station.userData.kind = "desk";
        station.userData.baseScale = station.scale.x;
        scene.add(station);
        workstationGroups.push(station);
      }
      const startSeated = i % 2 === 0;
      const startX = area.x[0] + ((i * 37) % 10) / 10 * (area.x[1] - area.x[0]);
      const startZ = area.z[0] + ((i * 53) % 10) / 10 * (area.z[1] - area.z[0]);
      const pos = startSeated ? seat.clone() : new THREE.Vector3(startX, base, startZ);
      rig.group.position.copy(pos);
      rig.group.userData.crewId = input.id;
      rig.group.userData.kind = "char";
      rig.group.userData.baseScale = 1;
      scene.add(rig.group);
      return {
        input, rig, pos, seat,
        target: pos.clone(),
        mode: startSeated ? ("sit" as const) : ("idle" as const),
        timer: 2.5 + i * 1.3,
        phase: i * 1.7,
        heading: startSeated ? Math.PI : 0.4,
      };
    });

    // ---------- elevator controller ----------
    type FloorKey = keyof typeof FLOOR_BASE;
    const FLOOR_KEYS: FloorKey[] = ["1F", "2F", "3F", "4F"];
    interface Trip {
      char: CharState; from: FloorKey; to: FloorKey; phase: string;
      dest: THREE.Vector3; returning: boolean; stay: number;
      patrolQueue?: FloorKey[]; route?: THREE.Vector3[]; routeIdx?: number; pause?: number;
    }
    let lastPatrolStatus: string | null = null;
    const setPatrolStatus = (status: string | null) => {
      if (status !== lastPatrolStatus) {
        lastPatrolStatus = status;
        stateRef.current.onPatrolStatus?.(status);
      }
    };
    // predefined safe aisles: lanes/points chosen in gaps between workstations
    const patrolRoute = (f: FloorKey): THREE.Vector3[] => {
      const y = FLOOR_BASE[f];
      if (f === "3F") return [new THREE.Vector3(-4.2, y, 1.35), new THREE.Vector3(-0.4, y, 1.45), new THREE.Vector3(2.9, y, 1.45)];
      if (f === "2F") return [new THREE.Vector3(-3.5, y, -0.15), new THREE.Vector3(-0.4, y, -0.15), new THREE.Vector3(2.85, y, -0.15)];
      return [new THREE.Vector3(-6.2, y, 1.55), new THREE.Vector3(-0.9, y, 1.55), new THREE.Vector3(5.9, y, 1.55)];
    };
    let cabinY = 0;
    let doorOpen = 0;
    let trip: Trip | null = null;
    let elevCooldown = 5;
    // furniture obstacles so characters never walk through chairs/desks/bed
    const obstacles: { x: number; z: number; r: number; base: number; owner?: string }[] = [];
    for (const c of chars) {
      const ws = WORKSTATIONS[c.input.name];
      if (!ws) continue;
      const base = FLOOR_BASE[c.input.floor];
      const sc = c.input.name === "gqy" ? 1.48 : 1;
      obstacles.push({ x: ws.x, z: ws.z, r: 0.72 * sc, base, owner: c.input.name });
      obstacles.push({ x: ws.x, z: ws.z + 0.8 * sc, r: 0.42 * sc, base, owner: c.input.name });
    }
    obstacles.push(
      { x: -6.95, z: 0.55, r: 1.0, base: FLOOR_BASE["4F"] }, // boss bed (vertical, left wall)
      { x: -4.7, z: 1.45, r: 0.95, base: FLOOR_BASE["1F"] }, // meeting table
      { x: 5.72, z: -1.1, r: 0.85, base: FLOOR_BASE["1F"] }, // sofa
      { x: -3.6, z: 0.85, r: 0.95, base: FLOOR_BASE["1F"] }, // fed board
      { x: 3.05, z: 0.85, r: 0.8, base: FLOOR_BASE["1F"] }, // calendar board
    );
    const steer = (c: CharState, dir: THREE.Vector3, targetDist: number): THREE.Vector3 => {
      void c; void targetDist;
      return dir; // pass-through by user request: characters never get stuck on furniture
      const out = dir.clone();
      for (const o of obstacles) {
        if (Math.abs(c.pos.y - o.base) > 0.6) continue;
        if (o.owner === c.input.name && targetDist < 1.05) continue; // final approach to own seat
        const dx = c.pos.x - o.x;
        const dz = c.pos.z - o.z;
        const d = Math.hypot(dx, dz);
        const range = o.r + 0.55;
        if (d > 0.001 && d < range) {
          const w = 1.5 * (1 - d / range);
          out.x += (dx / d) * w;
          out.z += (dz / d) * w;
          // tangential slide: keep moving around the obstacle, never head-on stall
          const tx = -dz / d;
          const tz = dx / d;
          const side = tx * dir.x + tz * dir.z >= 0 ? 1 : -1;
          out.x += tx * side * w * 1.4;
          out.z += tz * side * w * 1.4;
        }
      }
      for (const other of chars) {
        if (other === c || Math.abs(other.pos.y - c.pos.y) > 0.6) continue;
        const dx = c.pos.x - other.pos.x;
        const dz = c.pos.z - other.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.001 && d < 0.66) {
          const w = 1.6 * (1 - d / 0.66);
          out.x += (dx / d) * w;
          out.z += (dz / d) * w;
        }
      }
      out.y = 0;
      return out.lengthSq() > 0.0001 ? out.normalize() : dir;
    };
    // hard collision: project out of furniture circles so nobody clips or wedges inside
    const collide = (c: CharState, allowOwn: boolean) => {
      void allowOwn;
      // pass-through: only keep characters inside the floor plate / elevator reach
      c.pos.x = THREE.MathUtils.clamp(c.pos.x, -7.3, 8.55);
      c.pos.z = THREE.MathUtils.clamp(c.pos.z, -1.9, 1.85);
      return;
      for (const o of obstacles) {
        if (Math.abs(c.pos.y - o.base) > 0.6) continue;
        if (allowOwn && o.owner === c.input.name) continue;
        const dx = c.pos.x - o.x;
        const dz = c.pos.z - o.z;
        const d = Math.hypot(dx, dz);
        const min = o.r + 0.18;
        if (d > 0.001 && d < min) {
          c.pos.x = o.x + (dx / d) * min;
          c.pos.z = o.z + (dz / d) * min;
        }
      }
      // keep inside floor plate
      c.pos.x = THREE.MathUtils.clamp(c.pos.x, -7.3, 8.55); // 7.05 allows elevator cabin entry
      c.pos.z = THREE.MathUtils.clamp(c.pos.z, -1.7, 1.72);
    };
    const moveToward = (c: CharState, target: THREE.Vector3, speed: number, dt: number): boolean => {
      const dir = target.clone().sub(c.pos);
      dir.y = 0;
      const dist = dir.length();
      c.tripWalking = dist >= 0.07;
      if (dist < 0.07) { c.pos.x = target.x; c.pos.z = target.z; return true; }
      dir.normalize();
      const steered = steer(c, dir, dist);
      c.pos.addScaledVector(steered, Math.min(dist, speed * dt));
      collide(c, false);
      const want = Math.atan2(steered.x, steered.z);
      let diff = want - c.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      c.heading += diff * Math.min(1, dt * 7);
      return false;
    };
    const moveCabin = (targetY: number, dt: number): boolean => {
      const diff = targetY - cabinY;
      if (Math.abs(diff) < 0.02) { cabinY = targetY; return true; }
      cabinY += diff * Math.min(1, dt * 1.7);
      return false;
    };
    const updateElevator = (dt: number) => {
      cabin.position.y = cabinY;
      doorL.position.z = -(0.27 + doorOpen * 0.44);
      doorR.position.z = 0.27 + doorOpen * 0.44;
      let nearest = 0;
      FLOOR_KEYS.forEach((f, i) => {
        if (Math.abs(FLOOR_BASE[f] - cabinY) < Math.abs(FLOOR_BASE[FLOOR_KEYS[nearest] ?? "1F"] - cabinY)) nearest = i;
      });
      indicatorMats.forEach((m, i) => m.color.setHex(i === nearest ? 0xff8a2a : 0x2b4d85));
      if (reduced) return;
      if (!trip) { elevCooldown -= dt; return; }
      const c = trip.char;
      if (trip.route && trip.phase !== "visit") {
        setPatrolStatus(trip.returning ? "巡查完 · 回工位" : `乘电梯去 ${trip.to}`);
      }
      const fromBase = FLOOR_BASE[trip.from];
      const toBase = FLOOR_BASE[trip.to];
      switch (trip.phase) {
        case "walkToDoor":
          if (moveToward(c, new THREE.Vector3(6.9, fromBase, ELEV_Z), 0.85, dt)) trip.phase = "cabinCome";
          break;
        case "cabinCome":
          c.tripWalking = false;
          if (moveCabin(fromBase, dt)) trip.phase = "open1";
          break;
        case "open1":
          doorOpen = Math.min(1, doorOpen + dt * 2.2);
          if (doorOpen >= 1) trip.phase = "board";
          break;
        case "board":
          if (moveToward(c, new THREE.Vector3(ELEV_X, fromBase, ELEV_Z), 0.7, dt)) trip.phase = "close1";
          break;
        case "close1":
          c.tripWalking = false;
          doorOpen = Math.max(0, doorOpen - dt * 2.2);
          if (doorOpen <= 0) trip.phase = "ride";
          break;
        case "ride": {
          const done = moveCabin(toBase, dt);
          c.pos.set(ELEV_X, cabinY, ELEV_Z);
          c.heading += (Math.PI / 2 - c.heading) * Math.min(1, dt * 4);
          if (done) trip.phase = "open2";
          break;
        }
        case "open2":
          doorOpen = Math.min(1, doorOpen + dt * 2.2);
          if (doorOpen >= 1) trip.phase = "exit";
          break;
        case "exit":
          c.pos.y = toBase;
          if (moveToward(c, new THREE.Vector3(6.9, toBase, ELEV_Z), 0.8, dt)) trip.phase = "close2";
          break;
        case "close2":
          doorOpen = Math.max(0, doorOpen - dt * 2.2);
          if (doorOpen <= 0) {
            if (trip.returning) {
              setPatrolStatus(null);
              c.mode = "toDesk";
              c.target.copy(c.seat);
              trip = null;
              elevCooldown = 9 + Math.random() * 8;
            } else {
              trip.phase = "visit";
              trip.stay = 4.5 + Math.random() * 3.5;
            }
          }
          break;
        case "visit": {
          if (trip.route) {
            setPatrolStatus(`巡查 ${trip.to} 中`);
            const point = trip.route[trip.routeIdx ?? 0];
            if (!point) {
              // route done: next patrol floor, or head home
              const nextFloor = trip.patrolQueue?.shift();
              if (nextFloor) {
                trip.from = trip.to;
                trip.to = nextFloor;
                trip.route = patrolRoute(nextFloor);
                trip.routeIdx = 0;
                trip.phase = "walkToDoor";
              } else if (trip.to !== c.input.floor) {
                trip.from = trip.to;
                trip.to = c.input.floor;
                trip.returning = true;
                trip.route = undefined;
                trip.phase = "walkToDoor";
              } else {
                setPatrolStatus(null);
                c.mode = "toDesk";
                c.target.copy(c.seat);
                trip = null;
                elevCooldown = 6 + Math.random() * 6;
              }
            } else if ((trip.pause ?? 0) > 0) {
              c.tripWalking = false;
              trip.pause = (trip.pause ?? 0) - dt;
              if (trip.pause <= 0) trip.routeIdx = (trip.routeIdx ?? 0) + 1;
            } else if (moveToward(c, point, 0.85, dt)) {
              trip.pause = 1.1; // pause as if checking screens
            }
          } else if (moveToward(c, trip.dest, 0.75, dt)) {
            c.tripWalking = false;
            trip.stay -= dt;
            if (trip.stay <= 0) {
              const tmp = trip.from;
              trip.from = trip.to;
              trip.to = tmp;
              trip.returning = true;
              trip.phase = "walkToDoor";
            }
          }
          break;
        }
        default:
          break;
      }
    };

    // ---------- camera + interaction ----------
    let az = 0.2;
    let el = 0.1;
    let pinchZoom = 1;
    let camDist = 22;
    let camTargetY = FLOOR_CENTER_Y.all;
    let camTargetX = 0.75;
    let camTargetZ = 0;
    let fitDist = 22;
    const pointers = new Map<number, { x: number; y: number }>();
    let downAt: { x: number; y: number; t: number } | null = null;
    let pinchStart = 0;
    let dragging = false;

    const elDom = renderer.domElement;
    const onPointerDown = (e: PointerEvent) => {
      elDom.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) downAt = { x: e.clientX, y: e.clientY, t: performance.now() };
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        if (a && b) pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
      }
      dragging = true;
    };
    let hovered: THREE.Object3D | null = null;
    const raycaster = new THREE.Raycaster();
    const onPointerMove = (e: PointerEvent) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) {
        // hover highlight on workstations / monitors / characters (desktop)
        if (e.pointerType === "mouse") {
          const rect = elDom.getBoundingClientRect();
          const ndc = new THREE.Vector2(
            ((e.clientX - rect.left) / rect.width) * 2 - 1,
            -((e.clientY - rect.top) / rect.height) * 2 + 1,
          );
          raycaster.setFromCamera(ndc, camera);
          const hits = raycaster.intersectObjects(
            [...chars.map((c) => c.rig.group), ...workstationGroups, elevatorGroup], true,
          );
          const hitObj = hits[0]?.object ?? null;
          let root: THREE.Object3D | null = hitObj;
          while (root && !root.userData.crewId && !root.userData.elevator) root = root.parent;
          if (root?.userData.elevator) root = null;
          if (hovered && hovered !== root) hovered.scale.setScalar(Number(hovered.userData.baseScale ?? 1));
          hovered = root;
          if (hovered) hovered.scale.setScalar(Number(hovered.userData.baseScale ?? 1) * 1.045);
          elDom.style.cursor = root ? "pointer" : "grab";
        }
        return;
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        if (a && b && pinchStart > 0) {
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          pinchZoom = THREE.MathUtils.clamp(pinchZoom * (d / pinchStart), 0.55, 2.4);
          pinchStart = d;
        }
        return;
      }
      az = THREE.MathUtils.clamp(az - (e.clientX - prev.x) * 0.005, -0.25, 0.85);
      el = THREE.MathUtils.clamp(el + (e.clientY - prev.y) * 0.004, -0.02, 0.68);
    };
    const onPointerUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size === 0) dragging = false;
      if (downAt && performance.now() - downAt.t < 350
        && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 7) {
        const rect = elDom.getBoundingClientRect();
        const ndc = new THREE.Vector2(
          ((e.clientX - rect.left) / rect.width) * 2 - 1,
          -((e.clientY - rect.top) / rect.height) * 2 + 1,
        );
        raycaster.setFromCamera(ndc, camera);
        const hits = raycaster.intersectObjects([...chars.map((c) => c.rig.group), ...workstationGroups, elevatorGroup], true);
        const resolve = (h: THREE.Intersection) => {
          let obj: THREE.Object3D | null = h.object;
          while (obj && !obj.userData.crewId && !obj.userData.elevator) obj = obj.parent;
          return obj ? { obj, dist: h.distance } : null;
        };
        let picked = hits[0] ? resolve(hits[0]) : null;
        // Clicking a monitor/desk often ray-hits the seated character first,
        // which used to trigger follow (camera then leaves with the patrol).
        // If that character's own desk is right behind them, it's a desk click.
        if (picked?.obj.userData.kind === "char") {
          for (const h of hits.slice(1)) {
            if (h.distance > picked.dist + 1.0) break;
            const r = resolve(h);
            if (r?.obj.userData.kind === "desk" && r.obj.userData.crewId === picked.obj.userData.crewId) {
              picked = r;
              break;
            }
          }
        }
        if (picked?.obj.userData.elevator) stateRef.current.onSelect("__elevator");
        else if (picked?.obj.userData.crewId) stateRef.current.onSelect(String(picked.obj.userData.crewId), picked.obj.userData.kind === "char" ? "follow" : "desk");
        else stateRef.current.onSelect("__none");
      }
      downAt = null;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      pinchZoom = THREE.MathUtils.clamp(pinchZoom * (e.deltaY < 0 ? 1.09 : 0.92), 0.55, 2.4);
    };
    elDom.addEventListener("pointerdown", onPointerDown);
    elDom.addEventListener("pointermove", onPointerMove);
    elDom.addEventListener("pointerup", onPointerUp);
    elDom.addEventListener("pointercancel", onPointerUp);
    elDom.addEventListener("wheel", onWheel, { passive: false });
    const onPointerLeave = () => {
      if (hovered) hovered.scale.setScalar(Number(hovered.userData.baseScale ?? 1));
      hovered = null;
      elDom.style.cursor = "grab";
    };
    elDom.addEventListener("pointerleave", onPointerLeave);

    const resize = () => {
      const w = mount.clientWidth || 1;
      const h = mount.clientHeight || 1;
      renderer.setSize(w, h);
      const aspect = w / h;
      camera.aspect = aspect;
      camera.fov = aspect < 1 ? 47 : 39;
      camera.updateProjectionMatrix();
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      fitRecompute = () => {
        fitDist = xmas
          ? Math.max(9.55 / tanHalf, 11.3 / (tanHalf * aspect))
          : Math.max(8.35 / tanHalf, 10.4 / (tanHalf * aspect)); // building fills canvas, small margins
      };
      fitRecompute();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(mount);

    // ---------- animation ----------
    const clock = new THREE.Clock();
    const bubbleStyleCache = new Map<string, { x: number; y: number; opacity: string; pointerEvents: string; zIndex: string }>();
    let disposed = false;
    let raf = 0;
    let elapsed = 0;
    const headWorld = new THREE.Vector3();
    const projected = new THREE.Vector3();

    let running = false;
    const tick = () => {
      if (disposed) return;
      if (document.hidden) { running = false; return; }
      const dt = Math.min(clock.getDelta(), 0.05);
      elapsed += dt;
      const { floor: curFloor, zoom: zoomProp } = stateRef.current;

      updateElevator(dt);

      // characters
      for (const c of chars) {
        const area = WALK[c.input.name] ?? { x: [-3, 3] as [number, number], z: [0, 1.6] as [number, number], speed: 0.6 };
        c.phase += dt * (c.mode === "walk" ? 9 : 2.2);
        if (!reduced) {
          c.timer -= dt;
          if (c.mode === "sit" && c.timer <= 0) {
            // only 快速检查 rides the elevator, patrolling 1F-3F
            if (!trip && c.input.name === "快速检查" && elevCooldown <= 0) {
              trip = {
                char: c, from: c.input.floor, to: "3F", phase: "walkToDoor",
                dest: new THREE.Vector3(0, FLOOR_BASE["3F"], 1.35),
                returning: false, stay: 0,
                patrolQueue: ["1F", "2F"], route: patrolRoute("3F"), routeIdx: 0, pause: 0,
              };
              c.mode = "trip";
              setPatrolStatus("乘电梯去 3F");
            } else {
              // everyone else stays on their own floor; only 快速检查 rides the elevator
            // get up and wander to a point clear of furniture
            for (let tries = 0; tries < 12; tries++) {
              c.target.set(
                THREE.MathUtils.lerp(area.x[0], area.x[1], Math.random()),
                FLOOR_BASE[c.input.floor],
                THREE.MathUtils.lerp(area.z[0], area.z[1], Math.random()),
              );
              const blocked = obstacles.some((o) =>
                Math.abs(FLOOR_BASE[c.input.floor] - o.base) <= 0.6 &&
                Math.hypot(c.target.x - o.x, c.target.z - o.z) < o.r + 0.35);
              if (!blocked) break;
            }
            c.mode = "walk";
            }
          } else if (c.mode === "idle" && c.timer <= 0) {
            c.target.copy(c.seat);
            c.mode = "toDesk";
          } else if (c.mode === "walk" || c.mode === "toDesk") {
            // unstuck: if barely moved for a while, sidestep to a fresh target
            const moved = Math.hypot(c.pos.x - (c.lastX ?? c.pos.x), c.pos.z - (c.lastZ ?? c.pos.z));
            c.lastX = c.pos.x; c.lastZ = c.pos.z;
            c.stuckTimer = moved < 0.004 ? (c.stuckTimer ?? 0) + dt : 0;
            if ((c.stuckTimer ?? 0) > 1.4) {
              c.stuckTimer = 0;
              c.target.set(
                THREE.MathUtils.lerp(area.x[0], area.x[1], Math.random()),
                FLOOR_BASE[c.input.floor],
                THREE.MathUtils.lerp(area.z[0], area.z[1], Math.random()),
              );
              if (c.mode === "toDesk") c.mode = "walk";
            }
            const dir = c.target.clone().sub(c.pos);
            dir.y = 0;
            const dist = dir.length();
            if (dist < 0.08) {
              if (c.mode === "toDesk") {
                c.pos.copy(c.seat);
                c.mode = "sit";
                c.timer = 5 + Math.random() * 6;
              } else {
                c.mode = "idle";
                c.timer = 1.8 + Math.random() * 3.2;
              }
            } else {
              dir.normalize();
              const steered = steer(c, dir, dist);
              c.pos.addScaledVector(steered, Math.min(dist, area.speed * dt));
              collide(c, c.mode === "toDesk" && dist < 1.05);
              const want = Math.atan2(steered.x, steered.z);
              let diff = want - c.heading;
              while (diff > Math.PI) diff -= Math.PI * 2;
              while (diff < -Math.PI) diff += Math.PI * 2;
              c.heading += diff * Math.min(1, dt * 7);
            }
          }
          if (c.mode === "sit") {
            let diff = Math.PI - c.heading;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            c.heading += diff * Math.min(1, dt * 5);
          }
        }
        const walking = ((c.mode === "walk" || c.mode === "toDesk") || (c.mode === "trip" && c.tripWalking)) && !reduced;
        const sitting = c.mode === "sit";
        if (c.rig.trayGroup) c.rig.trayGroup.visible = !sitting;
        const swing = walking ? Math.sin(c.phase) * 0.62 : 0;
        const legTargetL = sitting ? -1.25 : swing;
        const legTargetR = sitting ? -1.25 : -swing;
        c.rig.legL.rotation.x += (legTargetL - c.rig.legL.rotation.x) * Math.min(1, dt * 10);
        c.rig.legR.rotation.x += (legTargetR - c.rig.legR.rotation.x) * Math.min(1, dt * 10);
        if (sitting && !reduced) {
          // typing at their own workstation
          c.rig.armL.rotation.x = -0.72 + Math.sin(c.phase * 3.1) * 0.1;
          c.rig.armR.rotation.x = -0.72 + Math.cos(c.phase * 2.7) * 0.1;
        } else {
          const armSwing = walking ? Math.sin(c.phase) * 0.5 : Math.sin(c.phase) * 0.07;
          c.rig.armL.rotation.x = -armSwing;
          c.rig.armR.rotation.x = armSwing;
        }
        const bob = reduced ? 0 : walking ? Math.abs(Math.sin(c.phase)) * 0.055 : Math.sin(c.phase) * 0.018;
        const seatDrop = sitting ? -0.16 : 0;
        c.rig.body.position.y += (seatDrop - c.rig.body.position.y) * Math.min(1, dt * 8);
        c.rig.group.position.set(c.pos.x, c.pos.y + bob, c.pos.z);
        c.rig.group.rotation.y = c.heading;
        c.rig.head.rotation.y = reduced ? 0 : Math.sin(elapsed * 0.7 + c.phase * 0.3) * (walking ? 0.08 : 0.32);
        c.rig.head.rotation.z = reduced ? 0 : Math.sin(c.phase * 0.5) * 0.045;
      }

      // guards: small patrol steps + periodic salute
      if (!reduced) {
        guards.forEach((gd) => {
          const t = elapsed + gd.phase;
          gd.rig.group.position.x = gd.x + Math.sin(t * 0.45) * 0.22;
          gd.rig.group.rotation.y = Math.cos(t * 0.45) > 0 ? 0.5 : -0.5;
          const salute = Math.sin(t * 0.8) > 0.82;
          gd.rig.armR.rotation.x += ((salute ? -2.5 : 0) - gd.rig.armR.rotation.x) * Math.min(1, dt * 8);
          gd.rig.body.position.y = Math.abs(Math.sin(t * 2.2)) * 0.02;
        });
      }

      // hearts when girlfriend is near the boss
      const gf = chars.find((c) => c.input.name === "性感女秘书");
      const boss = chars.find((c) => c.input.name === "gqy");
      if (gf && boss && !reduced) {
        const near = gf.pos.distanceTo(boss.pos) < 2.6;
        hearts.forEach((h, i) => {
          h.visible = near;
          if (near) {
            const t = (elapsed * 0.55 + i / hearts.length) % 1;
            h.position.set(
              (gf.pos.x + boss.pos.x) / 2 + Math.sin(elapsed * 2 + i * 2.1) * 0.28,
              Math.max(gf.pos.y, boss.pos.y) + 1.55 + t * 0.85,
              (gf.pos.z + boss.pos.z) / 2,
            );
            const sc = 0.16 + t * 0.14;
            h.scale.set(sc, sc, 1);
            (h.material as THREE.MeshBasicMaterial).opacity = 0.95 - t * 0.75;
          }
        });
      }

      // beacon blink + coin slow spin
      beaconMat.color.setScalar(0).offsetHSL(0, 0, 0);
      beaconMat.color.setHex(Math.sin(elapsed * 2.6) > 0.2 ? 0xff5a5f : 0x7a1f24);
      if (!reduced) coin.rotation.z = Math.sin(elapsed * 0.6) * 0.14;

      // Christmas layer animation: twinkling bulbs, falling snow, BTC topper
      if (xmasGroup.visible) {
        if (!reduced) {
          twinkleMats.forEach((m, i) => {
            const v = 0.82 + 0.38 * Math.sin(elapsed * 3.1 + i * Math.PI);
            m.color.setRGB(v, v, v);
          });
          if (treeCoin) treeCoin.rotation.z = Math.sin(elapsed * 0.6) * 0.14;
          if (snowfall) {
            const pos = snowfall.points.geometry.getAttribute("position") as THREE.BufferAttribute;
            const arr = pos.array as Float32Array;
            for (let i = 0; i < snowfall.speeds.length; i++) {
              let y = (arr[i * 3 + 1] ?? 0) - (snowfall.speeds[i] ?? 0.8) * dt;
              if (y < -0.2) y = 16.5 + Math.random() * 1.5;
              arr[i * 3 + 1] = y;
              arr[i * 3] = (arr[i * 3] ?? 0) + Math.sin(elapsed * 0.9 + i) * dt * 0.18;
            }
            pos.needsUpdate = true;
          }
        } else {
          twinkleMats.forEach((m) => m.color.setRGB(1, 1, 1));
        }
      }

      // camera: follows the selected character (incl. elevator rides),
      // otherwise frames the chosen floor / whole building
      const sway = reduced || dragging ? 0 : Math.sin(elapsed * 0.22) * 0.035;
      const followId = stateRef.current.crew.find((c) => c.follow)?.id;
      const followChar = followId ? chars.find((c) => c.input.id === followId) : undefined;
      const deskId = !followChar ? stateRef.current.crew.find((c) => c.focusDesk)?.id : undefined;
      const deskChar = deskId ? chars.find((c) => c.input.id === deskId) : undefined;
      const deskWs = deskChar ? WORKSTATIONS[deskChar.input.name] : undefined;
      const wantDist = (followChar || deskWs ? fitDist * 0.42 : curFloor === "all" ? fitDist : fitDist * 0.6) / (zoomProp * pinchZoom);
      const wantX = followChar ? followChar.pos.x : deskWs ? deskWs.x : 0.55;
      // Desk focus uses the workstation's home floor height (seat.y), never the
      // character's current position — 快速检查 patrols 1F-3F, so pos.y would
      // yank the camera to whatever floor he is on instead of his desk.
      const wantY = followChar ? followChar.pos.y + 0.95 : deskChar ? deskChar.seat.y + 0.85 : curFloor === "all" && xmas ? 6.55 : FLOOR_CENTER_Y[curFloor];
      const wantZ = followChar ? followChar.pos.z : deskWs ? deskWs.z : 0;
      const k = Math.min(1, dt * (followChar ? 5 : deskWs ? 3.2 : 3.2));
      camDist += (wantDist - camDist) * k;
      camTargetX += (wantX - camTargetX) * k;
      camTargetY += (wantY - camTargetY) * k;
      camTargetZ += (wantZ - camTargetZ) * k;
      const a = az + sway;
      camera.position.set(
        camTargetX + Math.sin(a) * Math.cos(el) * camDist,
        camTargetY + Math.sin(el) * camDist,
        camTargetZ + Math.cos(a) * Math.cos(el) * camDist,
      );
      camera.lookAt(camTargetX, camTargetY, camTargetZ);

      renderer.render(scene, camera);

      // project bubbles, then de-overlap so labels never stack
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      const placed: { id: string; btn: HTMLButtonElement; x: number; y: number; bw: number; bh: number; behind: boolean; expanded: boolean; z: number }[] = [];
      for (const c of chars) {
        const btn = bubbleRefs.current.get(c.input.id);
        if (!btn) continue;
        headWorld.set(c.pos.x, c.pos.y + 1.66, c.pos.z);
        projected.copy(headWorld).project(camera);
        const behind = projected.z > 1 || projected.z < -1;
        const bw = btn.offsetWidth;
        const bh = btn.offsetHeight;
        const half = bw / 2 + 4;
        const x = THREE.MathUtils.clamp((projected.x * 0.5 + 0.5) * w, half, Math.max(half, w - half));
        const y = Math.max(30, (-projected.y * 0.5 + 0.5) * h - 14);
        placed.push({ id: c.input.id, btn, x, y, bw, bh, behind, expanded: btn.dataset.expanded === "1", z: projected.z });
      }
      for (let iter = 0; iter < 6; iter++) {
          for (let i = 0; i < placed.length; i++) {
            for (let j = i + 1; j < placed.length; j++) {
              const a = placed[i]!;
              const b = placed[j]!;
              if (a.behind || b.behind) continue;
              const overlapX = (a.bw + b.bw) / 2 + 4 - Math.abs(a.x - b.x);
              const overlapY = (a.bh + b.bh) / 2 + 3 - Math.abs(a.y - b.y);
              if (overlapX > 0 && overlapY > 0) {
                if (overlapY <= overlapX) {
                  const push = overlapY / 2 + 1;
                  if (a.y <= b.y) { a.y -= push; b.y += push * 0.4; } else { b.y -= push; a.y += push * 0.4; }
                } else {
                  const push = overlapX / 2 + 1;
                  if (a.x <= b.x) { a.x -= push; b.x += push; } else { b.x -= push; a.x += push; }
                }
              }
            }
          }
      }
      for (const p of placed) {
        // Write DOM styles only when the rounded value actually changed,
        // instead of every frame for every bubble.
        const rx = Math.round(p.x);
        const ry = Math.round(p.y);
        const opacity = p.behind ? "0" : p.expanded ? "1" : curFloor === "all" ? "0.5" : "0.88";
        const pointerEvents = p.behind ? "none" : "";
        const zIndex = String(20 + Math.round((1 - p.z) * 10));
        const prev = bubbleStyleCache.get(p.id);
        if (!prev || prev.x !== rx || prev.y !== ry) {
          p.btn.style.transform = `translate(-50%, -100%) translate(${rx}px, ${ry}px)`;
        }
        if (!prev || prev.opacity !== opacity) p.btn.style.opacity = opacity;
        if (!prev || prev.pointerEvents !== pointerEvents) p.btn.style.pointerEvents = pointerEvents;
        if (!prev || prev.zIndex !== zIndex) p.btn.style.zIndex = zIndex;
        bubbleStyleCache.set(p.id, { x: rx, y: ry, opacity, pointerEvents, zIndex });
      }
      raf = requestAnimationFrame(tick);
    };
    const start = () => {
      if (running || document.hidden) return;
      running = true;
      clock.getDelta(); // swallow the hidden gap
      raf = requestAnimationFrame(tick);
    };
    const onVisibility = () => { if (!document.hidden) start(); };
    document.addEventListener("visibilitychange", onVisibility);
    start();

    // Cleanup inventory: signTimer interval, visibilitychange listener,
    // RAF loop, ResizeObserver, and all pointer/wheel listeners are
    // released here; `disposed` also stops any already-queued tick.
    return () => {
      disposed = true;
      running = false;
      applyThemeRef.current = null;
      applyChristmasRef.current = null;
      stateRef.current.onPatrolStatus?.(null);
      window.clearInterval(signTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      cancelAnimationFrame(raf);
      if (redrawRef.current === redrawables) redrawRef.current = [];
      ro.disconnect();
      elDom.removeEventListener("pointerdown", onPointerDown);
      elDom.removeEventListener("pointermove", onPointerMove);
      elDom.removeEventListener("pointerup", onPointerUp);
      elDom.removeEventListener("pointercancel", onPointerUp);
      elDom.removeEventListener("wheel", onWheel);
      elDom.removeEventListener("pointerleave", onPointerLeave);
      // Geometries/materials/textures are shared across meshes (box caches,
      // tower texture, …): collect first, dispose each exactly once.
      const geometries = new Set<THREE.BufferGeometry>();
      const materials = new Set<THREE.Material>();
      const textures = new Set<THREE.Texture>();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.geometry) geometries.add(mesh.geometry);
        const mat = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        const mats = Array.isArray(mat) ? mat : mat ? [mat] : [];
        mats.forEach((m) => {
          materials.add(m);
          // Every texture slot, not just map, so future materials with
          // emissive/normal/etc. maps don't leak GPU textures.
          const slots = m as unknown as Record<string, unknown>;
          for (const key of [
            "map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap",
            "aoMap", "bumpMap", "displacementMap", "alphaMap", "envMap", "lightMap",
          ]) {
            const tex = slots[key];
            if (tex instanceof THREE.Texture) textures.add(tex);
          }
        });
      });
      // Include cache entries not currently in the scene graph.
      boxGeoCache.forEach((g) => geometries.add(g));
      boxMatCache.forEach((m) => materials.add(m));
      textures.forEach((t) => t.dispose());
      materials.forEach((m) => m.dispose());
      geometries.forEach((g) => g.dispose());
      boxGeoCache.clear();
      boxMatCache.clear();
      renderer.dispose();
      mount.removeChild(renderer.domElement);
    };
    // Built once; day/night and data updates apply in place below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Day/night switch: update lights/fog/themed materials in place.
  useEffect(() => {
    applyThemeRef.current?.(day);
  }, [day]);

  // 圣诞版 / 原版 switch: show/hide the decoration layer in place.
  useEffect(() => {
    applyChristmasRef.current?.(christmas);
  }, [christmas]);

  // Repaint data screens in place when the snapshot changes.
  useEffect(() => {
    for (const r of redrawRef.current) {
      const g = (r.tex.image as HTMLCanvasElement).getContext("2d");
      if (!g) continue;
      r.draw(g, screenRef.current);
      r.tex.needsUpdate = true;
    }
  }, [screenKey]);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={mountRef} className="absolute inset-0" aria-label="3D 金融指挥大楼，可拖动旋转" />
      {crew.map((c) => (
        <button
          key={c.id}
          ref={(node) => {
            if (node) bubbleRefs.current.set(c.id, node);
            else bubbleRefs.current.delete(c.id);
          }}
          data-expanded={c.expanded ? "1" : "0"}
          onClick={() => onSelect(c.id, "follow")}
          aria-label={`${c.name}：${c.doing}，${c.next}`}
          className={`absolute left-0 top-0 min-h-0 text-left shadow-lg will-change-transform ${
            c.expanded ? "max-w-[46%] rounded-xl px-2.5 py-1.5" : "rounded-full px-1.5 py-px"
          } ${c.dimmed && !c.selected ? "opacity-55" : ""}`}
          style={{
            background: day
              ? c.expanded ? "rgba(255,255,255,0.96)" : "rgba(255,255,255,0.78)"
              : c.expanded ? "rgba(6,14,32,0.94)" : "rgba(6,14,32,0.58)",
            border: `1.5px solid ${c.selected ? "#ff8a2a" : day ? "rgba(44,74,120,0.55)" : "rgba(61,109,179,0.85)"}`,
          }}
        >
          <span className={`flex items-center gap-1.5 font-bold leading-tight ${day ? "text-[#12233f]" : "text-white"} ${c.expanded ? "text-[13px]" : "whitespace-nowrap text-[9px]"}`}>
            <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: c.color }} />
            {c.name}
            {!c.expanded && floor !== "all" && <span className={`num font-medium ${day ? "text-[#4d6488]" : "text-[#7f97bd]"}`}>{c.next.replace("下一班 明天 ", "·明").replace("下一班 今天 ", "·今").replace("老板办公室 · 今日总览", "·老板层")}</span>}
          </span>
          {c.expanded && (
            <span className={`mt-0.5 block text-[11px] leading-snug ${day ? "text-[#2c4a78]" : "text-[#b9cbe8]"}`}>
              {c.doing}
              <span className={`num block ${day ? "text-[#4d6488]" : "text-[#7f97bd]"}`}>{c.next}</span>
            </span>
          )}
          {c.expanded && (
            <span
              className="absolute -bottom-[7px] left-1/2 h-3 w-3 -translate-x-1/2 rotate-45"
              style={{
                background: day ? "rgba(255,255,255,0.96)" : "rgba(6,14,32,0.92)",
                borderRight: `1.5px solid ${c.selected ? "#ff8a2a" : day ? "rgba(44,74,120,0.55)" : "rgba(61,109,179,0.85)"}`,
                borderBottom: `1.5px solid ${c.selected ? "#ff8a2a" : day ? "rgba(44,74,120,0.55)" : "rgba(61,109,179,0.85)"}`,
              }}
            />
          )}
        </button>
      ))}
    </div>
  );
}
