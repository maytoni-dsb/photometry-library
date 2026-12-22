// Фотометрия: чтение и запись IES (LM-63) и LDT (EULUMDAT),
// конвертация, генерация отрезков ленты и линейных светильников.
//
// Внутренняя модель:
//   I[k][j] — сила света, кд (абсолютная), для плоскости C[k] и угла G[j];
//   C — все плоскости по кругу [0..360), G — углы гамма;
//   lumFlux — поток светильника, лм; lampFlux — поток ламп (для относительной фотометрии).

const EOL = "\r\n";
const rad = (d) => (d * Math.PI) / 180;

// ---------- утилиты ----------
export function fmt(x, digits = 4) {
  if (!isFinite(x)) return "0";
  const s = Number(x).toFixed(digits);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

function numbers(str) {
  return str.trim().split(/[\s,]+/).filter(Boolean).map(Number);
}

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

export function decodeText(buf) {
  const u8 = new Uint8Array(buf);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(u8);
  } catch {
    return new TextDecoder("windows-1251").decode(u8);
  }
}

// ---------- симметрия ----------
// Разворачивает хранимые плоскости в полный круг [0, 360).
function expandPlanes(storedC, storedI, kind) {
  const map = new Map();
  const put = (c, row) => {
    c = ((c % 360) + 360) % 360;
    c = Math.round(c * 1e6) / 1e6;
    if (!map.has(c)) map.set(c, row);
  };
  storedC.forEach((c, k) => {
    const row = storedI[k];
    put(c, row);
    if (kind === "full") return;
    if (kind === "rot") return;
    if (kind === "c0c180" || kind === "quad") put(360 - c, row);
    if (kind === "c90c270") put(180 - c, row);
    if (kind === "quad") {
      put(180 - c, row);
      put(180 + c, row);
    }
  });
  if (kind === "rot") {
    // одна плоскость: храним как C0, остальное достраивается при интерполяции
    return { C: [0], I: [storedI[0]] };
  }
  const C = [...map.keys()].sort((a, b) => a - b);
  return { C, I: C.map((c) => map.get(c)) };
}

function symmetryFromIES(H) {
  const first = H[0], last = H[H.length - 1];
  if (H.length === 1) return "rot";
  if (first === 0 && last === 90) return "quad";
  if (first === 0 && last === 180) return "c0c180";
  if (first === 90 && last === 270) return "c90c270";
  return "full";
}

const ISYM = { full: 0, rot: 1, c0c180: 2, c90c270: 3, quad: 4 };
const ISYM_KIND = ["full", "rot", "c0c180", "c90c270", "quad"];

// ---------- IES ----------
export function parseIES(text) {
  const lines = text.split(/\r?\n/);
  const kw = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const l = lines[i].trim();
    const m = l.match(/^\[(\w+)\]\s*(.*)$/);
    if (m) kw[m[1].toUpperCase()] = (kw[m[1].toUpperCase()] ? kw[m[1].toUpperCase()] + " " : "") + m[2].trim();
    if (/^TILT\s*=/i.test(l)) break;
  }
  const tilt = lines[i].split("=")[1].trim().toUpperCase();
  if (tilt !== "NONE") throw new Error("IES с TILT≠NONE не поддерживается");
  const nums = numbers(lines.slice(i + 1).join(" "));
  let p = 0;
  const nLamps = nums[p++], lumensPerLamp = nums[p++], mult = nums[p++];
  const nV = nums[p++], nH = nums[p++], photType = nums[p++], units = nums[p++];
  let width = nums[p++], length = nums[p++], height = nums[p++];
  const ballast = nums[p++]; p++; const watts = nums[p++];
  const V = nums.slice(p, p + nV); p += nV;
  const H = nums.slice(p, p + nH); p += nH;
  if (photType !== 1) throw new Error("Поддерживается только фотометрия типа C");
  const k = units === 1 ? 0.3048 : 1;
  const round = width < 0 || length < 0;
  width = Math.abs(width) * k; length = Math.abs(length) * k; height = Math.abs(height) * k;
  const raw = [];
  for (let h = 0; h < nH; h++) {
    raw.push(nums.slice(p, p + nV).map((v) => v * mult * (ballast || 1)));
    p += nV;
  }
  const sym = symmetryFromIES(H);
  const { C, I } = expandPlanes(H, raw, sym);
  const absolute = lumensPerLamp < 0;
  const m = {
    source: "ies",
    manufacturer: kw.MANUFAC || "",
    family: kw.LUMINAIRE || "",
    catalog: kw.LUMCAT || "",
    lampType: kw.LAMP || "LED",
    sym, C, G: V, I,
    power: watts,
    cct: null, cri: null,
    round,
    dims: { L: length, W: width, H: height },
    lum: { L: length, W: width, H: 0 },
  };
  const phi = integrateFlux(m);
  m.lumFlux = phi;
  m.absolute = absolute;
  m.nLamps = absolute ? 1 : nLamps;
  m.lampFlux = absolute ? phi : nLamps * lumensPerLamp;
  const cct = (kw.LAMP || "").match(/(\d{4})\s*K/i) || (kw.LUMCAT || "").match(/(\d{4})\s*K\b/i);
  if (cct) m.cct = +cct[1];
  return m;
}

