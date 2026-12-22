import * as P from "./photometry.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (x, d = 0) => (x == null || !isFinite(x) ? "—" : Number(x).toLocaleString("ru-RU", { maximumFractionDigits: d, useGrouping: true }));
const fileIcon = (label) => `<svg class="ficon" viewBox="0 0 30 38" aria-hidden="true"><path d="M1 1h19l9 9v27H1z" fill="none" stroke="#000" stroke-width="1.4"/><path d="M20 1v9h9" fill="none" stroke="#000" stroke-width="1.4"/><rect x="1" y="26" width="28" height="11" fill="#fff" stroke="#000" stroke-width="1.4"/><text x="15" y="34.3" font-size="7.4" font-weight="700" text-anchor="middle" font-family="Arial, sans-serif">${label}</text></svg>`;
const ARROW = '<svg class="farrow" viewBox="0 0 22 22" aria-hidden="true"><path d="M11 2v14M5.5 10.5 11 16l5.5-5.5M3 20.5h16" fill="none" stroke="#000" stroke-width="1.4"/></svg>';
const kb = (text) => { const n = new Blob([text]).size; return n >= 1048576 ? `${num(n / 1048576, 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`; };

const params = new URLSearchParams(location.search);
const EMBED = params.get("embed") === "1";
if (EMBED) document.body.classList.add("embed");

const state = { catalog: null, strips: [], lamps: {}, linear: null, texts: new Map() };

// ---------- данные ----------
async function getJSON(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(url + ": " + r.status);
  return r.json();
}
async function getText(url) {
  if (state.texts.has(url)) return state.texts.get(url);
  const r = await fetch(encodeURI(url));
  if (!r.ok) throw new Error(url + ": " + r.status);
  const t = P.decodeText(await r.arrayBuffer());
  state.texts.set(url, t);
  return t;
}

// ---------- общее ----------
const cctLabel = (v) => {
  const s = String(v ?? "").trim();
  if (!s) return "—";
  if (/^rgb-?mix$/i.test(s)) return "RGB MIX";
  if (/^mix$/i.test(s) || /^rgb$/i.test(s)) return "RGB";
  return /^\d+$/.test(s) ? `${s} K` : s;
};
const badge = (type) => (type ? `<span class="bd">${esc(type)}</span>` : "");

let chartN = 0;
function drawChart(el, text, fileName) {
  if (!window.PolarChart) { el.textContent = "Не загружена библиотека графика"; return; }
  try {
    el.innerHTML = window.PolarChart.polarSvgFromFile(text, fileName, { size: "100%", idPrefix: "pc" + ++chartN });
  } catch (e) {
    el.textContent = "Не удалось построить график: " + e.message;
  }
}

function setHash(obj) {
  if (EMBED) return;
  history.replaceState(null, "", "#" + new URLSearchParams(obj).toString());
}
function readHash() {
  const h = location.hash.slice(1);
  if (h === "report") return { tab: "report" };
  return Object.fromEntries(new URLSearchParams(h));
}

// высота для iframe на странице товара
const postHeight = () => {
  if (EMBED && window.parent !== window) window.parent.postMessage({ type: "maytoni-photometry-height", height: document.documentElement.scrollHeight }, "*");
};
if (EMBED) new ResizeObserver(postHeight).observe(document.body);

