#!/usr/bin/env python3
"""Собирает сайт фотометрической библиотеки.

Читает:
  photometry/            — все файлы IES и LDT (можно с подпапками)
  data/accessories.csv   — типы аксессуаров (необязательно)
  data/strips.xlsx       — характеристики лент (лист Specifications из генератора)
  data/lamps.xlsx        — каталог ламп
  data/linear.json       — настройки конфигуратора линейных светильников
Пишет в _site/:
  index.html, app.js, ... (копия site/)
  photometry/...          (копия файлов)
  catalog.json, strips.json, linear.json, report.json

Правило имени файла:
  <артикул>[ + <аксессуар>]...[ @ <режим>].ies|.ldt
"""
import csv
import json
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "photometry"
DATA = ROOT / "data"
SITE = ROOT / "site"
OUT = ROOT / "_site"

NAME_RE = re.compile(r"^[^+@]+$")


# ---------- типы аксессуаров ----------
def load_accessory_types():
    """data/accessories.csv: code;type;label  (разделитель ; или ,)"""
    path = DATA / "accessories.csv"
    table = {}
    if path.exists():
        text = path.read_text(encoding="utf-8-sig")
        delim = ";" if text.count(";") >= text.count(",") else ","
        for row in csv.DictReader(text.splitlines(), delimiter=delim):
            code = (row.get("code") or "").strip()
            if code:
                table[code.lower()] = {
                    "type": (row.get("type") or "").strip() or "Аксессуар",
                    "label": (row.get("label") or "").strip(),
                }
    return table


def guess_type(code):
    c = code.lower()
    if re.fullmatch(r"\d{4,6}", c):
        return "Лампа"
    if c.startswith("lens") or "lens" in c:
        return "Линза"
    if any(k in c for k in ("honeycomb", "grid", "louver", "grille")):
        return "Антибликовая решётка"
    if any(k in c for k in ("filter", "diffuser")):
        return "Светофильтр"
    return "Аксессуар"