export function writeIES(m, opt = {}) {
  const st = storedPlanes(m);
  const out = [];
  out.push("IESNA:LM-63-2002");
  if (m.manufacturer) out.push(`[MANUFAC] ${m.manufacturer}`);
  if (m.family) out.push(`[LUMINAIRE] ${m.family}`);
  if (m.catalog) out.push(`[LUMCAT] ${m.catalog}`);
  out.push(`[LAMP] ${m.lampType || "LED"}`);
  if (m.cct) out.push(`[OTHER] CCT ${m.cct} K${m.cri ? ", CRI " + m.cri : ""}`);
  if (opt.note) out.push(`[OTHER] ${opt.note}`);
  out.push("TILT=NONE");
  const base = m.absolute ? m.lumFlux : m.lampFlux;
  const mult = base / 1000;
  const lamps = m.absolute ? "1 -1" : `${m.nLamps} ${fmt(m.lampFlux / m.nLamps, 2)}`;
  const d = pickLuminous(m);
  // iesSwap: как в шаблонах генераторов MAYTONI — длина отрезка в поле «ширина», ширина — в поле «длина» (так читает DIALux)
  const w = m.round ? -d.L : m.iesSwap ? d.L : d.W, l = m.round ? -d.L : m.iesSwap ? d.W : d.L;
  const h = m.iesHeight ?? d.H;
  out.push(`${lamps} ${fmt(mult, 5)} ${m.G.length} ${st.C.length} 1 2 ${fmt(w, 3)} ${fmt(l, 3)} ${fmt(h, 3)}`);
  out.push(`1.0 1.0 ${fmt(m.power, 2)}`);
  chunk(m.G.map((g) => fmt(g, 2)), 10).forEach((r) => out.push(r.join(" ")));
  chunk(st.C.map((c) => fmt(c, 2)), 10).forEach((r) => out.push(r.join(" ")));
  st.I.forEach((row) => chunk(row.map((v) => fmt(v / mult, 4)), 10).forEach((r) => out.push(r.join(" "))));
  return out.join(EOL) + EOL;
}