// ---------- выгрузка: IES, LDT ----------
// items: [{ name, model, originals: {ies?, ldt?}, ityp? }]
function filesOf(items, ext) {
  return items.map((it) => {
    let text = it.originals?.[ext];
    if (!text) text = ext === "ies" ? P.writeIES(it.model) : P.writeLDT(it.model, { ityp: it.ityp, fileName: `${it.name}.ldt` });
    return { name: `${it.name}.${ext}`, data: text };
  });
}
function filesBlock(host, items, zipName, exts = ["ies", "ldt"]) {
  const multi = items.length > 1;
  const row = (ext) => {
    const files = filesOf(items, ext);
    const size = kb(files.map((f) => f.data).join(""));
    const meta = multi ? `ZIP · ${files.length} файла · ${size}` : size;
    const title = multi ? `${zipName}-${ext.toUpperCase()}.zip` : files[0].name;
    return `<button class="file" data-ext="${ext}" title="${esc(title)}">${fileIcon(ext.toUpperCase())}<span class="ftext"><span class="fname">${ext.toUpperCase()}</span><br><span class="fmeta">${esc(meta)}</span></span>${ARROW}</button>`;
  };
  host.innerHTML = `<div class="files"><h3>Файлы</h3><div class="frow">${exts.map(row).join("")}</div></div>`;
  host.querySelectorAll(".file[data-ext]").forEach((b) => b.addEventListener("click", () => {
    const files = filesOf(items, b.dataset.ext);
    if (files.length === 1) save(new Blob([files[0].data], { type: "application/octet-stream" }), files[0].name);
    else save(P.makeZip(files), `${zipName}-${b.dataset.ext.toUpperCase()}.zip`);
  }));
}
function save(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const kv = (rows) => rows.filter(Boolean).map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("");

// ================= СВЕТИЛЬНИКИ =================
const SRC = "Источник света";
const ORDER = ["Антибликовая решётка", "Линза", "Светофильтр", "Аксессуар", SRC, "Режим"];
const lum = { article: null, sel: {}, pop: false, flt: { q: "", cct: "", beam: "", type: "", dim: "" } };
const cfgKey = (c) => c.acc.join(" + ") + (c.mode ? " @ " + c.mode : "");

function slotsOf(art) {
  const acc = state.catalog.accessories;
  const cfgMaps = art.configs.map((c) => {
    const map = {};
    c.acc.forEach((a) => {
      const t = acc[a]?.type || "Аксессуар";
      map[t] = map[t] ? map[t] + " + " + a : a;
    });
    if (c.mode) map["Режим"] = c.mode;
    return map;
  });
  const rank = (t) => { const i = ORDER.indexOf(t); return i < 0 ? 3.5 : i; };
  const types = [...new Set(cfgMaps.flatMap((m) => Object.keys(m)))].sort((a, b) => rank(a) - rank(b));
  return { types, cfgMaps };
}
const sameExcept = (m, sel, types, skip) => types.every((u) => u === skip || (m[u] || "") === (sel[u] || ""));

function bestConfig(art, sel, fixedType) {
  const { types, cfgMaps } = slotsOf(art);
  let best = 0, bestScore = -1;
  cfgMaps.forEach((m, i) => {
    if (fixedType && (m[fixedType] || "") !== (sel[fixedType] || "")) return;
    const score = types.reduce((s, t) => s + ((m[t] || "") === (sel[t] || "") ? 1 : 0), 0);
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best;
}

function openArticle(art, presetKey) {
  lum.article = art;
  lum.pop = false;
  const { cfgMaps } = slotsOf(art);
  let idx = 0;
  if (presetKey != null) { const k = art.configs.findIndex((c) => cfgKey(c) === presetKey); if (k >= 0) idx = k; }
  lum.sel = { ...cfgMaps[idx] };
  return drawArticle();
}

function choose(type, value) {
  const art = lum.article;
  lum.sel[type] = value;
  const { cfgMaps } = slotsOf(art);
  lum.sel = { ...cfgMaps[bestConfig(art, lum.sel, type)] };
  lum.pop = false;
  drawArticle();
}

async function drawArticle() {
  const art = lum.article;
  const host = $("#work");
  const { types, cfgMaps } = slotsOf(art);
  const idx = bestConfig(art, lum.sel);
  const cfg = art.configs[idx];
  lum.sel = { ...cfgMaps[idx] };
  setHash({ a: art.article, c: cfgKey(cfg) });

  const ext = cfg.files.ldt ? "ldt" : "ies";
  const originals = {};
  let model;
  try {
    for (const e of ["ldt", "ies"]) if (cfg.files[e]) originals[e] = await getText(cfg.files[e]);
    model = P.parse(originals[ext], ext);
  } catch (e) {
    host.innerHTML = `<p class="bad">Не удалось прочитать файл: ${esc(e.message)}</p>`;
    return;
  }
  const fileName = cfg.files[ext].split("/").pop();
  const name = fileName.replace(/\.(ies|ldt)$/i, "");

  // комплектация
  const groups = types.map((t) => {
    const values = [...new Set(cfgMaps.map((m) => m[t] || ""))];
    if (t === SRC) return srcField(art);
    const fits = (v) => cfgMaps.some((m) => (m[t] || "") === v && sameExcept(m, lum.sel, types, t));
    const cur = lum.sel[t] || "";
    let opts;
    if (values.length === 2 && values.includes("")) {
      const v = values.find((x) => x);
      opts = [[v, "Есть", v], ["", "Нет", ""]];
    } else {
      opts = values.sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b, "ru", { numeric: true }))).map((v) => [v, v || "Нет", state.catalog.accessories[v]?.label || ""]);
    }
    if (opts.length > 8) {
      return `<div class="grp"><p class="cap">${esc(t)}</p><select class="inp" data-t="${esc(t)}">${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>`;
    }
    return `<div class="grp"><p class="cap">${esc(t)}</p><div class="chips">${opts.map(([v, l, tip]) =>
      `<button class="chip ${v === cur ? "on" : ""} ${fits(v) ? "" : "alt"}" data-t="${esc(t)}" data-v="${esc(v)}" title="${esc(tip || (fits(v) ? "" : "Есть в другой комплектации"))}">${esc(l)}</button>`).join("")}</div></div>`;
  }).join("");

  // характеристики
  const lampCode = lum.sel[SRC];
  const lamp = lampCode ? state.lamps[lampCode] : null;
  const s = P.summary(model);
  const specs = kv([
    ["Световой поток", `${num(s.flux)} лм`],
    ["Мощность", `${num(s.power, 1)} Вт`],
    ["Цветовая температура", lamp ? cctLabel(lamp.cct) : cctLabel(model.cct || (cfg.mode && /^\d+K$/i.test(cfg.mode) ? cfg.mode.replace(/K$/i, "") : ""))],
    ["Индекс цветопередачи", lamp?.cri ? `Ra ${lamp.cri}` : s.cri ? `Ra ${s.cri}` : "—"],
    lamp ? ["Диммирование", lamp.dim || "—"] : null,
  ]);

  setMsg("");
  setHead(art.family || art.article, art.article);
  host.innerHTML = `
    <div class="ph" id="ph">
      <div><h3>Кривая силы света</h3><div class="chart" id="lum-chart"></div></div>
      <div><h3>Комплектация</h3>${groups || '<p class="cap">Одна комплектация</p>'}<div id="lum-out"></div></div>
      <div class="col3"><h3>Фотометрические характеристики</h3>${specs}</div>
    </div>`;
  drawChart($("#lum-chart"), originals[ext], fileName);
  filesBlock($("#lum-out"), [{ name, model, originals }], name, ["ies", "ldt"].filter((e) => originals[e]));

  host.querySelectorAll(".chip[data-t]").forEach((b) => b.addEventListener("click", () => choose(b.dataset.t, b.dataset.v)));
  host.querySelectorAll("select[data-t]").forEach((s) => s.addEventListener("change", () => choose(s.dataset.t, s.value)));
  const fld = $("#src-fld");
  if (fld) fld.addEventListener("click", (e) => { e.stopPropagation(); lum.pop = !lum.pop; drawPop(); });
  if (lum.pop) drawPop();
}

