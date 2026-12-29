#!/usr/bin/env python3
"""Chequeo «doc = código» (docs/guia-astro.md §11, issue #55).

Compara lo que dicen README, docs/ y los textos de la UI con el código y los datos generados.
Python 3.12, solo biblioteca estándar. Sale con 1 ante cualquier desfasaje y con 0 si todo coincide.

Uso, desde la raíz del repo:
    python3 scripts/check_doc_code.py --pytest-log pytest.log    # §11.1 a §11.3 (fuentes)
    python3 scripts/check_doc_code.py --dist site/dist           # suma §11.4 y las marcas en el HTML
Sin --pytest-log corre `pytest --collect-only -q` y compara la cantidad recolectada.

Conteos de pytest: el total real es passed + skipped del log (o lo recolectado). El README documenta
cuatro cifras y se comprueban por separado: «N tests» (total), «Esperado: N passed, 0 skipped» (CI con
GASTOS_DB: todo el total, nada salteado), «(N passed)» con GASTOS_DB (total) y «(P passed, S skipped)» sin
GASTOS_DB (P + S = total, S = las pruebas que el README dice que se saltean, y si el log trae skips, tienen que
ser los mismos). La cifra «Esperado» es la canónica de CI: un log local sin GASTOS_DB se compara contra el total.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import re
import subprocess
import sys
import tomllib
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

REPO = "mirador-civico-cba"
REPO_VIEJO = "gastos-abiertos-cba"
KICKER = "Proyecto ciudadano no oficial · Datos públicos de Córdoba"
AVISO = "Sitio no oficial. Datos de fuentes públicas oficiales."
NOTA_ANOMALIA = "Esto es una anomalía en los datos, no una acusación."

# Menciones históricas del nombre viejo del repo. Se validan por archivo, posición (sección/línea)
# y cantidad exacta. Si se borra o se agrega una, hay que actualizar esta lista en el mismo cambio.
# `seccion`: número del encabezado `## N.` vigente; `empieza`: prefijo de la línea; `ctx`: regex de la línea.
HISTORICAS = [
    {"archivo": "README.md", "n": 1, "ctx": r"se llamaba `gastos-abiertos-cba` hasta el", "max_linea": 3},
    {"archivo": "docs/DECISIONS.md", "n": 1, "empieza": "| D-004 |"},
    {"archivo": "docs/etapa1.md", "n": 1, "ctx": r"User-Agent `gastos-abiertos-cba` \(nombre anterior del repo"},
    {"archivo": "docs/etapa1.md", "n": 1, "ctx": r"el UA pasó de `gastos-abiertos-cba` a `mirador-civico-cba`"},
    {"archivo": "docs/plan-recoleccion.md", "n": 1, "ctx": r"\(antes `gastos-abiertos-cba`;"},
    {"archivo": "docs/guia-astro.md", "n": 1, "seccion": "3", "empieza": "| 0 |"},
    {"archivo": "docs/guia-astro.md", "n": 1, "seccion": "10", "ctx": r"Dirección vieja"},
]

# Repos de este usuario que NO son este repo y pueden aparecer en URLs (lista explícita).
OTROS_REPOS = {"research-lab"}

CARPETAS = ["docs", "src", "web", "site"]
ARCHIVOS_RAIZ = ["README.md", "pyproject.toml"]
# Carpetas que no se recorren (artefactos y entornos, ver el issue #55).
DIRS_EXCLUIDOS = {"node_modules", ".venv", ".git", ".ssh", "dist", ".astro", "reports", "__pycache__"}
# Única exención de archivos: datos generados, fuente de verdad de los conteos y no prosa.
PREFIJOS_GENERADOS = ("site/src/data/", "site/public/gastos/descargas/", "web/data/gastos.json")
# Nunca se leen, estén donde estén (además de cualquier archivo que empiece con «.env»).
SECRETOS = {"auth.json", "service.json"}

NUM = r"\d{1,3}(?:[ \u00a0\u2009\u202f.]\d{3})+|\d+"
PALABRAS = {"un": 1, "una": 1, "uno": 1, "dos": 2, "tres": 3, "cuatro": 4, "cinco": 5, "seis": 6, "siete": 7,
            "ocho": 8, "nueve": 9, "diez": 10}
NUMW = NUM + "|" + "|".join(PALABRAS)
NOTA_VARIANTE = re.compile(r"Esto es una anomal[^.\n]*\.?")

DESCARGAS = "site/public/gastos/descargas"
JSON_ACUM = "site/src/data/gastos-meta.json"
CSV_ACUM = f"{DESCARGAS}/acumulados-devengado.csv"
JSON_MARCAS = "site/src/data/gastos-marcas.json"
MJS = "site/src/modulos/gastos/marcas.mjs"
DOC_CRITERIOS = "docs/criterios-observaciones.md"


def es_secreto(nombre: str) -> bool:
    return nombre.startswith(".env") or nombre in SECRETOS


class Errores:
    def __init__(self) -> None:
        self.items: list[tuple[str, int | None, str, str]] = []

    def add(self, archivo: str, linea: int | None, esperado: str, encontrado: str) -> None:
        self.items.append((archivo, linea, esperado, encontrado))

    def __bool__(self) -> bool:
        return bool(self.items)


def num(s: str) -> int:
    s = s.strip().lower()
    if s in PALABRAS:
        return PALABRAS[s]
    return int(re.sub(r"[ \u00a0\u2009\u202f.]", "", s))


def entero(v) -> int | None:
    try:
        return int(v)
    except (TypeError, ValueError):
        return None


def linea_de(texto: str, pos: int) -> int:
    return texto.count("\n", 0, pos) + 1


class Repo:
    def __init__(self, raiz: Path, err: Errores) -> None:
        self.raiz, self.err = raiz, err
        self._cache: dict[str, str | None] = {}
        self._texto: list[str] | None = None

    def leer(self, rel: str) -> str:
        if rel not in self._cache:
            try:
                self._cache[rel] = (self.raiz / rel).read_text(encoding="utf-8-sig")
            except (OSError, UnicodeDecodeError) as e:
                self._cache[rel] = None
                self.err.add(rel, None, "archivo legible", f"no se pudo leer ({e.__class__.__name__}: {e})")
        return self._cache[rel] or ""

    def json(self, rel: str) -> dict:
        txt = self.leer(rel)
        if not txt:
            return {}
        try:
            data = json.loads(txt)
        except json.JSONDecodeError as e:
            self.err.add(rel, e.lineno, "JSON válido", str(e))
            return {}
        if not isinstance(data, dict):
            self.err.add(rel, 1, "objeto JSON", type(data).__name__)
            return {}
        return data

    def marcas(self) -> list[dict]:
        data = self.json(JSON_MARCAS)
        lista = data.get("marcas", [])
        if not isinstance(lista, list):
            self.err.add(JSON_MARCAS, None, "marcas: lista", type(lista).__name__)
            return []
        return [m for m in lista if isinstance(m, dict)]

    def archivos_texto(self) -> list[str]:
        """Todo archivo de texto de README.md, pyproject.toml, docs/, src/, web/ y site/. Sin symlinks,
        secretos ni artefactos; un archivo con NUL o que no decodifica como UTF-8 es binario."""
        if self._texto is not None:
            return self._texto
        out: list[str] = []
        for r in ARCHIVOS_RAIZ:
            p = self.raiz / r
            if p.is_file() and not p.is_symlink() and not es_secreto(r):
                out.append(r)
        for c in CARPETAS:
            base = self.raiz / c
            if not base.is_dir() or base.is_symlink():
                continue
            for dirpath, dirnames, filenames in os.walk(base):
                dirnames[:] = sorted(d for d in dirnames if d not in DIRS_EXCLUIDOS and not es_secreto(d))
                for f in sorted(filenames):
                    p = Path(dirpath) / f
                    rel = p.relative_to(self.raiz).as_posix()
                    if es_secreto(f) or p.is_symlink() or rel.startswith(PREFIJOS_GENERADOS):
                        continue
                    try:
                        raw = p.read_bytes()
                        if b"\0" in raw:
                            continue
                        self._cache[rel] = raw.decode("utf-8-sig")
                    except (OSError, UnicodeDecodeError):
                        continue
                    out.append(rel)
        self._texto = out
        return out


# ---------------------------------------------------------------- §11.1


def chequeo_nombres(repo: Repo, err: Errores) -> None:
    py = repo.leer("pyproject.toml")
    nombre = REPO
    if py:
        try:
            nombre = tomllib.loads(py).get("project", {}).get("name")
        except tomllib.TOMLDecodeError as e:
            err.add("pyproject.toml", None, "TOML válido", str(e))
    if nombre != REPO:
        m = re.search(r"^name\s*=", py, re.M)
        err.add("pyproject.toml", linea_de(py, m.start()) if m else None, f'[project] name = "{REPO}"', f'"{nombre}"')

    cuenta = Counter()
    url_re = re.compile(r"(?:https?://github\.com/crisesarmiento/|crisesarmiento\.github\.io/)([A-Za-z0-9._-]+)", re.I)
    for rel in repo.archivos_texto():
        seccion = None
        for i, linea in enumerate(repo.leer(rel).split("\n"), 1):
            m = re.match(r"^## (\d+)\.", linea)
            if m:
                seccion = m.group(1)
            # URLs del usuario: este repo, un repo ajeno explícito (OTROS_REPOS) o la mención histórica exacta.
            for u in url_re.finditer(linea):
                slug = u.group(1).removesuffix(".git").rstrip(".")
                if slug in (REPO, *OTROS_REPOS):
                    continue
                if slug == REPO_VIEJO and _entrada_historica(rel, linea, i, seccion) is not None:
                    continue
                err.add(rel, i, f"URL con el repo `{REPO}`", f"`{u.group(0)}`")
            # Búsqueda literal, sensible a mayúsculas.
            for _ in range(linea.count(REPO_VIEJO)):
                idx = _entrada_historica(rel, linea, i, seccion)
                if idx is None:
                    err.add(rel, i, f"ninguna mención de `{REPO_VIEJO}` fuera de la lista permitida (HISTORICAS)",
                            f"mención no permitida: {linea.strip()[:120]}")
                else:
                    cuenta[idx] += 1
    for idx, h in enumerate(HISTORICAS):
        if cuenta[idx] != h["n"]:
            err.add(h["archivo"], None,
                    f"{h['n']} mención(es) histórica(s) de `{REPO_VIEJO}` ({_describe(h)})",
                    f"{cuenta[idx]}; actualizá HISTORICAS en scripts/check_doc_code.py en el mismo cambio")


def _describe(h: dict) -> str:
    partes = []
    if "seccion" in h:
        partes.append(f"§{h['seccion']}")
    if "empieza" in h:
        partes.append(f"línea que empieza con «{h['empieza']}»")
    if "ctx" in h:
        partes.append(f"línea con /{h['ctx']}/")
    if "max_linea" in h:
        partes.append(f"hasta la línea {h['max_linea']}")
    return ", ".join(partes)


def _entrada_historica(rel: str, linea: str, nro: int, seccion: str | None) -> int | None:
    for idx, h in enumerate(HISTORICAS):
        if h["archivo"] != rel:
            continue
        if "seccion" in h and h["seccion"] != seccion:
            continue
        if "empieza" in h and not linea.startswith(h["empieza"]):
            continue
        if "ctx" in h and not re.search(h["ctx"], linea):
            continue
        if "max_linea" in h and nro > h["max_linea"]:
            continue
        return idx
    return None


# ---------------------------------------------------------------- §11.2


def resumen_pytest(texto: str) -> dict[str, int] | None:
    """Última línea de resumen de pytest: {'passed': N, 'skipped': M, ...}."""
    for linea in reversed(texto.splitlines()):
        if re.search(r"\b(?:passed|failed|skipped|errors?)\b", linea) and re.search(r"\bin [\d.]+s", linea):
            return {k.rstrip("s") if k == "errors" else k: int(v)
                    for v, k in re.findall(r"(\d+) (passed|failed|skipped|errors?|xfailed|xpassed|deselected)", linea)}
    return None


def contar_pytest(repo: Repo, err: Errores, log: Path | None) -> tuple[int, int | None, str] | None:
    """(total, skipped o None si no se conoce, origen)."""
    if log is not None:
        try:
            txt = log.read_text(encoding="utf-8", errors="replace")
        except OSError as e:
            err.add(str(log), None, "log de pytest legible", str(e))
            return None
        r = resumen_pytest(txt)
        if r is None:
            err.add(str(log), None, "línea de resumen de pytest («N passed … in Xs»)", "no se encontró")
            return None
        for malo in ("failed", "error"):
            if r.get(malo):
                err.add(str(log), None, f"0 {malo}", f"{r[malo]} {malo}")
        return r.get("passed", 0) + r.get("skipped", 0), r.get("skipped", 0), "el log de pytest"
    try:
        p = subprocess.run([sys.executable, "-m", "pytest", "--collect-only", "-q"], cwd=repo.raiz,
                           capture_output=True, text=True, timeout=600)
    except (OSError, subprocess.TimeoutExpired) as e:
        err.add("pytest --collect-only -q", None, "recolección de tests", str(e))
        return None
    m = re.search(r"(?:(\d+)/)?(\d+) tests? collected", p.stdout + p.stderr)
    if p.returncode != 0 or not m:
        err.add("pytest --collect-only -q", None, "recolección sin errores",
                f"código {p.returncode}: {(p.stdout + p.stderr).strip()[-300:]}")
        return None
    return int(m.group(2)), None, "pytest --collect-only"


def chequeo_pytest(repo: Repo, err: Errores, log: Path | None) -> None:
    cuenta = contar_pytest(repo, err, log)
    if cuenta is None:
        return
    total, skipped, origen = cuenta
    txt = repo.leer("README.md")
    visto: dict[str, int] = Counter()

    def esp(donde: int, esperado: str, m: re.Match) -> None:
        err.add("README.md", linea_de(txt, m.start()), f"{esperado} (según {origen})", m.group(0))

    for m in re.finditer(r"\((\d+) tests\b", txt):
        visto["total"] += 1
        if int(m.group(1)) != total:
            esp(0, f"{total} tests", m)
    saltean = re.search(r"esas\s+(\w+)\s+pruebas\s+se\s+saltean", txt)
    doc_skips = PALABRAS.get(saltean.group(1).lower()) if saltean else None
    for m in re.finditer(r"(\d+) passed(?:, (\d+) skipped)?", txt):
        p = int(m.group(1))
        s = None if m.group(2) is None else int(m.group(2))
        if s is None:  # «(N passed)» con GASTOS_DB: se corre todo
            visto["con_db"] += 1
            if p != total:
                esp(0, f"{total} passed (con GASTOS_DB)", m)
        elif "Esperado" in txt[max(0, m.start() - 25):m.start()]:  # CI: todo corre, nada se saltea
            visto["ci"] += 1
            if (p, s) != (total, 0):
                esp(0, f"{total} passed, 0 skipped", m)
        else:  # sin GASTOS_DB
            visto["local"] += 1
            if p + s != total:
                esp(0, f"passed + skipped = {total}", m)
            if doc_skips is not None and s != doc_skips:
                esp(0, f"{doc_skips} skipped (las pruebas que el README dice que se saltean)", m)
            if skipped and (p, s) != (total - skipped, skipped):
                esp(0, f"{total - skipped} passed, {skipped} skipped", m)
    if saltean is None:
        err.add("README.md", None, "«esas N pruebas se saltean» sin GASTOS_DB", "no se encontró")
    nombres = {"total": "«(N tests»", "ci": "«Esperado: N passed, 0 skipped»", "con_db": "«(N passed)» con GASTOS_DB",
               "local": "«(P passed, S skipped)» sin GASTOS_DB"}
    for k, nombre in nombres.items():
        if not visto[k]:
            err.add("README.md", None, f"el conteo de tests {nombre}", "no se encontró")


CAMPOS_ACUM = [("paresComparados", "pares_comparados"), ("paresConBaja", "pares_con_baja"),
               ("paresConBajaAlCentavo", "pares_con_baja_al_centavo"), ("paresSinDevengado", "pares_sin_devengado")]

PATRONES_ACUM = {
    "paresComparados": rf"\bde\s+\*{{0,2}}({NUM})\*{{0,2}}\s+pares\b",
    "paresConBaja": rf"\b(\d+)\*{{0,2}}\s+(?:bajan\b|bajas\s+de\s+\d|de\s+\*{{0,2}}(?:{NUM})\*{{0,2}}\s+pares)",
    "paresConBajaAlCentavo": r"\b(?:hay\s+(\d+)\*{0,2}\s+bajas|(\d+)\*{0,2}\s+al\s+compararlo\s+al\s+centavo|(\d+)\*{0,2}\s+bajas\s+al\s+centavo)",
    "paresSinDevengado": rf"\b({NUMW})\*{{0,2}}\s+pares\s+(?:tienen|les\s+falta|a\s+los\s+que)",
}
DOCS_ACUM = ["README.md", "docs/desvios.md", "docs/guia-astro.md"]


def chequeo_acumulados(repo: Repo, err: Errores) -> None:
    meta = repo.json(JSON_ACUM)
    csv_txt = repo.leer(CSV_ACUM)
    fila = next(iter(csv.DictReader(csv_txt.splitlines())), {}) if csv_txt else {}
    jtxt = repo.leer(JSON_ACUM)
    esperado: dict[str, int] = {}
    for jk, ck in CAMPOS_ACUM:
        vj, vc = meta.get(jk), entero(fila.get(ck))
        m = re.search(rf'"{jk}"', jtxt)
        lj = linea_de(jtxt, m.start()) if m else None
        if vc is None:
            err.add(CSV_ACUM, 2, f"{ck}: entero", repr(fila.get(ck)))
        elif vj != vc:
            err.add(JSON_ACUM, lj, f"{jk} = {vc} (igual al CSV {CSV_ACUM}, columna {ck}, línea 2)",
                    f"{vj} (el CSV dice {vc})")
        if isinstance(vj, int) and not isinstance(vj, bool):
            esperado[jk] = vj
    for doc in DOCS_ACUM:
        txt = repo.leer(doc)
        for campo, patron in PATRONES_ACUM.items():
            hallados = list(re.finditer(patron, txt, re.I))
            if not hallados:
                err.add(doc, None, f"el conteo de {campo} ({esperado.get(campo)})", "no se encontró ninguna cita")
            for m in hallados:
                valor = num(next(g for g in m.groups() if g))
                if campo in esperado and valor != esperado[campo]:
                    err.add(doc, linea_de(txt, m.start()),
                            f"{campo} = {esperado[campo]} ({JSON_ACUM} y {CSV_ACUM})", f"{valor} («{m.group(0)}»)")


VISTA_RE = re.compile(r"^\|\s*(AC|EMAEE)\s+(\d{4})\b")


def conteos_marcas(marcas: list[dict]) -> dict[tuple[str, str], Counter]:
    vistas: dict[tuple[str, str], Counter] = {}
    for m in marcas:
        partes = str(m.get("clave", "")).split("|")
        v = vistas.setdefault((partes[0], partes[1] if len(partes) > 1 else ""), Counter())
        v[m.get("id")] += 1
        if m.get("id") in ("E1", "E2"):
            v["filas" + m["id"]] += entero(m.get("filasPrograma")) or 0
    return vistas


def chequeo_marcas_tabla(repo: Repo, err: Errores) -> None:
    txt = repo.leer(DOC_CRITERIOS)
    reales = conteos_marcas(repo.marcas())
    vistos = set()

    def prog(cel: str, l: int, nombre: str):
        c = cel.strip().lower()
        if c.startswith("no se evalúa"):
            return 0, 0
        m = re.match(r"^(\d+)\s*/\s*(\d+)$", c)
        if m:
            return int(m.group(1)), int(m.group(2))
        m = re.match(r"^casos actuales:\s*(\d+)$", c)
        if m:
            return int(m.group(1)), 0
        err.add(DOC_CRITERIOS, l, f"{nombre}: «N / M», «casos actuales: N» o «no se evalúa»", f"«{cel.strip()}»")
        return None

    for i, linea in enumerate(txt.split("\n"), 1):
        m = VISTA_RE.match(linea)
        if not m:
            continue
        tipo, ejercicio = m.group(1), m.group(2)
        vistos.add((tipo, ejercicio))
        celdas = linea.strip().strip("|").split("|")
        if len(celdas) != 4:
            err.add(DOC_CRITERIOS, i, "fila de 4 columnas (vista, E1, E2, PD)", linea.strip())
            continue
        real = reales.get((tipo, ejercicio), Counter())
        e1, e2 = prog(celdas[1], i, f"E1 {tipo} {ejercicio}"), prog(celdas[2], i, f"E2 {tipo} {ejercicio}")
        pd = entero(celdas[3].strip())
        if pd is None:
            err.add(DOC_CRITERIOS, i, f"PD {tipo} {ejercicio}: entero", f"«{celdas[3].strip()}»")
        if e1 is not None and e1[0] != real["E1"]:
            err.add(DOC_CRITERIOS, i, f"E1 {tipo} {ejercicio} = {real['E1']} programas ({JSON_MARCAS})", str(e1[0]))
        if e2 is not None and e2 != (real["E2"], real["filasE2"]):
            err.add(DOC_CRITERIOS, i, f"E2 {tipo} {ejercicio} = {real['E2']} / {real['filasE2']} "
                    f"(programas / filas, {JSON_MARCAS})", f"{e2[0]} / {e2[1]}")
        if pd is not None and pd != real["PD"]:
            err.add(DOC_CRITERIOS, i, f"PD {tipo} {ejercicio} = {real['PD']} ({JSON_MARCAS})", str(pd))
    if not vistos:
        err.add(DOC_CRITERIOS, None, "tabla «Conteos por vista» con filas AC/EMAEE", "no se encontró")
    for k in sorted(set(reales) - vistos):
        err.add(DOC_CRITERIOS, None, f"fila para la vista {k[0]} {k[1]} (hay marcas en {JSON_MARCAS})", "falta en la tabla")


def chequeo_descargas(repo: Repo, err: Errores) -> None:
    d = repo.raiz / DESCARGAS
    real = len([p for p in d.iterdir() if p.is_file()]) if d.is_dir() else 0
    txt = repo.leer("README.md")
    visto = False
    for m in re.finditer(r"(?:\*{2})?(\d+)(?:\*{2})?\s+CSV\b", txt):
        if "descargas" not in txt[m.start():m.end() + 160]:
            continue
        visto = True
        if int(m.group(1)) != real:
            err.add("README.md", linea_de(txt, m.start()), f"{real} CSV (archivos en {DESCARGAS}/)", m.group(0))
    if not visto:
        err.add("README.md", None, f"cita de «{real} CSV» de {DESCARGAS}/", "no se encontró")


def chequeo_notas_csv(repo: Repo, err: Errores) -> None:
    """La columna nota_metodologica de los CSV de marcas es la nota literal en todas las filas."""
    d = repo.raiz / DESCARGAS
    for f in sorted(d.glob("marcas-*.csv")) if d.is_dir() else []:
        rel = f"{DESCARGAS}/{f.name}"
        with f.open(encoding="utf-8-sig", newline="") as fh:
            for n, row in enumerate(csv.DictReader(fh), 2):
                if row.get("nota_metodologica") != NOTA_ANOMALIA:
                    err.add(rel, n, f"nota_metodologica = «{NOTA_ANOMALIA}»", f"«{row.get('nota_metodologica')}»")


def chequeo_paginas_documentadas(repo: Repo, err: Errores, dist: Path) -> None:
    paginas = len(list(dist.rglob("*.html")))
    archivos = len([p for p in dist.rglob("*") if p.is_file()])
    docs = ["README.md"] + sorted(f"docs/{p.name}" for p in (repo.raiz / "docs").glob("*.md"))
    pats = [(rf"({NUM})\s+páginas\s+(?:HTML\s+)?(?:generadas|en\s+el\s+build|en\s+`?site/dist)", paginas, "páginas HTML en dist"),
            (rf"(?:genera|generó)\s+({NUM})\s+páginas", paginas, "páginas HTML en dist"),
            (rf"({NUM})\s+archivos\s+generados", archivos, "archivos en dist")]
    for doc in docs:
        txt = repo.leer(doc)
        for pat, real, que in pats:
            for m in re.finditer(pat, txt, re.I):
                if num(m.group(1)) != real:
                    err.add(doc, linea_de(txt, m.start()), f"{real} {que}", f"«{m.group(0)}»")


# ---------------------------------------------------------------- §11.3


def const_js(txt: str, nombre: str) -> tuple[str | None, int | None]:
    m = re.search(rf"\b{nombre}\s*=\s*'((?:[^'\\]|\\.)*)'", txt, re.S)
    if not m:
        return None, None
    return m.group(1).replace("\\'", "'"), linea_de(txt, m.start())


def fmt_umbral(u) -> str:
    return (str(int(u)) if float(u).is_integer() else str(u)).replace(".", ",")


def chips_codigo(repo: Repo, err: Errores, umbral) -> dict[str, str]:
    """Chip de cada caso según la forma exacta de etiquetaMarca: guardas PD y E1 (sin_vigente ? a : b) y
    E2 por defecto. Si la función cambia de forma (otro código, ramas cambiadas) falla en vez de adivinar."""
    txt = repo.leer(MJS)
    m = re.search(r"export function etiquetaMarca\(.*?\n}\n", txt, re.S)
    n = re.search(r"export function nombreCriterio\(.*?\n}\n", txt, re.S)
    if not m or not n:
        err.add(MJS, None, "funciones etiquetaMarca y nombreCriterio", "no se encontraron")
        return {}
    ln = linea_de(txt, m.start())
    forma = re.fullmatch(
        r"export function etiquetaMarca\(marca, umbral\) \{\s*"
        r"if \(marca\.id === 'PD'\) return '([^']+)';\s*"
        r"if \(marca\.id === 'E1'\) return marca\.sin_vigente \? '([^']+)' : '([^']+)';\s*"
        r"return `(Programa · )\$\{nombreCriterio\('E2', umbral\)\}`;\s*\}\n", m.group(0))
    nombre = re.search(r"\n  return `(Devengó menos del \$\{formatoUmbral\(umbral\)\} % del vigente)`;", n.group(0))
    if not forma or not nombre:
        err.add(MJS, ln, "etiquetaMarca: «if (marca.id === 'PD') return …; if (marca.id === 'E1') return marca.sin_vigente ? … : …; "
                "return `Programa · ${nombreCriterio('E2', umbral)}`;» y nombreCriterio terminando en el texto de E2",
                "otra forma; revisá el código o actualizá este chequeo")
        return {}
    e2 = forma.group(4) + nombre.group(1).replace("${formatoUmbral(umbral)}", fmt_umbral(umbral))
    return {"PD": forma.group(1), "E1sin": forma.group(2), "E1": forma.group(3), "E2": e2}


def chips_doc(doc: str) -> dict[str, tuple[str, int]]:
    """Chip de cada caso según la sección del doc (E1, E2, Pagado mayor que devengado)."""
    out: dict[str, tuple[str, int]] = {}
    seccion = None
    for i, linea in enumerate(doc.split("\n"), 1):
        h = re.match(r"^#{2,3}\s+(.*)", linea)
        if h:
            seccion = {"E1": "E1", "E2": "E2", "Pagado mayor que devengado": "PD"}.get(h.group(1).strip())
        sin = re.search(r"con el chip «([^»]+)»", linea)
        c = re.match(r"^Chip:\s*«([^»]+)»", linea)
        if sin and seccion == "E1":
            out["E1sin"] = (sin.group(1), i)
        elif c and seccion:
            out[seccion] = (c.group(1), i)
    return out


def chequeo_umbral_y_textos(repo: Repo, err: Errores) -> object:
    doc = repo.leer(DOC_CRITERIOS)
    valores: dict[str, tuple[str, int | None, float]] = {}
    m = re.search(r"`umbral_e2`\s*=\s*(\d+(?:,\d+)?)\s*%", doc)
    if m:
        valores[DOC_CRITERIOS] = (m.group(1), linea_de(doc, m.start()), float(m.group(1).replace(",", ".")))
    else:
        err.add(DOC_CRITERIOS, None, "«`umbral_e2` = N %»", "no se encontró")
    ew = repo.leer("src/gastos_abiertos/export_web.py")
    m = re.search(r"^umbral_e2\s*=\s*(\d+(?:\.\d+)?)", ew, re.M)
    if m:
        valores["src/gastos_abiertos/export_web.py"] = (m.group(1), linea_de(ew, m.start()), float(m.group(1)))
    else:
        err.add("src/gastos_abiertos/export_web.py", None, "umbral_e2 = N", "no se encontró")
    for rel in (JSON_MARCAS, "web/data/marcas.json"):
        d = repo.json(rel)
        if isinstance(d.get("umbral_e2"), (int, float)):
            valores[rel] = (str(d["umbral_e2"]), None, float(d["umbral_e2"]))
        else:
            err.add(rel, None, "campo umbral_e2 numérico", repr(d.get("umbral_e2")))
    es = repo.leer("src/gastos_abiertos/export_site.py")
    for m in re.finditer(r"^\s*umbral_e2\s*=\s*\d", es, re.M):
        err.add("src/gastos_abiertos/export_site.py", linea_de(es, m.start()),
                "umbral_e2 tomado de export_web, sin literal propio", m.group(0).strip())
    umbral = None
    if valores:
        primero = next(iter(valores.values()))
        umbral = primero[2]
        for rel, (txt, l, v) in valores.items():
            if v != umbral:
                err.add(rel, l, f"umbral_e2 = {primero[0]} (igual en las cuatro fuentes)", txt)

    # Chips: los del doc, caso por caso, contra etiquetaMarca.
    chips = chips_codigo(repo, err, umbral if umbral is not None else 50)
    docs_chips = chips_doc(doc)
    if chips:
        for k, c in chips.items():
            if k not in docs_chips:
                err.add(DOC_CRITERIOS, None, f"chip de {k}: «{c}»", "no aparece en su sección")
            elif docs_chips[k][0] != c:
                err.add(DOC_CRITERIOS, docs_chips[k][1], f"chip de {k} = «{c}» (etiquetaMarca en {MJS})", f"«{docs_chips[k][0]}»")

    # Nota de anomalía en todas las fuentes.
    mj = repo.leer(MJS)
    for rel in (DOC_CRITERIOS, "src/gastos_abiertos/export_site.py", MJS, "site/src/components/epec/Grupo.astro"):
        if NOTA_ANOMALIA not in repo.leer(rel):
            err.add(rel, None, f"«{NOTA_ANOMALIA}»", "no aparece")
    for rel in repo.archivos_texto():
        txt = repo.leer(rel)
        for x in NOTA_VARIANTE.finditer(txt):
            if x.group(0).replace("\\", "") != NOTA_ANOMALIA:
                err.add(rel, linea_de(txt, x.start()), f"«{NOTA_ANOMALIA}»", f"«{x.group(0)}»")

    # Nota larga de PD: constantes de marcas.mjs contra el texto literal de los docs.
    pre, _ = const_js(mj, "NOTA_PD_PREFIJO")
    suf, _ = const_js(mj, "NOTA_PD_SUFIJO")
    if pre and suf:
        completa = f"{pre} {NOTA_ANOMALIA} {suf}"
        if completa not in doc:
            err.add(DOC_CRITERIOS, None, f"nota de PD literal: «{completa[:80]}…»",
                    f"no coincide con NOTA_PD_PREFIJO/SUFIJO de {MJS}")
    else:
        err.add(MJS, None, "NOTA_PD_PREFIJO y NOTA_PD_SUFIJO", "no se encontraron")
    return umbral


def chequeo_textos_fijos_fuente(repo: Repo, err: Errores) -> None:
    base = "site/src/layouts/Base.astro"
    txt = repo.leer(base)
    for nombre, esp in (("KICKER", KICKER), ("AVISO", AVISO)):
        v, l = const_js(txt, nombre)
        if v != esp:
            err.add(base, l, f"{nombre} = «{esp}»", f"«{v}»")
    for rel in ("README.md", "docs/guia-astro.md"):
        t = repo.leer(rel)
        for esp in (KICKER, AVISO):
            if esp not in t:
                err.add(rel, None, f"«{esp}»", "no aparece")
    # Toda mención del kicker o del aviso tiene que ser exacta.
    for rel in repo.archivos_texto():
        if rel.endswith(".json"):
            continue
        t = repo.leer(rel)
        for x in re.finditer(r"Proyecto ciudadano no oficial[^\n.»`*|]*", t):
            if not x.group(0).replace("\\", "").startswith(KICKER):
                err.add(rel, linea_de(t, x.start()), f"«{KICKER}»", f"«{x.group(0).strip()}»")
        for x in re.finditer(r"Sitio no oficial[^\n»`*|]*", t):
            if not x.group(0).replace("\\", "").startswith(AVISO):
                err.add(rel, linea_de(t, x.start()), f"«{AVISO}»", f"«{x.group(0).strip()}»")


# ---------------------------------------------------------------- §11.4 y marcas en el HTML

VOID = {"meta", "link", "br", "img", "input", "hr", "area", "base", "col", "embed", "source", "track", "wbr"}
NO_VISIBLE = {"script", "style", "template", "noscript", "head", "title"}  # el texto de estas etiquetas no se muestra


class Pagina(HTMLParser):
    """Texto visible de una página y, por cada `<details class="mk" data-id>`, su chip (primer `<summary>`
    directo) y sus notas (`<p class="nota">`)."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[dict] = []
        self.texto: list[str] = []
        self.redireccion = False
        self.hay_casos = False
        self.marcas: list[dict] = []
        self._marca: dict | None = None

    def _visible(self) -> bool:
        return not any(e["tag"] in NO_VISIBLE for e in self.stack)

    def handle_starttag(self, tag, attrs):
        a = {k: (v or "") for k, v in attrs}
        if tag == "meta" and a.get("http-equiv", "").lower() == "refresh":
            self.redireccion = True
        if tag in VOID:
            return
        if "data-casos" in a:
            self.hay_casos = True
        e = {"tag": tag, "collect": None, "rol": None, "marca": None}
        clases = a.get("class", "").split()
        if tag == "details" and "mk" in clases and "data-id" in a:
            self._marca = {"id": a["data-id"], "chip": None, "notas": [], "ancla": a.get("id", "")}
            e["marca"] = self._marca
        elif self._marca is not None:
            propio = next((x for x in reversed(self.stack) if x["tag"] == "details"), None)
            if tag == "summary" and self._marca["chip"] is None and propio is not None and propio["marca"] is self._marca:
                e["collect"], e["rol"] = [], "chip"
            elif tag == "p" and "nota" in clases:
                e["collect"], e["rol"] = [], "nota"
        self.stack.append(e)

    def handle_startendtag(self, tag, attrs):
        if tag == "meta":
            self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i]["tag"] != tag:
                continue
            while len(self.stack) > i:
                e = self.stack.pop()
                if self._marca is not None and e["collect"] is not None:
                    t = re.sub(r"\s+", " ", "".join(e["collect"])).strip()
                    if e["rol"] == "chip":
                        self._marca["chip"] = t
                    else:
                        self._marca["notas"].append(t)
                if e["marca"] is not None:
                    self.marcas.append(e["marca"])
                    self._marca = None
            break

    def handle_data(self, data):
        if not self._visible():
            return
        self.texto.append(data)
        for e in self.stack:
            if e["collect"] is not None:
                e["collect"].append(data)

    def visible(self) -> str:
        return re.sub(r"\s+", " ", " ".join(self.texto))