// ---------- LDT ----------
export function parseLDT(text) {
  const L = text.split(/\r?\n/);
  const n = (i) => parseFloat(String(L[i]).replace(",", "."));
  const Isym = n(2), Mc = n(3), Ng = n(5);
  const sets = n(25);
  let i = 26;
  const lamps = [];
  for (let s = 0; s < sets; s++) lamps.push({ n: n(i + s), type: L[i + sets + s]?.trim() });
  const fluxes = [], ccts = [], cris = [], watts = [];
  for (let s = 0; s < sets; s++) {
    fluxes.push(n(i + 2 * sets + s));
    ccts.push(L[i + 3 * sets + s]?.trim());
    cris.push(L[i + 4 * sets + s]?.trim());
    watts.push(n(i + 5 * sets + s));
  }
  i += 6 * sets;
  const DR = []; for (let k = 0; k < 10; k++) DR.push(n(i + k)); i += 10;
  const Call = []; for (let k = 0; k < Mc; k++) Call.push(n(i + k)); i += Mc;
  const G = []; for (let k = 0; k < Ng; k++) G.push(n(i + k)); i += Ng;
  const kind = ISYM_KIND[Isym] ?? "full";
  let idx;
  if (kind === "full") idx = Call.map((_, k) => k);
  else if (kind === "rot") idx = [0];
  else if (kind === "c0c180") idx = Call.map((_, k) => k).slice(0, Mc / 2 + 1);
  else if (kind === "quad") idx = Call.map((_, k) => k).slice(0, Mc / 4 + 1);
  else { // c90c270: C270..C360(0)..C90
    const a = Call.map((_, k) => k);
    idx = [...a.slice((3 * Mc) / 4), ...a.slice(0, Mc / 4 + 1)];
  }
  const rawRel = idx.map(() => { const r = []; for (let k = 0; k < Ng; k++) r.push(n(i + k)); i += Ng; return r; });
  const storedC = idx.map((k) => (kind === "rot" ? 0 : Call[k]));
  const { C, I: Irel } = expandPlanes(storedC, rawRel, kind);

  const totalLampFlux = fluxes.reduce((a, b) => a + Math.abs(b) * 1, 0);
  const absolute = lamps.some((l) => l.n < 0);
  const lor = n(22) / 100 || 1;
  const lumFluxDeclared = absolute ? totalLampFlux : totalLampFlux * lor;
  // Масштабируем по заявленному потоку светильника: так одинаково читаются файлы,
  // где LOR учтён в кривой, и файлы, где он вынесен в коэффициент.
  const tmp = { sym: kind, C, G, I: Irel };
  const relInt = integrateFlux(tmp) || 1;
  const s = lumFluxDeclared / relInt;
  const I = Irel.map((r) => r.map((v) => v * s));
  const m = {
    source: "ldt",
    manufacturer: L[0].trim(),
    family: L[8]?.trim() || "",
    catalog: L[9]?.trim() || "",
    lampType: lamps[0]?.type || "LED",
    sym: kind, C, G, I,
    power: watts.reduce((a, b) => a + b, 0),
    cct: parseInt(ccts[0]) || null,
    cri: parseInt(cris[0]) || null,
    round: n(13) === 0,
    dims: { L: n(12) / 1000, W: n(13) / 1000, H: n(14) / 1000 },
    lum: { L: n(15) / 1000, W: n(16) / 1000, H: (n(17) + n(18) + n(19) + n(20)) / 4000 },
    absolute,
    nLamps: absolute ? 1 : lamps.reduce((a, l) => a + l.n, 0),
    lampFlux: totalLampFlux,
    lumFlux: lumFluxDeclared,
    dr: DR,
    ityp: n(1),
  };
  return m;
}

export function writeLDT(m, opt = {}) {
  const st = storedPlanes(m);
  const isym = ISYM[st.kind];
  const base = m.absolute ? m.lumFlux : m.lampFlux;
  const k = 1000 / base;
  const d = m.dims, l = pickLuminous(m);
  const mm = (x) => fmt(x * 1000, 1);
  const ityp = opt.ityp ?? (isym === 1 ? 1 : (l.W > 0 && l.L >= 4 * l.W ? 2 : 3));
  const out = [
    m.manufacturer || "",
    ityp, isym, st.Mc, fmt(st.Dc, 3), m.G.length, fmt(equidistant(m.G), 3),
    opt.report || "",
    m.family || "",
    m.catalog || "",
    opt.fileName || "",
    opt.date || "",
    mm(d.L || l.L), m.round ? 0 : mm(d.W || l.W), mm(d.H),
    mm(l.L), m.round ? 0 : mm(l.W), mm(l.H), mm(l.H), mm(l.H), mm(l.H),
    fmt(downwardFraction(m) * 100, 1),
    fmt(m.absolute ? 100 : (m.lumFlux / m.lampFlux) * 100, 2),
    "1", "0",
    "1",
    m.absolute ? -1 : m.nLamps,
    m.lampType || "LED",
    fmt(base, 1),
    m.cct || "",
    m.cri || "",
    fmt(m.power, 2),
    ...(opt.dr || m.dr || Array(10).fill(0)).map((x) => fmt(x, 4)),
    ...st.Call.map((c) => fmt(c, 2)),
    ...m.G.map((g) => fmt(g, 2)),
  ];
  st.I.forEach((row) => row.forEach((v) => out.push(fmt(v * k, 4))));
  return out.join(EOL) + EOL;
}