// поле «Источник света»
function srcField(art) {
  const code = lum.sel[SRC] || "";
  const l = state.lamps[code];
  const line2 = l ? [l.flux && `${num(l.flux)} лм`, l.power && `${num(l.power, 1)} Вт`, cctLabel(l.cct), l.beam && `${num(l.beam)}°`].filter(Boolean).join(" · ") : "";
  return `<div class="grp"><p class="cap">${SRC}</p>
    <div class="fld" id="src-fld" role="button" tabindex="0" aria-haspopup="listbox">
      <div><div class="l1">${badge(l?.type)} <b style="font-weight:500">${esc(code || "—")}</b></div>${line2 ? `<div class="l2">${esc(line2)}</div>` : ""}</div>
      <span class="chev">▾</span>
    </div></div>`;
}

// окно со списком источников поверх блока
function lampRows(art) {
  const { types, cfgMaps } = slotsOf(art);
  const inCfg = [...new Set(cfgMaps.map((m) => m[SRC]).filter(Boolean))];
  const codes = new Set(inCfg);
  if (art.socket) for (const [a, l] of Object.entries(state.lamps)) if (l.socket === art.socket) codes.add(a);
  return [...codes].map((a) => {
    const l = state.lamps[a] || {};
    const ok = cfgMaps.some((m) => m[SRC] === a && sameExcept(m, lum.sel, types, SRC));
    const alt = !ok && cfgMaps.some((m) => m[SRC] === a);
    return { a, l, st: ok ? "ok" : alt ? "alt" : "na" };
  });
}

function drawPop() {
  document.getElementById("src-pop")?.remove();
  $("#src-fld")?.classList.toggle("open", lum.pop);
  if (!lum.pop) { postHeight(); return; }
  const art = lum.article;
  const ph = $("#ph"), fld = $("#src-fld");
  const all = lampRows(art);
  const uniq = (f) => [...new Set(all.map(f).filter((x) => x !== "" && x != null))];
  const opt = (id, label, vals, show = (v) => v) => `<select data-f="${id}" aria-label="${label}"><option value="">${label}</option>${vals.map((v) => `<option value="${esc(v)}" ${String(lum.flt[id]) === String(v) ? "selected" : ""}>${esc(show(v))}</option>`).join("")}</select>`;
  const pop = document.createElement("div");
  pop.className = "pop";
  pop.id = "src-pop";
  pop.setAttribute("role", "dialog");
  pop.innerHTML = `
    <div class="flt">
      <input type="search" data-f="q" placeholder="Артикул" value="${esc(lum.flt.q)}">
      ${opt("cct", "Цветовая температура", uniq((r) => cctLabel(r.l.cct)).filter((v) => v !== "—").sort())}
      ${opt("beam", "Угол рассеивания", uniq((r) => r.l.beam).sort((a, b) => a - b), (v) => v + "°")}
      ${opt("type", "Тип", uniq((r) => r.l.type))}
      ${opt("dim", "Диммирование", uniq((r) => r.l.dim))}
      <button class="x" aria-label="Закрыть">✕</button>
    </div>
    <div class="li hd"><span>Тип</span><span>Артикул</span><span>Мощность</span><span class="r">Световой поток</span><span class="r">Цветовая температура</span><span class="r">Угол рассеивания</span><span class="r">Диммирование</span></div>
    <div class="rows"></div>
    <div class="foot2"></div>`;
  ph.appendChild(pop);
  pop.style.top = fld.offsetTop + fld.offsetHeight + 4 + "px";
  // левый край — по полю «Источник света»; если не помещается, сдвигаем влево
  pop.style.left = Math.max(0, Math.min(fld.offsetLeft, ph.clientWidth - pop.offsetWidth)) + "px";
  pop.addEventListener("click", (e) => e.stopPropagation());
  pop.querySelector(".x").addEventListener("click", () => { lum.pop = false; drawPop(); });

  const rowsEl = pop.querySelector(".rows");
  const drawRows = () => {
    const f = lum.flt;
    const rows = all.filter((r) =>
      (!f.q || r.a.toLowerCase().includes(f.q.toLowerCase())) &&
      (!f.cct || cctLabel(r.l.cct) === f.cct) &&
      (!f.beam || String(r.l.beam) === String(f.beam)) &&
      (!f.type || r.l.type === f.type) &&
      (!f.dim || r.l.dim === f.dim))
      .sort((x, y) => ({ ok: 0, alt: 1, na: 2 }[x.st] - { ok: 0, alt: 1, na: 2 }[y.st]) || x.a.localeCompare(y.a, "ru", { numeric: true }));
    rowsEl.innerHTML = rows.map((r) => `<div class="li ${r.a === lum.sel[SRC] ? "on" : ""} ${r.st === "na" ? "na" : ""}" data-a="${esc(r.a)}" data-st="${r.st}" ${r.st === "alt" ? 'title="Есть в другой комплектации"' : ""}>
        <span>${badge(r.l.type)}</span><span class="art">${esc(r.a)}</span>
        <span>${r.st === "na" ? "нет файла" : r.l.power != null ? num(r.l.power, 1) + " Вт" : ""}</span>
        <span class="r">${r.l.flux != null ? num(r.l.flux) + " лм" : "—"}</span>
        <span class="r">${esc(cctLabel(r.l.cct))}</span>
        <span class="r">${r.l.beam != null ? num(r.l.beam) + "°" : "—"}</span>
        <span class="r">${esc(r.l.dim || "—")}</span></div>`).join("") || '<div class="li na" style="grid-template-columns:1fr">Нет источников с такими параметрами</div>';
    const withFile = rows.filter((r) => r.st !== "na").length;
    pop.querySelector(".foot2").textContent = `С файлом: ${withFile} из ${rows.length}`;
    postHeight();
    rowsEl.querySelectorAll(".li[data-a]").forEach((el) => {
      if (el.dataset.st !== "na") el.addEventListener("click", () => choose(SRC, el.dataset.a));
    });
  };
  pop.querySelectorAll("[data-f]").forEach((el) => el.addEventListener(el.tagName === "INPUT" ? "input" : "change", () => { lum.flt[el.dataset.f] = el.value; drawRows(); }));
  drawRows();
  postHeight();
  pop.querySelector("input").focus();
}
document.addEventListener("click", () => { if (lum.pop) { lum.pop = false; drawPop(); } });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && lum.pop) { lum.pop = false; drawPop(); } });

