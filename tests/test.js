import fs from "fs";
import * as P from "../site/photometry.js";
const dir = "photometry";
let fail = 0;
const ok = (c, msg) => { if (!c) { fail++; console.log("  ✗", msg); } };
for (const f of fs.readdirSync(dir).filter((x) => /\.(ies|ldt)$/i.test(x))) {
  const ext = f.split(".").pop();
  const m = P.parse(fs.readFileSync(`${dir}/${f}`, "utf8"), ext);
  const s = P.summary(m);
  console.log(f.padEnd(42), `Φ=${s.flux.toFixed(1)} P=${s.power} ${s.cct}K beam=${s.beam0?.toFixed(1)} sym=${m.sym} dims=${JSON.stringify(m.dims)}`);
  // круг: -> IES -> LDT -> IES
  const ies = P.writeIES(m), ldt = P.writeLDT(m);
  const a = P.parseIES(ies), b = P.parseLDT(ldt);
  const b2 = P.parseIES(P.writeIES(b)), a2 = P.parseLDT(P.writeLDT(a));
  for (const [x, name] of [[a, "ies"], [b, "ldt"], [b2, "ldt→ies"], [a2, "ies→ldt"]]) {
    ok(Math.abs(x.lumFlux - m.lumFlux) / m.lumFlux < 0.005, `${f} ${name} flux ${x.lumFlux} vs ${m.lumFlux}`);
    for (const g of [0, 15, 30, 45, 60, 89]) for (const c of [0, 45, 90, 200])
      ok(Math.abs(P.intensityAt(x, c, g) - P.intensityAt(m, c, g)) <= 0.002 * P.intensityAt(m, 0, 0) + 1e-6, `${f} ${name} I(${c},${g}) ${P.intensityAt(x, c, g)} vs ${P.intensityAt(m, c, g)}`);
    ok(Math.abs(x.power - m.power) < 0.01, `${f} ${name} power`);
  }
}
// лента: сравнение с шаблоном генератора
const spec = { article: "201210", name: "SU-TEST", power: 9.6, flux: 1008, cct: 4000, cri: 90, cut: 50, width: 8 };
const seg = P.stripSegment(spec, 0.13, 0.7);
console.log(seg.fileName, seg.length, seg.model.lumFlux, seg.model.power);
ok(seg.length === 0.1 && seg.model.lumFlux === 71 && seg.model.power === 1, "strip segment rules");
const ldt = P.writeLDT(seg.model, { ityp: 2, fileName: seg.fileName + ".ldt" });
console.log(ldt.split("\r\n").slice(0, 45).join(" | "));
const back = P.parseLDT(ldt);
ok(Math.abs(back.lumFlux - 71) < 0.01, "strip ldt flux");
console.log(P.writeIES(seg.model).split("\r\n").slice(0, 9).join("\n"));
console.log(fail ? `FAIL ${fail}` : "ALL OK");