# ---------- короткое описание файла ----------
def read_text(path):
    raw = path.read_bytes()
    for enc in ("utf-8", "cp1251", "latin-1"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1", errors="replace")


def peek_family(path, text):
    """Название серии: IES [LUMINAIRE], LDT строка 9."""
    if path.suffix.lower() == ".ies":
        m = re.search(r"^\s*\[LUMINAIRE\]\s*(.+)$", text, re.M)
        return m.group(1).strip() if m else ""
    lines = text.splitlines()
    return lines[8].strip() if len(lines) > 8 else ""


def check_file(path, text):
    """Мини-проверка формата. Возвращает текст ошибки или None."""
    if path.suffix.lower() == ".ies":
        if "TILT=" not in text.upper():
            return "в IES нет строки TILT="
        return None
    lines = text.splitlines()
    if len(lines) < 40:
        return "LDT слишком короткий"
    try:
        int(float(lines[3])); int(float(lines[5]))
    except ValueError:
        return "LDT: строки 4 и 6 должны быть числами (Mc, Ng)"
    return None


# ---------- разбор имени ----------
def parse_name(stem):
    mode = None
    if " @ " in stem:
        stem, mode = stem.split(" @ ", 1)
        mode = mode.strip()
        if "@" in mode or "+" in mode:
            raise ValueError("после « @ » не должно быть « + » или второго «@»")
    parts = [p.strip() for p in stem.split(" + ")]
    for p in parts:
        if not p or not NAME_RE.match(p):
            raise ValueError("пустая часть или лишний «+»/«@»; разделители пишутся с пробелами: « + », « @ »")
    return parts[0], parts[1:], mode


def build_catalog():
    acc_table = load_accessory_types()
    items = {}
    problems = []
    files = sorted(p for p in SRC.rglob("*") if p.is_file())
    for path in files:
        rel = path.relative_to(SRC).as_posix()
        ext = path.suffix.lower()
        if ext not in (".ies", ".ldt"):
            if path.name not in (".gitkeep", "README.md"):
                problems.append({"file": rel, "error": "не IES и не LDT — пропущен"})
            continue
        try:
            article, accs, mode = parse_name(path.stem)
        except ValueError as e:
            problems.append({"file": rel, "error": f"имя файла: {e}"})
            continue
        text = read_text(path)
        err = check_file(path, text)
        if err:
            problems.append({"file": rel, "error": err})
            continue
        it = items.setdefault(article, {"article": article, "family": "", "configs": {}})
        it["family"] = it["family"] or peek_family(path, text)
        key = " + ".join(accs) + (" @ " + mode if mode else "")
        cfg = it["configs"].setdefault(key, {"acc": accs, "mode": mode, "files": {}})
        fmt = ext[1:]
        if fmt in cfg["files"]:
            problems.append({"file": rel, "error": f"дубликат: такая конфигурация уже есть ({cfg['files'][fmt]})"})
            continue
        cfg["files"][fmt] = "photometry/" + rel

    accessories = {}
    for it in items.values():
        for cfg in it["configs"].values():
            for a in cfg["acc"]:
                if a not in accessories:
                    t = acc_table.get(a.lower())
                    accessories[a] = t or {"type": guess_type(a), "label": ""}
    catalog = {
        "articles": [
            {**it, "configs": list(it["configs"].values())}
            for it in sorted(items.values(), key=lambda x: x["article"])
        ],
        "accessories": accessories,
    }
    return catalog, problems


# ---------- лента ----------
def build_strips(problems):
    path = DATA / "strips.xlsx" if (DATA / "strips.xlsx").exists() else None
    if not path:
        return []
    import openpyxl  # noqa: E402

    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    ws = wb["Specifications"]
    rows = ws.iter_rows(values_only=True)
    head = [str(h).strip() if h else "" for h in next(rows)]
    col = {h: i for i, h in enumerate(head)}
    need = ["Article NEW", "Article LONG", "Power", "Luminous flux", "CCT",
            "Voltage", "IP", "CRI", "Cutting interval", "Width"]
    miss = [n for n in need if n not in col]
    if miss:
        problems.append({"file": path.name, "error": "нет столбцов: " + ", ".join(miss)})
        return []
    out = []
    for r in rows:
        if r[col["Article NEW"]] is None:
            continue
        try:
            out.append({
                "article": str(r[col["Article NEW"]]).strip(),
                "old": str(r[col["Article OLD"]]).strip() if "Article OLD" in col and r[col["Article OLD"]] else "",
                "name": str(r[col["Article LONG"]]).strip(),
                "power": float(r[col["Power"]]),
                "flux": float(r[col["Luminous flux"]]),
                "cct": int(r[col["CCT"]]),
                "voltage": r[col["Voltage"]],
                "ip": r[col["IP"]],
                "cri": r[col["CRI"]],
                "cut": float(r[col["Cutting interval"]]),
                "width": float(r[col["Width"]]),
            })
        except (TypeError, ValueError):
            problems.append({"file": path.name, "error": f"лента {r[col['Article NEW']]}: нечисловые данные или формула без значения"})
    return out


# ---------- каталог ламп ----------
LAMP_COLS = {
    "article": "Артикул", "socket": "Цоколь", "flux": "Световой поток", "cct": "Цветовая температура",
    "cri": "Индекс цветопередачи", "power": "Мощность", "beam": "Угол рассеивания",
    "type": "Тип", "dim": "Диммирование",
}


def build_lamps(problems):
    """data/lamps.xlsx: артикул, цоколь, поток, ЦТ, Ra, мощность, угол, тип, диммирование."""
    path = DATA / "lamps.xlsx"
    if not path.exists():
        return {}
    import openpyxl

    ws = openpyxl.load_workbook(path, read_only=True, data_only=True).worksheets[0]
    rows = ws.iter_rows(values_only=True)
    head = [str(h or "").strip() for h in next(rows)]
    col = {}
    for key, word in LAMP_COLS.items():
        i = next((i for i, h in enumerate(head) if h.lower().startswith(word.lower())), None)
        if i is None and key in ("article", "socket", "flux", "power"):
            problems.append({"file": "data/lamps.xlsx", "error": f"нет столбца «{word}»"})
            return {}
        col[key] = i
    out = {}
    for r in rows:
        get = lambda k: (r[col[k]] if col.get(k) is not None and col[k] < len(r) else None)
        art = get("article")
        if art is None or str(art).strip() == "":
            continue
        art = str(art).strip()
        num = lambda v: (float(str(v).replace(",", ".")) if v not in (None, "") else None)
        try:
            out[art] = {
                "socket": str(get("socket") or "").strip(),
                "flux": num(get("flux")),
                "cct": str(get("cct") or "").strip(),
                "cri": str(get("cri") or "").strip(),
                "power": num(get("power")),
                "beam": num(get("beam")),
                "type": str(get("type") or "").strip(),
                "dim": str(get("dim") or "").strip(),
            }
        except ValueError:
            problems.append({"file": "data/lamps.xlsx", "error": f"лампа {art}: нечисловое значение"})
    return out


# ---------- защита коммерческой тайны ----------
ALLOWED_SHEETS = {"Specifications"}
FORBIDDEN_WORDS = ("себестоим", "ррц", "наценк", "сс катушки", "сс за 1", "сс за уп", "сс за шт",
                   "скидка партн", "цена партн", "расчёт сс", "расчет сс")
SHEET_EXT = (".xls", ".xlsx", ".xlsm", ".xlsb", ".ods", ".csv")


WARNINGS = []


def personal_info(p, rel):
    """Предупреждает о личных данных в таблице: автор, путь к папке, макросы."""
    import re
    import zipfile

    z = zipfile.ZipFile(p)
    names = z.namelist()
    core = z.read("docProps/core.xml").decode("utf-8", "ignore") if "docProps/core.xml" in names else ""
    who = [m for m in re.findall(r"<(?:dc:creator|cp:lastModifiedBy)>([^<]*)<", core) if m.strip() and m.strip() != "openpyxl"]
    if who:
        WARNINGS.append(f"{rel}: в свойствах файла указан автор ({', '.join(who)})")
    if "absPath" in z.read("xl/workbook.xml").decode("utf-8", "ignore"):
        WARNINGS.append(f"{rel}: в книге сохранён путь к папке на компьютере")
    if "xl/vbaProject.bin" in names:
        WARNINGS.append(f"{rel}: в книге есть макросы — сохраните как .xlsx без макросов")


def secrecy_check():
    """Останавливает сборку, если в репозитории есть таблица, похожая на калькулятор
    с себестоимостью. Разрешены только data/strips.xlsx и data/lamps.xlsx."""
    bad = []
    allowed = {DATA / "strips.xlsx", DATA / "accessories.csv", DATA / "lamps.xlsx"}
    for p in ROOT.rglob("*"):
        if not p.is_file() or ".git" in p.parts or "node_modules" in p.parts or OUT in p.parents:
            continue
        rel = p.relative_to(ROOT).as_posix()
        name = p.name.lower()
        if "калькулятор" in name or "себестоим" in name:
            bad.append(f"{rel}: подозрительное имя файла")
            continue
        if p.suffix.lower() in (".otf", ".ttf", ".woff", ".woff2", ".eot"):
            bad.append(f"{rel}: файлы шрифтов не публикуем — лицензия на шрифт не разрешает раздавать файлы")
            continue
        if p.suffix.lower() in SHEET_EXT and p not in allowed:
            bad.append(f"{rel}: таблицы в репозитории запрещены (кроме data/strips.xlsx и data/lamps.xlsx)")
            continue
        if p.suffix.lower() in (".xlsx", ".xlsm"):
            personal_info(p, rel)
        texts = []
        if p.name in ("package-lock.json",):
            continue
        if p.suffix.lower() in (".xlsx", ".xlsm"):
            import openpyxl
            wb = openpyxl.load_workbook(p, read_only=True, data_only=True)
            extra = [n for n in wb.sheetnames if n not in ALLOWED_SHEETS]
            if p.name == "lamps.xlsx":
                extra = wb.sheetnames[1:]  # каталог ламп — один лист
            if extra:
                bad.append(f"{rel}: лишние листы {extra}")
            for ws in wb.worksheets:
                for row in ws.iter_rows(values_only=True):
                    texts += [str(v) for v in row if isinstance(v, str)]
        elif p.suffix.lower() in (".json", ".csv", ".md", ".txt", ".ies", ".ldt", ".html", ".js", ".css"):
            texts.append(p.read_text(encoding="utf-8", errors="ignore"))
        if p.name == "build.py":
            continue
        low = " ".join(texts).lower()
        found = [w for w in FORBIDDEN_WORDS if w in low]
        if found:
            bad.append(f"{rel}: найдены слова {found}")
    return bad


def main():
    bad = secrecy_check()
    if bad:
        print("СБОРКА ОСТАНОВЛЕНА: возможна утечка коммерческой информации")
        for b in bad:
            print("  ✗", b)
            print(f"::error::{b}")
        print("Удалите файл из репозитория и из истории коммитов (см. README).")
        return 1
    for w in WARNINGS:
        print("  ! " + w)
        print(f"::warning::{w}. Excel: Файл → Сведения → Проверить книгу → удалить личные данные.")
    if OUT.exists():
        shutil.rmtree(OUT)
    shutil.copytree(SITE, OUT)
    shutil.copytree(SRC, OUT / "photometry", ignore=shutil.ignore_patterns(".gitkeep"))

    catalog, problems = build_catalog()
    strips = build_strips(problems)
    lamps = build_lamps(problems)
    # аксессуар из каталога ламп — источник света; цоколь светильника — по его лампам
    for code, info in catalog["accessories"].items():
        if code in lamps:
            info["type"] = "Источник света"
    for art in catalog["articles"]:
        sockets = {lamps[a]["socket"] for c in art["configs"] for a in c["acc"] if a in lamps}
        if len(sockets) == 1:
            art["socket"] = sockets.pop()

    # библиотека графика: версия задана в package.json, ставится npm install
    pc = ROOT / "node_modules" / "@maytoni" / "polar-chart" / "dist" / "polar-chart.iife.js"
    if not pc.exists():
        print("::error::Нет polar-chart: выполните npm install")
        return 1
    (OUT / "vendor").mkdir(exist_ok=True)
    shutil.copy(pc, OUT / "vendor" / "polar-chart.iife.js")
    pc_version = json.loads((pc.parent.parent / "package.json").read_text(encoding="utf-8")).get("version", "?")
    print(f"polar-chart {pc_version}")
    linear = json.loads((DATA / "linear.json").read_text(encoding="utf-8")) if (DATA / "linear.json").exists() else None

    dump = lambda name, obj: (OUT / name).write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    dump("catalog.json", catalog)
    dump("strips.json", strips)
    if linear:
        dump("linear.json", linear)
    dump("lamps.json", lamps)
    dump("report.json", problems)
    dump("meta.json", {"polarChart": pc_version})

    n_cfg = sum(len(a["configs"]) for a in catalog["articles"])
    print(f"Артикулов: {len(catalog['articles'])}, конфигураций: {n_cfg}, лент: {len(strips)}, ламп: {len(lamps)}")
    if problems:
        print(f"\nПроблемы ({len(problems)}):")
        for p in problems:
            print(f"  ✗ {p['file']}: {p['error']}")
        # аннотации для GitHub Actions
        for p in problems:
            print(f"::warning file=photometry/{p['file']}::{p['error']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