// ================= ЛЕНТА =================
const strip = { spec: null, lengthMm: 1000, trans: 1 };
// варианты пропускания — как в генераторе Excel (проверка данных ячейки Transmittance)
const TRANS = [1, 0.7, 0.5];
// округление длины, как макрос генератора: вниз до кратности реза; меньше одной кратности — одна кратность
function snapLength(mm, cut) {
  if (!(mm > 0) || !(cut > 0)) return cut;
  const n = Math.floor(mm / cut + 1e-7);
  return Math.round(Math.max(1, n) * cut * 1000) / 1000;
}
const mmText = (mm) => String(Math.round(mm * 100) / 100);

function drawStrip() {
  const s = strip.spec;
  const host = $("#work");
  strip.lengthMm = snapLength(strip.lengthMm, s.cut);
  if (!TRANS.includes(strip.trans)) strip.trans = 1;
  const seg = P.stripSegment(s, strip.lengthMm / 1000, strip.trans);
  setHash({ a: s.article, l: strip.lengthMm, k: strip.trans });
  setMsg("");
  setHead(s.name, s.article);
  host.innerHTML = `
    <div class="ph">
      <div><h3>Кривая силы света</h3><div class="chart" id="st-chart"></div></div>
      <div><h3>Отрезок</h3>
        <div class="grp"><p class="cap">Длина отрезка, мм</p><input class="inp" id="st-len" type="number" min="${s.cut}" step="${s.cut}" value="${mmText(strip.lengthMm)}">
          <div class="hint">Кратность реза ${num(s.cut, 2)} мм</div></div>
        <div class="grp"><p class="cap">Пропускание рассеивателя</p><div class="chips">${TRANS.map((t) =>
          `<button class="chip ${t === strip.trans ? "on" : ""}" data-k="${t}">${t.toFixed(1).replace(".", ",")}</button>`).join("")}</div>
          <div class="hint">1,0 — лента без профиля</div></div>
        <div id="st-out"></div>
      </div>
      <div class="col3"><h3>Фотометрические характеристики</h3>${seg.length ? kv([
        ["Световой поток", `${num(seg.model.lumFlux)} лм`],
        ["Мощность", `${num(seg.model.power, 1)} Вт`],
        ["Цветовая температура", cctLabel(s.cct)],
        ["Индекс цветопередачи", s.cri ? `Ra ${s.cri}` : "—"],
      ]) : ""}</div>
    </div>`;
  $("#st-len").addEventListener("change", (e) => { strip.lengthMm = snapLength(+String(e.target.value).replace(",", "."), s.cut); drawStrip(); });
  host.querySelectorAll("[data-k]").forEach((b) => b.addEventListener("click", () => { strip.trans = +b.dataset.k; drawStrip(); }));
  if (seg.length) {
    const ldt = P.writeLDT(seg.model, { ityp: 2, fileName: seg.fileName + ".ldt" });
    drawChart($("#st-chart"), ldt, seg.fileName + ".ldt");
    filesBlock($("#st-out"), [{ name: seg.fileName, model: seg.model, ityp: 2 }], seg.fileName);
  }
}