function equidistant(arr) {
  if (arr.length < 2) return 0;
  const d = arr[1] - arr[0];
  for (let i = 2; i < arr.length; i++) if (Math.abs(arr[i] - arr[i - 1] - d) > 1e-6) return 0;
  return d;
}

// Хранимые плоскости для записи с учётом симметрии
function storedPlanes(m) {
  if (m.sym === "rot" || m.C.length === 1) {
    return { kind: "rot", C: [0], I: [m.I[0]], Call: [0], Mc: 1, Dc: 0 };
  }
  const Call = m.C;
  const Mc = Call.length, Dc = equidistant(Call);
  const pick = (from, to) => {
    const C = [], I = [];
    Call.forEach((c, k) => { if (c >= from - 1e-6 && c <= to + 1e-6) { C.push(c); I.push(m.I[k]); } });
    return { C, I };
  };
  if (m.sym === "quad" && Mc % 4 === 0) return { kind: "quad", ...pick(0, 90), Call, Mc, Dc };
  if (m.sym === "c0c180" && Mc % 2 === 0) return { kind: "c0c180", ...pick(0, 180), Call, Mc, Dc };
  return { kind: "full", C: Call, I: m.I, Call, Mc, Dc };
}

function pickLuminous(m) {
  const l = m.lum, d = m.dims;
  return l.L > 0 ? l : { L: d.L, W: d.W, H: 0 };
}

// ---------- расчёты ----------
export function intensityAt(m, c, g) {
  c = ((c % 360) + 360) % 360;
  const row = (k) => interp(m.G, m.I[k], g);
  if (m.C.length === 1) return row(0);
  const C = m.C;
  let k = C.findIndex((x) => x > c);
  if (k === -1) k = C.length; // между последней и 360
  const k0 = (k - 1 + C.length) % C.length, k1 = k % C.length;
  const c0 = C[k0], c1 = k === C.length ? C[0] + 360 : C[k1];
  const t = c1 === c0 ? 0 : (c - c0 + (c < c0 ? 360 : 0)) / (c1 - c0);
  return row(k0) * (1 - t) + row(k1) * t;
}

function interp(xs, ys, x) {
  if (x <= xs[0]) return x < xs[0] ? 0 : ys[0];
  if (x >= xs[xs.length - 1]) return x > xs[xs.length - 1] ? 0 : ys[ys.length - 1];
  let i = 1;
  while (xs[i] < x) i++;
  const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[i - 1] * (1 - t) + ys[i] * t;
}

function planeWeights(C) {
  if (C.length === 1) return [2 * Math.PI];
  return C.map((c, k) => {
    const prev = k === 0 ? C[C.length - 1] - 360 : C[k - 1];
    const next = k === C.length - 1 ? C[0] + 360 : C[k + 1];
    return rad((next - prev) / 2);
  });
}

function zoneFlux(m, gMax = 180) {
  const w = planeWeights(m.C);
  let s = 0;
  m.I.forEach((row, k) => {
    for (let j = 0; j < m.G.length - 1; j++) {
      const a = m.G[j], b = Math.min(m.G[j + 1], gMax);
      if (a >= gMax) break;
      const ib = m.G[j + 1] > gMax ? interp(m.G, row, gMax) : row[j + 1];
      s += w[k] * ((row[j] + ib) / 2) * (Math.cos(rad(a)) - Math.cos(rad(b)));
    }
  });
  return s;
}

export function integrateFlux(m) { return zoneFlux(m, 180); }
export function downwardFraction(m) {
  const t = integrateFlux(m);
  return t ? zoneFlux(m, 90) / t : 1;
}

export function beamAngle(m, c = 0) {
  const g = []; for (let x = 0; x <= 90; x += 0.25) g.push(x);
  const I0 = intensityAt(m, c, 0);
  const max = Math.max(...g.map((x) => intensityAt(m, c, x)));
  if (I0 < 0.9 * max) return null;
  for (const x of g) if (intensityAt(m, c, x) < I0 / 2) return 2 * x;
  return null;
}