def chequeo_dist(repo: Repo, err: Errores, dist: Path, umbral) -> list[str]:
    redirecciones: list[str] = []
    contenido = 0
    chips = chips_codigo(repo, Errores(), umbral if umbral is not None else 50)
    mj = repo.leer(MJS)
    pre, _ = const_js(mj, "NOTA_PD_PREFIJO")
    suf, _ = const_js(mj, "NOTA_PD_SUFIJO")
    nota_pd = f"{pre} {NOTA_ANOMALIA} {suf}" if pre and suf else None
    marcas = repo.marcas()
    esperados = Counter()
    for m in marcas:
        sin = m.get("id") == "E1" and "vigente de $ 0,00" in str(m.get("calculo", ""))
        esperados["E1sin" if sin else m.get("id")] += 1
    vistos = Counter()
    for p in sorted(dist.rglob("*.html")):
        rel = p.relative_to(dist).as_posix()
        donde = f"{dist.as_posix()}/{rel}"
        parser = Pagina()
        parser.feed(p.read_text(encoding="utf-8", errors="replace"))
        parser.close()
        if parser.redireccion:
            redirecciones.append(rel)
            continue
        contenido += 1
        vis = parser.visible()
        for nombre, textoesp in (("kicker", KICKER), ("aviso", AVISO)):
            if textoesp not in vis:
                err.add(donde, None, f"{nombre} visible: «{textoesp}»", "no aparece en el texto de la página")
        # Resúmenes con casos (índice de Gastos, vistas por tipo) y la ficha de EPEC con la pregunta: nota visible.
        if (parser.hay_casos or rel == "empresas-publicas/epec/index.html") and NOTA_ANOMALIA not in vis:
            err.add(donde, None, f"nota «{NOTA_ANOMALIA}» en la página", "no aparece")
        for mk in parser.marcas:
            ident = mk["id"]
            chip = re.sub(r"^(?:Marca:\s*)?(?:ⓘ\s*)?", "", mk["chip"] or "")
            tipos = ("E1", "E1sin") if ident == "E1" else (ident,)
            validos = [chips[t] for t in tipos if t in chips]
            if not mk["chip"]:
                err.add(donde, None, f"chip de la marca {ident} (#{mk['ancla']})", "sin chip")
            elif chips and chip not in validos:
                err.add(donde, None, f"chip de {ident}: {validos}", f"«{chip}» (#{mk['ancla']})")
            else:
                vistos[next((t for t in tipos if chips.get(t) == chip), ident)] += 1
            nota = nota_pd if ident == "PD" else NOTA_ANOMALIA
            if nota is not None and nota not in mk["notas"]:
                err.add(donde, None, f"nota de la marca {ident} (#{mk['ancla']}): «{nota[:90]}»", str(mk["notas"] or "sin nota"))
    if not contenido:
        err.add(dist.as_posix(), None, "al menos una página HTML de contenido", "no hay ninguna")
    for k, n in esperados.items():
        if n and not vistos[k]:
            err.add(dist.as_posix(), None, f"al menos un chip «{chips.get(k, k)}» ({n} marcas en {JSON_MARCAS})",
                    "ninguna página lo muestra")
    chequeo_paginas_documentadas(repo, err, dist)
    return redirecciones