// ================= ЛИНЕЙНЫЕ ССП =================
const ssp = { shape: "line", sides: [1500, 1000, 1000], section: "50x50", mount: "Накладной", color: "Серебро", paint: "", ral: 9016, ip: "IP20", cct: 3000, control: "ND", power: "" };

// сегменты и общая длина — как AuxVars в Custom_Luminaires_Generator
function sspGeometry(sym, s) {
  const [a, b, c] = s;
  const segs = { L: [a], S: [a], C: [a, b], R: [a, b], U: [a, b, c] }[sym];
  const total = { L: a, S: 4 * a, C: a + b, R: 2 * (a + b), U: a + b + c }[sym];
  const dims = { L: `${a}`, S: `${a}`, C: `${a}x${b}`, R: `${a}x${b}`, U: `${a}x${b}x${c}` }[sym];
  return { segs, total, dims };
}

// варианты мощности — на весь светильник, как в генераторе: «30 Вт — 1 ряд(а)»
function sspOptions(cfg, sel, total) {
  const sec = cfg.sections.find((s) => s.id === sel.section);
  const maxRows = sec ? (sel.ip === "IP20" ? sec.maxRows.IP20 : sec.maxRows.other) : 1;
  const all = [];
  for (let rows = 1; rows <= 2; rows++) {
    for (const w of cfg.wattOptions) {
      const strip = cfg.strips.find((s) => s.ip === sel.ip && +s.cct === +sel.cct && +s.wpm === w);
      if (!strip || rows > maxRows) continue;
      all.push({ id: `${w}x${rows}`, w, rows, watt: w * (total / 1000) * rows, strip });
    }
  }
  // та же мощность меньшим числом рядов — вариант с бо́льшим числом рядов не показываем
  return all.filter((o) => !all.some((x) => x.rows < o.rows && Math.abs(x.watt - o.watt) < 1e-9));
}
const cctCode = (cct) => `${+cct / 1000}K`;

function shapeSVG(shape, sides) {
  const W = 240, H = 130, pad = 22;
  const segs = {
    line: [[[0, 0], [1, 0], 1]],
    square: [[[0, 0], [1, 0], 1], [[1, 0], [1, 1], 1], [[1, 1], [0, 1], 1], [[0, 1], [0, 0], 1]],
    corner: [[[0, 1], [1, 1], 1], [[0, 0], [0, 1], 2]],
    rect: [[[0, 0], [1, 0], 1], [[1, 0], [1, 1], 2], [[1, 1], [0, 1], 1], [[0, 1], [0, 0], 2]],
    u: [[[0, 1], [0, 0], 1], [[0, 0], [1, 0], 2], [[1, 0], [1, 1], 3]],
  }[shape];
  const a = sides[0] || 1, b = sides[1] || a;
  const sx = shape === "line" || shape === "square" ? 1 : shape === "u" ? b : a;
  const sy = shape === "line" ? 0 : shape === "square" ? 1 : shape === "u" ? Math.max(a, sides[2] || a) : b;
  const k = Math.min((W - 2 * pad) / (sx || 1), sy ? (H - 2 * pad) / sy : Infinity);
  const ox = (W - sx * k) / 2, oy = sy ? (H - sy * k) / 2 : H / 2;
  const P2 = ([x, y]) => [ox + x * sx * k, oy + (sy ? y * sy * k : 0)];
  let g = "";
  segs.forEach(([p, q, n], i) => {
    let [x1, y1] = P2(p);
    let [x2, y2] = P2(q);
    if (shape === "u" && i === 0) y1 = oy + a * k;
    if (shape === "u" && i === 2) y2 = oy + (sides[2] || a) * k;
    g += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#7c54fe" stroke-width="5" stroke-linecap="square"/>`;
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const dx = y1 === y2 ? 0 : mx < W / 2 ? -12 : 12, dy = y1 === y2 ? (my < H / 2 ? -9 : 16) : 4;
    g += `<text x="${mx + dx}" y="${my + dy}" font-size="11" text-anchor="middle">${n}</text>`;
  });
  return `<svg class="shape" viewBox="0 0 ${W} ${H}" role="img" aria-label="Схема светильника">${g}</svg>`;
}