export function summary(m) {
  return {
    flux: m.lumFlux,
    power: m.power,
    efficacy: m.power ? m.lumFlux / m.power : null,
    cct: m.cct, cri: m.cri,
    beam0: beamAngle(m, 0), beam90: beamAngle(m, 90),
    dims: m.dims, round: m.round,
    lor: m.absolute ? 1 : m.lumFlux / m.lampFlux,
  };
}

export function parse(text, ext) {
  return ext.toLowerCase() === "ies" ? parseIES(text) : parseLDT(text);
}

// ---------- лента и линейные светильники ----------
// КСС отрезка ленты из генератора MAYTONI (кд/клм, γ = 0…90 с шагом 1°)
export const STRIP_CURVE = [365, 364.9, 364.7, 364.3, 363.8, 363.1, 362.2, 361.3, 360.1, 358.9, 357.5, 355.8, 354.2, 352.3, 350.3, 348.2, 345.9, 343.5, 341.1, 338.3, 335.6, 332.8, 329.7, 326.6, 323.3, 320, 316.6, 312.9, 309.3, 305.6, 301.6, 297.8, 293.7, 289.6, 285.5, 281, 276.7, 272.3, 267.6, 263.1, 258.3, 253.6, 249, 243.8, 239.1, 234.1, 228.9, 224, 218.5, 213.5, 208.3, 202.6, 197.5, 191.8, 186.4, 181.1, 175.2, 169.8, 164.1, 158.3, 152.7, 146.7, 140.8, 135.2, 128.9, 123.2, 117.3, 111.1, 105.2, 98.9, 92.79, 86.91, 80.51, 74.66, 68.7, 62.51, 56.78, 50.71, 45.04, 39.58, 33.85, 28.78, 23.75, 18.94, 14.78, 10.66, 7.367, 4.617, 2.383, 0.975, 0.2];
export const STRIP_DR = [0.2827, 0.3831, 0.4598, 0.5384, 0.5954, 0.674, 0.7271, 0.7659, 0.8165, 0.8557];

// Модель прямого светящегося отрезка (лента, линейный светильник)
export function segmentModel({ family, catalog, length, width, height = 0.002, flux, power, cct, cri }) {
  // height: лента — 0,002 м (шаблон генератора ленты), СП — высота профиля (шаблон Custom_Luminaires_Generator)
  const G = STRIP_CURVE.map((_, i) => i);
  // кривая в кд/клм: абсолютная сила = кд/клм × поток / 1000
  const I = [STRIP_CURVE.map((v) => (v * flux) / 1000)];
  return {
    manufacturer: "MAYTONI GmbH",
    family, catalog, lampType: "LED",
    sym: "rot", C: [0], G, I,
    power, cct, cri,
    round: false,
    dims: { L: length, W: width, H: height },
    lum: { L: length, W: width, H: 0 },
    absolute: true, nLamps: 1, lampFlux: flux, lumFlux: flux,
    dr: STRIP_DR,
    iesHeight: height,
    iesSwap: true,
  };
}

// Отрезок ленты — по правилам генератора LED_strip_photometry_generator
export function stripSegment(spec, lengthM, transmittance = 1) {
  const cut = spec.cut / 1000;
  const n = Math.floor(lengthM / cut + 1e-7);
  const L = +(n * cut).toFixed(6);
  const flux = Math.round(spec.flux * transmittance * L);
  const power = Math.round(spec.power * L * 10) / 10;
  const l3 = L.toFixed(3);
  return {
    length: L,
    fileName: `${spec.article}-${transmittance.toFixed(1)}-${l3}m`,
    model: segmentModel({
      family: spec.name, catalog: `${spec.article} (${l3} m)`,
      length: L, width: spec.width / 1000, flux, power, cct: spec.cct, cri: spec.cri,
    }),
  };
}

// ---------- ZIP (без сжатия) ----------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(u8) { let c = 0xffffffff; for (const b of u8) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

export function makeZip(files) { // [{name, data: string|Uint8Array}]
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === "string" ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true);
    h.setUint16(26, name.length, true);
    parts.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((a, b) => a + b.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(e.buffer)], { type: "application/zip" });
}