# ---------------------------------------------------------------- CLI


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Chequeo «doc = código» (docs/guia-astro.md §11).")
    ap.add_argument("--raiz", default=None, help="raíz del repo (por defecto, la del script)")
    ap.add_argument("--dist", nargs="?", const="site/dist", default=None,
                    help="carpeta del build; sin valor, site/dist. Relativa a --raiz. Suma §11.4 y las marcas en el HTML")
    ap.add_argument("--pytest-log", default=None, help="log de una corrida de pytest; sin él se recolectan los tests")
    a = ap.parse_args(argv)

    raiz = Path(a.raiz).resolve() if a.raiz else Path(__file__).resolve().parent.parent
    err = Errores()
    repo = Repo(raiz, err)

    log = None
    if a.pytest_log:
        log = Path(a.pytest_log)
        if not log.is_absolute() and (raiz / log).exists():
            log = raiz / log

    def correr(f, *args):
        try:
            return f(repo, err, *args)
        except Exception as e:  # entrada malformada: se informa como desfasaje, sin traceback
            err.add(f.__name__, None, "chequeo sin errores", f"{type(e).__name__}: {e}")
            return None

    correr(chequeo_nombres)
    correr(chequeo_pytest, log)
    correr(chequeo_acumulados)
    correr(chequeo_marcas_tabla)
    correr(chequeo_descargas)
    correr(chequeo_notas_csv)
    umbral = correr(chequeo_umbral_y_textos)
    correr(chequeo_textos_fijos_fuente)

    redirecciones: list[str] = []
    if a.dist is not None:
        dist = Path(a.dist)
        if not dist.is_absolute():
            dist = raiz / dist
        if not dist.is_dir():
            err.add(a.dist, None, "carpeta del build (site/dist)", "no existe: falta correr `npm run build` en site/")
        else:
            redirecciones = correr(chequeo_dist, dist, umbral) or []
        if redirecciones:
            print(f"Redirecciones meta refresh excluidas ({len(redirecciones)}): " + ", ".join(redirecciones))
    if err:
        vistos: set = set()
        for item in err.items:
            if item in vistos:
                continue
            vistos.add(item)
            arch, l, esp, enc = item
            print(f"{arch}{':' + str(l) if l else ''}: esperaba {esp}; encontró {enc}")
        print(f"\nFALLÓ doc = código: {len(vistos)} desfasaje(s).", file=sys.stderr)
        return 1
    print(f"OK doc = código ({'§11.1–§11.3' + (' y §11.4 (HTML)' if a.dist is not None else '')}).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