function drawSSP() {
  const cfg = state.linear;
  const host = $("#work");
  if (!cfg) { host.innerHTML = `<p class="empty">Нет данных linear.json.</p>`; return; }
  const shape = cfg.shapes.find((s) => s.id === ssp.shape);
  const sec = cfg.sections.find((s) => s.id === ssp.section);
  const mounts = cfg.mounting[ssp.section] || ["Накладной"];
  if (!mounts.includes(ssp.mount)) ssp.mount = mounts[0];
  if (ssp.paint) ssp.color = "Серебро"; // под покраску RAL — только серебристый профиль
  if (!cfg.ral.includes(+ssp.ral)) ssp.ral = cfg.ral[0];
  const ccts = [...new Set(cfg.strips.filter((s) => s.ip === ssp.ip).map((s) => +s.cct))].sort();
  if (!ccts.includes(+ssp.cct)) ssp.cct = ccts[0];
  const sides = [0, 1, 2].map((i) => (i < shape.sides ? +ssp.sides[i] || 0 : 0));
  const geo = sspGeometry(shape.sym, sides);
  const opts = sspOptions(cfg, ssp, geo.total);
  const opt = opts.find((o) => o.id === ssp.power) || opts[0];
  if (opt) ssp.power = opt.id;
  setHash({ a: "СП", ...ssp, sides: ssp.sides.join(",") });
  setMsg("");
  setHead("СП", "");

  // проверки — как на листе «Калькулятор» генератора
  const errs = [], sideHint = [];
  for (let i = 0; i < shape.sides; i++) {
    const L = sides[i];
    let h = "";
    if (!(L > 0)) h = "Заполните сторону";
    else if (!cfg.lengthSteps.some((st) => Math.abs(L / st - Math.round(L / st)) < 1e-9)) h = "Не кратно 50 или 62,5 мм";
    else if (L > shape.max) h = `Максимум ${num(shape.max)} мм`;
    if (h) errs.push(`Сторона ${i + 1}: ${h}`);
    sideHint.push(h);
  }
  if (!opt) errs.push("Нет ленты под выбранные IP и цветовую температуру");

  // поток и мощность светильника — как в генераторе; доли сегментов — AuxVars
  const items = [];
  let flux = 0, watt = 0, name = "";
  if (opt && !errs.length) {
    const coef = sec.coef[ssp.color];
    flux = Math.round(opt.strip.lmpm * (geo.total / 1000) * opt.rows * coef);
    watt = Math.round((geo.total / 1000) * opt.rows * opt.strip.wpm * 10) / 10;
    const colorCode = ssp.paint ? `RAL${ssp.ral}` : cfg.colorCodes[ssp.color];
    name = [shape.sym, geo.dims, ssp.section, cfg.mountCodes[ssp.mount], colorCode, ssp.ip, cctCode(ssp.cct), `${Math.round(watt)}W`, ssp.control].join(" ");
    const many = shape.sym === "C" || shape.sym === "R" || shape.sym === "U";
    geo.segs.forEach((L, i) => {
      const segName = many ? `${name} SEG${i + 1}` : name;
      const segFlux = Math.round((flux * L) / geo.total);
      const segWatt = Math.round(((watt * L) / geo.total) * 10) / 10;
      const model = P.segmentModel({
        family: segName, catalog: "Custom",
        length: L / 1000, width: sec.width / 1000, height: sec.height / 1000,
        flux: segFlux, power: segWatt, cct: ssp.cct, cri: cfg.cri,
      });
      items.push({ name: segName, model, ityp: 2, L, flux: segFlux, power: segWatt, seg: many ? `SEG${i + 1}` : "—", label: segName });
    });
  }

  const sel = (id, label, values, cur, show = (v) => v) => `<div class="grp"><p class="cap">${label}</p><select class="inp" id="${id}">${values.map((v) =>
    `<option value="${esc(v)}" ${String(v) === String(cur) ? "selected" : ""}>${esc(show(v))}</option>`).join("")}</select></div>`;
  const chips = (key, label, values, cur, show = (v) => v) => `<div class="grp"><p class="cap">${label}</p><div class="chips">${values.map((v) =>
    `<button class="chip ${String(v) === String(cur) ? "on" : ""}" data-key="${key}" data-v="${esc(v)}">${esc(show(v))}</button>`).join("")}</div></div>`;

  host.innerHTML = `
    <div class="ph">
      <div><h3>Кривая силы света</h3><div class="chart" id="ssp-chart"></div>${shapeSVG(ssp.shape, ssp.sides)}</div>
      <div><h3>Конфигурация</h3>
        <div class="grp"><p class="cap">Форма</p><div class="chips">${cfg.shapes.map((s) => `<button class="chip ${s.id === ssp.shape ? "on" : ""}" data-shape="${s.id}">${esc(s.name)}</button>`).join("")}</div></div>
        <div class="grp"><div class="row2">${[0, 1, 2].filter((i) => i < shape.sides).map((i) => `<div><p class="cap">Сторона ${i + 1}, мм</p><input class="inp" data-side="${i}" type="number" step="50" min="50" value="${ssp.sides[i]}"><div class="hint ${sideHint[i] ? "bad" : ""}">${sideHint[i] || "до " + num(shape.max)}</div></div>`).join("")}</div></div>
        <div class="row2">${sel("ssp-sec", "Сечение профиля", cfg.sections.map((s) => s.id), ssp.section)}${sel("ssp-mount", "Вид монтажа", mounts, ssp.mount)}</div>
        ${chips("color", "Цвет светильника", cfg.colors, ssp.color)}
        ${chips("paint", "Покраска по RAL", ["", "RAL"], ssp.paint, (v) => (v ? "Под покраску RAL" : "Без покраски"))}
        ${ssp.paint ? sel("ssp-ral", "Цвет RAL", cfg.ral, ssp.ral, (v) => "RAL " + v) + '<div class="hint" style="margin:-12px 0 14px">Под покраску — профиль серебристый</div>' : ""}
        <div class="row2">${sel("ssp-ip", "Степень защиты", cfg.ips, ssp.ip)}${sel("ssp-cct", "Цветовая температура", ccts, ssp.cct, (v) => v + " K")}</div>
        ${opts.length ? sel("ssp-pw", "Мощность светильника / кол-во рядов ленты", opts.map((o) => o.id), ssp.power, (id) => { const o = opts.find((x) => x.id === id); return `${Math.round(o.watt)} Вт — ${o.rows} ряд(а)`; }) : ""}
        ${chips("control", "Протокол управления", cfg.controls.map((c) => c.code), ssp.control, (v) => cfg.controls.find((c) => c.code === v).name)}
        ${errs.map((e) => `<div class="bad" style="font-size:12px">${esc(e)}</div>`).join("")}
        <div id="ssp-out"></div>
      </div>
      <div class="col3"><h3>Фотометрические характеристики</h3>${items.length ? kv([
        ["Световой поток", `${num(flux)} лм`],
        ["Мощность", `${num(watt, 1)} Вт`],
        ["Цветовая температура", cctLabel(ssp.cct)],
        ["Индекс цветопередачи", `Ra ${cfg.cri}`],
        ["Общая длина", `${num(geo.total)} мм`],
      ]) + `<table class="segs"><tr><th>Сегмент</th><th class="r">Длина</th><th class="r">Поток</th><th class="r">Мощность</th></tr>${items.map((it) => `<tr><td>${it.seg}</td><td class="r">${num(it.L)} мм</td><td class="r">${num(it.flux)} лм</td><td class="r">${num(it.power, 1)} Вт</td></tr>`).join("")}</table>
        <p class="hint" style="margin-top:10px">${esc(name)}</p>` : ""}</div>
    </div>`;

  host.querySelectorAll("[data-shape]").forEach((b) => b.addEventListener("click", () => { ssp.shape = b.dataset.shape; drawSSP(); }));
  host.querySelectorAll("[data-key]").forEach((b) => b.addEventListener("click", () => { ssp[b.dataset.key] = b.dataset.v; drawSSP(); }));
  host.querySelectorAll("input[data-side]").forEach((inp) => inp.addEventListener("change", () => { ssp.sides[+inp.dataset.side] = +inp.value || 0; drawSSP(); }));
  const bind = (id, key) => { const el = $("#" + id); if (el) el.addEventListener("change", () => { ssp[key] = el.value; drawSSP(); }); };
  bind("ssp-sec", "section"); bind("ssp-mount", "mount"); bind("ssp-ral", "ral"); bind("ssp-ip", "ip"); bind("ssp-cct", "cct"); bind("ssp-pw", "power");
  if (items.length) {
    drawChart($("#ssp-chart"), P.writeLDT(items[0].model, { ityp: 2, fileName: items[0].name + ".ldt" }), items[0].name + ".ldt");
    filesBlock($("#ssp-out"), items, name);
  }
}

// ================= ОТЧЁТ =================
async function drawReport() {
  const host = $("#work");
  setMsg("");
  setHead("", "");
  let rep = [], meta = {};
  try { rep = await getJSON("report.json"); } catch { /* нет отчёта */ }
  try { meta = await getJSON("meta.json"); } catch { /* нет сведений */ }
  const arts = state.catalog.articles;
  const nCfg = arts.reduce((a, x) => a + x.configs.length, 0);
  host.innerHTML = `<div style="padding-top:26px"><h3>Проверка библиотеки</h3>
    <p class="sub" style="margin:0 0 14px">Артикулов: ${arts.length} · конфигураций: ${nCfg} · лент: ${state.strips.length} · ламп в каталоге: ${Object.keys(state.lamps).length} · polar-chart ${esc(meta.polarChart || "?")}</p>
    ${rep.length ? `<table class="report">${rep.map((r) => `<tr><td>${esc(r.file)}</td><td class="bad">${esc(r.error)}</td></tr>`).join("")}</table>` : "<p>Ошибок нет.</p>"}</div>`;
}

// ================= выбор по артикулу =================
function setHead(title, article) {
  $("#phead").hidden = !title;
  $("#ptitle").textContent = title;
  $("#part").textContent = article;
}
function setMsg(text, bad = false) {
  const el = $("#msg");
  el.textContent = text;
  el.classList.toggle("bad", bad);
}
const isSSP = (q) => /^(сп|ссп|ccп|cп|ssp|sp)(\s|$)/i.test(q.trim());

// что показать по введённому артикулу
function resolve(q) {
  const v = q.trim().toLowerCase();
  if (!v) return null;
  if (isSSP(v)) return { kind: "ssp" };
  const art = state.catalog.articles.find((a) => a.article.toLowerCase() === v);
  if (art) return { kind: "lum", art };
  const st = state.strips.find((s) => [s.article, s.old, s.name].some((x) => x && x.toLowerCase() === v));
  if (st) return { kind: "strip", st };
  const part = state.catalog.articles.filter((a) => a.article.toLowerCase().startsWith(v));
  if (part.length === 1) return { kind: "lum", art: part[0] };
  const sp = state.strips.filter((s) => s.article.startsWith(v));
  if (sp.length === 1) return { kind: "strip", st: sp[0] };
  return null;
}

async function show(q, h = {}) {
  lum.pop = false;
  const r = resolve(q);
  if (!r) {
    $("#work").innerHTML = "";
    setHead("", "");
    setMsg(q.trim() ? `Нет фотометрии для «${q.trim()}»` : "", true);
    return;
  }
  if (r.kind === "lum") return openArticle(r.art, h.c);
  if (r.kind === "strip") {
    strip.spec = r.st;
    if (h.l) strip.lengthMm = +h.l;
    if (h.k) strip.trans = +h.k;
    return drawStrip();
  }
  for (const k of ["shape", "section", "mount", "color", "paint", "ral", "ip", "cct", "control", "power"]) if (h[k] != null) ssp[k] = h[k];
  if (h.sides) ssp.sides = h.sides.split(",").map(Number);
  drawSSP();
}

// ================= ПОИСК (панель справа) =================
// строки: светильники «<серия> <артикул>», «СП», ленты «LED STRIP <артикул>»
let searchItems = [];
function buildSearch() {
  const byName = (a, b) => a.ser.localeCompare(b.ser, "ru", { numeric: true, sensitivity: "base" }) || a.art.localeCompare(b.art, "ru", { numeric: true });
  const lums = state.catalog.articles.map((a) => ({ ser: a.family || "", art: a.article, q: a.article })).sort(byName);
  const strips = state.strips.map((s) => ({ ser: "LED STRIP", art: s.article, q: s.article })).sort(byName);
  searchItems = [...lums, ...(state.linear ? [{ ser: "СП", art: "", q: "СП" }] : []), ...strips];
  searchItems.forEach((it) => {
    const words = it.ser.toLowerCase().split(/[\s/,()+-]+/).filter(Boolean);
    it.keys = [it.art.toLowerCase(), it.ser.toLowerCase(), `${it.ser} ${it.art}`.toLowerCase().trim(), ...words];
  });
}
// уточнение по началу: начало артикула, начало серии или начало любого слова серии
const matches = (it, q) => !q || it.keys.some((k) => k && k.startsWith(q));

function drawSearch() {
  const q = $("#sq").value.trim().toLowerCase().replace(/\s+/g, " ");
  const cur = (location.hash.match(/(?:^#|&)a=([^&]*)/) || [])[1];
  const current = cur ? decodeURIComponent(cur.replace(/\+/g, " ")) : "";
  const hits = searchItems.filter((it) => matches(it, q));
  $("#dlist").innerHTML = hits.length
    ? hits.map((it, i) => `<button type="button" data-i="${i}" class="${it.q === current ? "on" : ""}">${it.ser ? `<span class="ser">${esc(it.ser)}</span>` : ""}${it.art ? `<span class="art">${esc(it.art)}</span>` : ""}</button>`).join("")
    : '<div class="none">Ничего не найдено</div>';
  $("#dlist").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
    const it = hits[+b.dataset.i];
    openDrawer(false, false);
    show(it.q);
  }));
}
function openDrawer(on, refocus = true) {
  const d = $("#drawer"), v = $("#veil");
  d.classList.toggle("on", on);
  d.setAttribute("aria-hidden", String(!on));
  $("#sbtn").setAttribute("aria-expanded", String(on));
  if (on) {
    v.hidden = false;
    requestAnimationFrame(() => v.classList.add("on"));
    drawSearch();
    setTimeout(() => { $("#sq").focus(); $("#sq").select(); }, 50);
  } else {
    v.classList.remove("on");
    setTimeout(() => { if (!d.classList.contains("on")) v.hidden = true; }, 250);
    if (refocus) $("#sbtn").focus({ preventScroll: true });
  }
}

async function main() {
  try {
    state.catalog = await getJSON("catalog.json");
  } catch (e) {
    $("#work").innerHTML = `<p class="bad">Каталог не загружен: ${esc(e.message)}</p>`;
    return;
  }
  const opt = async (url, def) => { try { return await getJSON(url); } catch { return def; } };
  [state.strips, state.lamps, state.linear] = await Promise.all([opt("strips.json", []), opt("lamps.json", {}), opt("linear.json", null)]);

  if (EMBED) return show(params.get("a") || "", Object.fromEntries(params));

  buildSearch();
  $("#sbtn").addEventListener("click", () => openDrawer(true));
  $("#dx").addEventListener("click", () => openDrawer(false));
  $("#veil").addEventListener("click", () => openDrawer(false));
  $("#sq").addEventListener("input", drawSearch);
  $("#sq").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); const b = $("#dlist button"); if (b) b.click(); }
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#drawer").classList.contains("on")) openDrawer(false); });

  const route = () => {
    const h = readHash();
    if (h.tab === "report") { drawReport(); return; }
    if (h.a) show(h.a, h);
    else setMsg("Нажмите на лупу справа, чтобы найти светильник, ленту или СП.");
  };
  window.addEventListener("hashchange", () => { if (location.hash === "#report") route(); });
  route();
}
main();
