"""Tests de scripts/check_doc_code.py con repos mínimos en tmp_path (issue #55).

El script se invoca como CLI (sys.executable) con --raiz / --pytest-log / --dist.
Los tests miran el código de salida y señales estables (rutas, nombres de archivo),
no el texto exacto de los diagnósticos.
"""
import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "check_doc_code.py"

OLD = "gastos-abiertos-cba"
NOTA = "Esto es una anomalía en los datos, no una acusación."
NOTA_PD_PREFIJO = ("En los archivos oficiales, el pagado acumulado de esta fila supera al devengado acumulado. "
    "En general se paga lo que ya se devengó, así que lo esperable es que el pagado sea igual o menor.")
NOTA_PD_SUFIJO = "Fuente: transparencia.cba.gov.ar, ejecuciones presupuestarias."
NOTA_PD = f"{NOTA_PD_PREFIJO} {NOTA} {NOTA_PD_SUFIJO}"
KICKER = "Proyecto ciudadano no oficial · Datos públicos de Córdoba"
AVISO = "Sitio no oficial. Datos de fuentes públicas oficiales."
CHIP_PD = "Fila · Pagado mayor que devengado"
CHIP_E1 = "Programa · Devengado mayor que el vigente"
CHIP_E1_SIN = "Programa · Devengado sin crédito vigente"
CHIP_E2 = "Programa · Devengó menos del 50 % del vigente"
REPO_URL = "https://github.com/crisesarmiento/mirador-civico-cba"
PAGES_URL = "https://crisesarmiento.github.io/mirador-civico-cba/"

CSV_DESCARGAS = [
    "acumulados-devengado.csv", "totales.csv",
    "gastos-ac-2024.csv", "gastos-ac-2025.csv", "gastos-ac-2026.csv",
    "gastos-emaee-2024.csv", "gastos-emaee-2025.csv", "gastos-emaee-2026.csv",
    "marcas-ac-2024.csv", "marcas-ac-2025.csv", "marcas-ac-2026.csv",
    "marcas-emaee-2024.csv", "marcas-emaee-2025.csv", "marcas-emaee-2026.csv",
]

README = f"""# Mirador Cívico Córdoba

**Mirador Cívico Córdoba** · {KICKER}. Es un solo portal con módulos; Gastos es el primero. Este repo se llamaba `{OLD}` hasta el 09/12/2026 (ver [D-004](docs/DECISIONS.md)). Código: {REPO_URL}. Sitio: {PAGES_URL}

La página de inicio usa el layout común con la bajada «{KICKER}» y el aviso «{AVISO}».

Astro copia los **14 CSV** de `site/public/gastos/descargas/` a `dist/gastos/descargas/`.

Ver [`docs/desvios.md`](docs/desvios.md): De 16 202 pares de cortes, 96 bajan al comparar el devengado redondeado al peso y 97 al compararlo al centavo; 3 pares tienen el devengado nulo en uno de los dos cortes y no se evalúan como bajas.

## CI

- **`pytest`**: Python 3.12. Corre `.venv/bin/python -m pytest -q` con `GASTOS_DB=data/processed/gastos.duckdb`. Esperado: **191 passed, 0 skipped**; falla si hay tests salteados.

5. Tests: `.venv/bin/python -m pytest -q` (191 tests, sin red). Para incluir las pruebas de `export_web` que requieren la base real, usá `GASTOS_DB=/ruta/a/gastos.duckdb .venv/bin/python -m pytest -q` (191 passed); sin `GASTOS_DB`, esas dos pruebas se saltean (189 passed, 2 skipped).
"""

DECISIONS = f"""# Decisiones

| ID | Fecha | Decisión |
|---|---|---|
| D-004 | 09/12/2026 | El portal se llama «Mirador Cívico Córdoba» (`mirador-civico-cba`); el repo se llamaba `{OLD}`. |
"""

ETAPA1 = f"""# Etapa 1

- `/ejecuciones-presupuestarias/` → **403 CloudFront** con el User-Agent `{OLD}` (nombre anterior del repo).
- Fila de prueba.
- Fila de prueba.
- 09/12/2026: el UA pasó de `{OLD}` a `mirador-civico-cba` solo por el renombre del repo (D-004).
"""

PLAN = f"""# Plan de recolección

- Un worker, delay ≥10 s. UA `mirador-civico-cba` (antes `{OLD}`; ver D-004).
"""

GUIA = f"""# Guía para migrar a Astro

**Mirador Cívico Córdoba** · {KICKER}.

## 3. Plan de migración en pasos chicos

| Paso | Qué entra | Cómo se verifica |
|---|---|---|
| 0 | Esta guía, D-003, D-004 y el renombre del repo en docs y README. | `rg -n {OLD}` solo da menciones históricas; tests existentes en verde. |
| 2 | Layout común con el aviso «{AVISO}» y la bajada «{KICKER}». | Visual. |
| 8 | Páginas fijas: límites del dato (96 de 16 202 pares). | Cada cifra enlaza al glosario. |

## 4. Flujo de datos

- **Acumulados que bajan entre cortes:** se conserva el conteo histórico de **96 de 16 202 pares** al comparar devengados redondeados al peso. El export también reporta **97** bajas al centavo y **3** pares a los que les falta el devengado en uno de los dos cortes.

## 10. Portabilidad: de GitHub Pages a Vercel

- **Dirección vieja.** La dirección anterior de Pages, `https://crisesarmiento.github.io/{OLD}/`, **da 404**. Hay que actualizar a {PAGES_URL}.

## 11. «Doc = código» en CI

Un chequeo en CI compara lo que dicen los docs y el README con el código.
"""

DESVIOS = """# Desvíos

Un acumulado de devengado debería no disminuir entre cortes. El conteo histórico de 96 bajas de 16 202 pares se reproduce al comparar los devengados redondeados al peso entero. A tres pares les falta el devengado en uno de los dos cortes y no se evalúan como bajas. Al comparar al centavo hay 97 bajas.
"""

CRITERIOS = f"""# Criterios de observaciones y marcas de dato

## E1

Chip: «{CHIP_E1}».

Si vigente = 0 y devengado > 0, es E1 con el chip «{CHIP_E1_SIN}», sin porcentaje.

La nota «{NOTA}» la agrega la UI en su propia línea.

casos actuales: 0

## E2

El umbral fijo y público es **`umbral_e2` = 50 %**.

Chip: «{CHIP_E2}».

## Pagado mayor que devengado

Chip: «{CHIP_PD}».

> {NOTA_PD}

## Conteos por vista y reproducción

| Vista | E1 (programas, cierre dic.) | E2 (programas / filas, cierre dic.) | `PD` (filas, último corte) |
|---|---|---|---|
| AC 2024 | casos actuales: 0 | 1 / 3 | 1 |
| AC 2025 | casos actuales: 0 | 0 / 0 | 0 |
| AC 2026 (corte de junio) | no se evalúa | no se evalúa | 0 |
| EMAEE 2024 | casos actuales: 0 | 0 / 0 | 0 |
| EMAEE 2025 | casos actuales: 0 | 0 / 0 | 0 |
| EMAEE 2026 (corte de junio) | no se evalúa | no se evalúa | 0 |
"""

PYPROJECT = """[project]
name = "mirador-civico-cba"
version = "0.1.0"
"""

EXPORT_WEB = "umbral_e2 = 50\n"
EXPORT_SITE = f'NOTA_ANOMALIA = "{NOTA}"\n'

MARCAS_MJS = f"""export const NOTA_ANOMALIA = '{NOTA}';
export const NOTA_PD_PREFIJO = '{NOTA_PD_PREFIJO}';
export const NOTA_PD_SUFIJO = '{NOTA_PD_SUFIJO}';
export const formatoUmbral = (u) => String(u).replace('.', ',');
export function nombreCriterio(id, umbral) {{
  if (id === 'PD') return 'Pagado mayor que devengado';
  if (id === 'E1') return 'Devengado mayor que el vigente';
  return `Devengó menos del ${{formatoUmbral(umbral)}} % del vigente`;
}}
export function etiquetaMarca(marca, umbral) {{
  if (marca.id === 'PD') return '{CHIP_PD}';
  if (marca.id === 'E1') return marca.sin_vigente ? '{CHIP_E1_SIN}' : '{CHIP_E1}';
  return `Programa · ${{nombreCriterio('E2', umbral)}}`;
}}
"""

GRUPO_ASTRO = f"""---
const NOTA_ANOMALIA = '{NOTA}';
---
<p>{{NOTA_ANOMALIA}}</p>
"""

BASE_ASTRO = f"""---
const NOMBRE = 'Mirador Cívico Córdoba';
const KICKER = '{KICKER}';
const AVISO = '{AVISO}';
---
<html><body><p class="kicker">{{KICKER}}</p><p>{{AVISO}}</p></body></html>
"""

META = {
    "indicador": "acumulados-devengado",
    "paresComparados": 16202,
    "paresSinDevengado": 3,
    "paresConBaja": 96,
    "paresConBajaAlCentavo": 97,
}

FUENTE = {"archivo": ["Corrida-Dic-2024::Gastos Administración Central - Acumulado Diciembre 2024.xlsx"]}
MARCAS_SITE = {
    "indicador": "marcas-gastos",
    "umbral_e2": 50,
    "marcas": [
        {"id": "PD", "alcance": "fila", "clave": "AC|2024|109|219 - Ministerio|556 - Programa|02|30000|30100",
         "calculo": "Pagado $ 1,01 − devengado $ 1,00 = $ 0,01 · corte 31/12/2024", "corte": "2024-12-31",
         "fuente": FUENTE},
        {"id": "E2", "alcance": "programa", "clave": "AC|2024|109|557 - Fondo",
         "calculo": "Al cierre de 2024, este programa devengó el 15,3 % de su presupuesto vigente ($ 15,30 de $ 100,00). El criterio marca menos del 50 %.",
         "corte": "2024-12-31", "fuente": FUENTE, "filasPrograma": 3},
    ],
}
MARCAS_WEB = {"version": 1, "tipos_activos": ["PD", "E1", "E2"], "umbral_e2": 50, "marcas": []}

CSV_MARCAS_CAB = ("tipo,ejercicio,id_marca,alcance,clave,calculo,nota_metodologica,fecha_corte,"
                  "fuente_archivo,fuente_filas,fecha_verificacion,pagina_oficial\n")
CSV_MARCAS_AC_2024 = (
    CSV_MARCAS_CAB
    + f'AC,2024,PD,fila,AC|2024|109|219 - Ministerio|556 - Programa|02|30000|30100,"Pagado $ 1,01",'
      f'"{NOTA}",2024-12-31,Corrida-Dic-2024::x.xlsx,1297,2026-11-16,https://transparencia.cba.gov.ar/\n'
    + f'AC,2024,E2,programa,AC|2024|109|557 - Fondo,"Al cierre de 2024",'
      f'"{NOTA}",2024-12-31,Corrida-Dic-2024::x.xlsx,1; 2; 3,2026-11-16,https://transparencia.cba.gov.ar/\n'
)


def _escribir(raiz: Path, ruta: str, texto: str) -> None:
    destino = raiz / ruta
    destino.parent.mkdir(parents=True, exist_ok=True)
    destino.write_text(texto, encoding="utf-8")


def _json(datos) -> str:
    return json.dumps(datos, ensure_ascii=False, indent=1) + "\n"


def _pagina(cuerpo: str = "", kicker: bool = True, aviso: bool = True, extra_head: str = "") -> str:
    return (
        f'<!doctype html><html lang="es-AR"><head><meta charset="utf-8">{extra_head}<title>t</title></head><body>'
        + (f'<p class="kicker">{KICKER}</p>' if kicker else "")
        + f"<main>{cuerpo}</main>"
        + (f"<footer><p>{AVISO}</p></footer>" if aviso else "")
        + "</body></html>"
    )


PAGINA_PD = f'<details class="mk mk-pd" id="pd-1" data-id="PD"><summary>{CHIP_PD}</summary><p class="nota">{NOTA_PD}</p></details>'
PAGINA_E2 = f'<details class="mk mk-e2" id="e2-1" data-id="E2"><summary>{CHIP_E2}</summary><p class="nota">{NOTA}</p></details>'


def _repo(raiz: Path) -> Path:
    """Repo mínimo y coherente: todos los chequeos de fuente pasan."""
    _escribir(raiz, "README.md", README)
    _escribir(raiz, "pyproject.toml", PYPROJECT)
    _escribir(raiz, "docs/DECISIONS.md", DECISIONS)
    _escribir(raiz, "docs/etapa1.md", ETAPA1)
    _escribir(raiz, "docs/plan-recoleccion.md", PLAN)
    _escribir(raiz, "docs/guia-astro.md", GUIA)
    _escribir(raiz, "docs/desvios.md", DESVIOS)
    _escribir(raiz, "docs/criterios-observaciones.md", CRITERIOS)
    _escribir(raiz, "src/gastos_abiertos/export_web.py", EXPORT_WEB)
    _escribir(raiz, "src/gastos_abiertos/export_site.py", EXPORT_SITE)
    _escribir(raiz, "web/data/marcas.json", _json(MARCAS_WEB))
    _escribir(raiz, "web/index.html", f'<a href="{REPO_URL}">repo</a>\n')
    _escribir(raiz, "site/src/data/gastos-meta.json", _json(META))
    _escribir(raiz, "site/src/data/gastos-marcas.json", _json(MARCAS_SITE))
    _escribir(raiz, "site/src/modulos/gastos/marcas.mjs", MARCAS_MJS)
    _escribir(raiz, "site/src/components/epec/Grupo.astro", GRUPO_ASTRO)
    _escribir(raiz, "site/src/layouts/Base.astro", BASE_ASTRO)
    descargas = "site/public/gastos/descargas/"
    for nombre in CSV_DESCARGAS:
        _escribir(raiz, descargas + nombre, CSV_MARCAS_CAB if nombre.startswith("marcas-") else "indicador\n")
    _escribir(raiz, descargas + "marcas-ac-2024.csv", CSV_MARCAS_AC_2024)
    _escribir(
        raiz, descargas + "acumulados-devengado.csv",
        "indicador,pares_comparados,pares_sin_devengado,pares_con_baja,pares_con_baja_al_centavo\n"
        "acumulados-devengado,16202,3,96,97\n",
    )
    # Carpetas excluidas del escaneo: con el nombre viejo no deben molestar.
    _escribir(raiz, "site/node_modules/pkg/README.md", f"{OLD}\n")
    _escribir(raiz, ".venv/lib/x.py", f"{OLD}\n")
    _escribir(raiz, "reports/informe.md", f"{OLD}\n")
    _escribir(raiz, "site/.astro/cache.json", f'"{OLD}"\n')
    return raiz


def _dist(raiz: Path) -> Path:
    dist = raiz / "site" / "dist"
    _escribir(dist, "index.html", _pagina("<h1>Inicio</h1>"))
    _escribir(dist, "gastos/index.html", _pagina("<h1>Gastos</h1>"))
    _escribir(dist, "gastos/pd/index.html", _pagina(PAGINA_PD))
    _escribir(dist, "gastos/e2/index.html", _pagina(PAGINA_E2))
    _escribir(
        dist, "viejo/index.html",
        '<!doctype html><meta http-equiv="refresh" content="0; url=/nuevo/"><title>Redirigiendo</title>',
    )
    return dist


def _log(raiz: Path, linea: str = "191 passed in 12.34s") -> Path:
    log = raiz / "pytest.log"
    log.write_text(f"...........\n{linea}\n", encoding="utf-8")
    return log


def _correr(raiz: Path, *extra: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--raiz", str(raiz), *extra],
        capture_output=True, text=True, timeout=120, cwd=raiz,
    )


def _salida(r: subprocess.CompletedProcess) -> str:
    return r.stdout + r.stderr


def _cambiar(raiz: Path, ruta: str, viejo: str, nuevo: str) -> None:
    archivo = raiz / ruta
    texto = archivo.read_text(encoding="utf-8")
    assert viejo in texto, f"el fixture no contiene {viejo!r} en {ruta}"
    archivo.write_text(texto.replace(viejo, nuevo, 1), encoding="utf-8")


@pytest.fixture
def repo(tmp_path):
    return _repo(tmp_path / "repo")


def _falla(repo: Path, ruta, *extra: str) -> str:
    """`ruta` puede ser una tupla: alcanza con que aparezca alguna (p. ej. meta JSON o CSV)."""
    r = _correr(repo, *extra)
    assert r.returncode != 0, _salida(r)
    rutas = (ruta,) if isinstance(ruta, str) else ruta
    assert any(x in _salida(r) for x in rutas), _salida(r)
    return _salida(r)


# --- positivos -------------------------------------------------------------


def test_fixture_coherente_pasa_chequeos_de_fuente(repo):
    r = _correr(repo, "--pytest-log", str(_log(repo)))
    assert r.returncode == 0, _salida(r)


def test_fixture_coherente_pasa_con_dist_y_lista_redirecciones(repo):
    _dist(repo)
    r = _correr(repo, "--pytest-log", str(_log(repo)), "--dist", str(repo / "site" / "dist"))
    assert r.returncode == 0, _salida(r)
    assert "viejo" in _salida(r)  # la redirección meta refresh se informa aparte


def test_miles_con_punto_o_espacio_fino_equivalen(repo):
    _cambiar(repo, "docs/desvios.md", "16 202", "16.202")
    _cambiar(repo, "README.md", "16 202", "16\u202f202")
    _cambiar(repo, "docs/guia-astro.md", "**96 de 16 202 pares**", "**96 de 16\u2009202 pares**")
    r = _correr(repo, "--pytest-log", str(_log(repo)))
    assert r.returncode == 0, _salida(r)


# --- §11.1 nombres y URLs --------------------------------------------------


def test_mencion_nueva_en_archivo_no_permitido(repo):
    _escribir(repo, "src/gastos_abiertos/extra.py", f'UA = "{OLD}"\n')
    _falla(repo, "extra.py", "--pytest-log", str(_log(repo)))


def test_mencion_nueva_en_doc_no_permitido(repo):
    _escribir(repo, "docs/nuevo.md", f"Antes `{OLD}`.\n")
    _falla(repo, "nuevo.md", "--pytest-log", str(_log(repo)))


@pytest.mark.parametrize("ruta", ["README.md", "docs/plan-recoleccion.md"])
def test_mencion_extra_en_archivo_permitido(repo, ruta):
    with (repo / ruta).open("a", encoding="utf-8") as f:
        f.write(f"\nOtra vez `{OLD}`.\n")
    _falla(repo, ruta, "--pytest-log", str(_log(repo)))


@pytest.mark.parametrize("ruta", ["README.md", "docs/etapa1.md", "docs/guia-astro.md"])
def test_mencion_historica_borrada(repo, ruta):
    texto = (repo / ruta).read_text(encoding="utf-8")
    (repo / ruta).write_text(texto.replace(OLD, "mirador-civico-cba", 1), encoding="utf-8")
    _falla(repo, ruta, "--pytest-log", str(_log(repo)))


def test_mencion_de_guia_en_seccion_equivocada(repo):
    # Misma cantidad (2) en el archivo, pero una pasa del §10 al §11.
    _cambiar(repo, "docs/guia-astro.md", f"https://crisesarmiento.github.io/{OLD}/", "la dirección vieja")
    with (repo / "docs/guia-astro.md").open("a", encoding="utf-8") as f:
        f.write(f"\nAdemás `{OLD}`.\n")
    _falla(repo, "guia-astro.md", "--pytest-log", str(_log(repo)))


@pytest.mark.parametrize(
    "ruta,url",
    [
        ("web/index.html", f"https://github.com/crisesarmiento/{OLD}"),
        ("README.md", f"https://github.com/crisesarmiento/{OLD}/blob/main/docs/guia-astro.md"),
        ("src/gastos_abiertos/export_web.py", f"# https://crisesarmiento.github.io/{OLD}/"),
    ],
)
def test_url_con_el_nombre_viejo(repo, ruta, url):
    with (repo / ruta).open("a", encoding="utf-8") as f:
        f.write(f"\n{url}\n")
    _falla(repo, ruta, "--pytest-log", str(_log(repo)))


def test_pyproject_con_otro_nombre(repo):
    _cambiar(repo, "pyproject.toml", 'name = "mirador-civico-cba"', 'name = "otro-nombre"')
    _falla(repo, "pyproject.toml", "--pytest-log", str(_log(repo)))


# --- §11.2 conteos ---------------------------------------------------------


@pytest.mark.parametrize(
    "viejo,nuevo",
    [
        ("**191 passed, 0 skipped**", "**190 passed, 0 skipped**"),
        ("(191 tests,", "(190 tests,"),
        ("(189 passed, 2 skipped)", "(188 passed, 2 skipped)"),
        ("(191 passed);", "(190 passed);"),  # con base, aislado
        ("(189 passed, 2 skipped)", "(188 passed, 3 skipped)"),  # mismo total, otro reparto
    ],
)
def test_conteo_de_tests_del_readme_distinto(repo, viejo, nuevo):
    _cambiar(repo, "README.md", viejo, nuevo)
    _falla(repo, "README.md", "--pytest-log", str(_log(repo)))


def test_log_de_pytest_con_otro_total(repo):
    r = _correr(repo, "--pytest-log", str(_log(repo, "192 passed in 12.34s")))
    assert r.returncode != 0, _salida(r)


def test_log_de_pytest_sin_linea_de_resumen(repo):
    log = repo / "pytest.log"
    log.write_text("collecting ...\nalgo sin resumen\n", encoding="utf-8")
    r = _correr(repo, "--pytest-log", str(log))
    assert r.returncode != 0, _salida(r)


def test_log_de_pytest_con_skipped_distinto(repo):
    r = _correr(repo, "--pytest-log", str(_log(repo, "190 passed, 1 skipped in 12.34s")))
    assert r.returncode != 0, _salida(r)


def test_sin_log_pasa_si_collect_only_coincide_con_el_readme(repo):
    # Fixture realista en miniatura: 3 tests; con base 3 passed, sin base 1 passed + 2 skipped.
    _escribir(repo, "tests/test_mini.py", "def test_a():\n    pass\n\n\ndef test_b():\n    pass\n\n\ndef test_c():\n    pass\n")
    for viejo, nuevo in [("**191 passed, 0 skipped**", "**3 passed, 0 skipped**"), ("(191 tests,", "(3 tests,"),
                         ("(191 passed)", "(3 passed)"), ("(189 passed, 2 skipped)", "(1 passed, 2 skipped)")]:
        _cambiar(repo, "README.md", viejo, nuevo)
    r = _correr(repo)
    assert r.returncode == 0, _salida(r)


def test_sin_log_compara_contra_collect_only(repo):
    # La carpeta tests/ del fixture recolecta 1 test: el README dice 191 → desfasaje.
    _escribir(repo, "tests/test_uno.py", "def test_uno():\n    assert True\n")
    r = _correr(repo)
    assert r.returncode != 0, _salida(r)


@pytest.mark.parametrize(
    "ruta,viejo,nuevo",
    [
        ("README.md", "16 202", "16 203"),
        ("README.md", "97 al compararlo al centavo", "98 al compararlo al centavo"),
        ("README.md", "3 pares tienen", "4 pares tienen"),
        ("docs/desvios.md", "96 bajas de 16 202", "96 bajas de 16 300"),
        ("docs/guia-astro.md", "**96 de 16 202 pares**", "**96 de 16 000 pares**"),
        ("docs/guia-astro.md", "**3** pares", "**5** pares"),
        ("site/src/data/gastos-meta.json", '"paresConBaja": 96', '"paresConBaja": 90'),
        ("site/public/gastos/descargas/acumulados-devengado.csv", "16202,3,96,97", "16202,3,96,98"),
    ],
)
def test_conteo_de_acumulados_distinto(repo, ruta, viejo, nuevo):
    _cambiar(repo, ruta, viejo, nuevo)
    nombre = ruta.split("/")[-1]
    _falla(repo, (nombre, "gastos-meta.json", "acumulados-devengado.csv") if nombre.endswith(".csv") else nombre,
           "--pytest-log", str(_log(repo)))


def test_cantidad_de_csv_distinta(repo):
    _cambiar(repo, "README.md", "**14 CSV**", "**13 CSV**")
    _falla(repo, "README.md", "--pytest-log", str(_log(repo)))


# --- §11.3 marcas ----------------------------------------------------------


@pytest.mark.parametrize(
    "viejo,nuevo",
    [
        ("| AC 2024 | casos actuales: 0 | 1 / 3 | 1 |", "| AC 2024 | casos actuales: 0 | 2 / 3 | 1 |"),  # E2 programas
        ("| AC 2024 | casos actuales: 0 | 1 / 3 | 1 |", "| AC 2024 | casos actuales: 0 | 1 / 4 | 1 |"),  # E2 filas
        ("| AC 2024 | casos actuales: 0 | 1 / 3 | 1 |", "| AC 2024 | casos actuales: 0 | 1 / 3 | 17 |"),  # PD
        ("| AC 2025 | casos actuales: 0 |", "| AC 2025 | casos actuales: 1 |"),  # E1
    ],
)
def test_conteo_de_marcas_distinto(repo, viejo, nuevo):
    _cambiar(repo, "docs/criterios-observaciones.md", viejo, nuevo)
    _falla(repo, "criterios-observaciones.md", "--pytest-log", str(_log(repo)))


def test_conteo_de_marcas_distinto_en_el_json(repo):
    datos = json.loads((repo / "site/src/data/gastos-marcas.json").read_text(encoding="utf-8"))
    datos["marcas"].append(dict(datos["marcas"][0], clave="AC|2024|109|219 - Ministerio|556 - Programa|03|30000|30100"))
    _escribir(repo, "site/src/data/gastos-marcas.json", _json(datos))
    r = _correr(repo, "--pytest-log", str(_log(repo)))
    assert r.returncode != 0, _salida(r)


@pytest.mark.parametrize(
    "ruta,viejo,nuevo",
    [
        ("docs/criterios-observaciones.md", "`umbral_e2` = 50 %", "`umbral_e2` = 40 %"),
        ("src/gastos_abiertos/export_web.py", "umbral_e2 = 50", "umbral_e2 = 40"),
        ("site/src/data/gastos-marcas.json", '"umbral_e2": 50', '"umbral_e2": 40'),
        ("web/data/marcas.json", '"umbral_e2": 50', '"umbral_e2": 40'),
    ],
)
def test_umbral_e2_distinto(repo, ruta, viejo, nuevo):
    _cambiar(repo, ruta, viejo, nuevo)
    _falla(repo, ruta.split("/")[-1], "--pytest-log", str(_log(repo)))


@pytest.mark.parametrize(
    "ruta",
    [
        "docs/criterios-observaciones.md",
        "src/gastos_abiertos/export_site.py",
        "site/src/modulos/gastos/marcas.mjs",
        "site/src/components/epec/Grupo.astro",
        "site/public/gastos/descargas/marcas-ac-2024.csv",
    ],
)
def test_nota_de_anomalia_alterada(repo, ruta):
    texto = (repo / ruta).read_text(encoding="utf-8")
    assert NOTA in texto
    (repo / ruta).write_text(texto.replace(NOTA, "Esto es una anomalía, no una acusación."), encoding="utf-8")
    _falla(repo, ruta.split("/")[-1], "--pytest-log", str(_log(repo)))


@pytest.mark.parametrize(
    "ruta,viejo,nuevo",
    [
        ("docs/criterios-observaciones.md", CHIP_PD, "Fila · Pagado superior al devengado"),
        ("docs/criterios-observaciones.md", CHIP_E1, "Programa · Devengado supera el vigente"),
        ("docs/criterios-observaciones.md", CHIP_E2, "Programa · Devengó poco del vigente"),
        ("site/src/modulos/gastos/marcas.mjs", CHIP_PD, "Fila · Pagado superior al devengado"),
        ("site/src/modulos/gastos/marcas.mjs", "Devengó menos del ${formatoUmbral(umbral)} % del vigente",
         "Devengó poco del ${formatoUmbral(umbral)} % del vigente"),
    ],
)
def test_chip_alterado(repo, ruta, viejo, nuevo):
    _cambiar(repo, ruta, viejo, nuevo)
    _falla(repo, ruta.split("/")[-1], "--pytest-log", str(_log(repo)))


# --- §11.4 y marcas en el HTML de site/dist --------------------------------


def test_dist_inexistente(repo):
    r = _correr(repo, "--pytest-log", str(_log(repo)), "--dist", str(repo / "site" / "dist"))
    assert r.returncode != 0
    assert "npm run build" in _salida(r)


def test_dist_sin_paginas_html(repo):
    (repo / "site" / "dist").mkdir(parents=True)
    r = _correr(repo, "--pytest-log", str(_log(repo)), "--dist", str(repo / "site" / "dist"))
    assert r.returncode != 0, _salida(r)


@pytest.mark.parametrize("pagina", ["index.html", "gastos/pd/index.html"])
@pytest.mark.parametrize("falta", ["aviso", "kicker"])
def test_pagina_de_dist_sin_aviso_o_sin_kicker(repo, pagina, falta):
    dist = _dist(repo)
    cuerpo = PAGINA_PD if pagina == "gastos/pd/index.html" else ""
    kw = {"aviso": falta != "aviso", "kicker": falta != "kicker"}
    _escribir(dist, pagina, _pagina(cuerpo, **kw))
    salida = _falla(repo, pagina, "--pytest-log", str(_log(repo)), "--dist", str(dist))
    assert "viejo" in salida  # la redirección sigue listada aparte, sin evaluarse


def test_pagina_de_dist_con_texto_fijo_alterado(repo):
    dist = _dist(repo)
    _escribir(dist, "gastos/index.html", _pagina("").replace("Datos públicos", "Datos publicos"))
    _falla(repo, "gastos/index.html", "--pytest-log", str(_log(repo)), "--dist", str(dist))


def test_redireccion_sin_aviso_no_se_evalua_como_pagina(repo):
    dist = _dist(repo)  # viejo/index.html no tiene aviso ni kicker
    r = _correr(repo, "--pytest-log", str(_log(repo)), "--dist", str(dist))
    assert r.returncode == 0, _salida(r)
    assert "viejo" in _salida(r)


def test_chip_de_marca_alterado_en_una_pagina_de_dist(repo):
    dist = _dist(repo)
    _escribir(dist, "gastos/pd/index.html", _pagina(PAGINA_PD.replace(CHIP_PD, "Fila · Pagado superior")))
    _falla(repo, "gastos/pd/index.html", "--pytest-log", str(_log(repo)), "--dist", str(dist))


def test_nota_ausente_en_pagina_de_dist_con_marca(repo):
    dist = _dist(repo)
    _escribir(dist, "gastos/e2/index.html", _pagina(PAGINA_E2.replace(NOTA, "")))
    _falla(repo, "gastos/e2/index.html", "--pytest-log", str(_log(repo)), "--dist", str(dist))


def test_nota_alterada_en_pagina_de_dist_con_marca(repo):
    dist = _dist(repo)
    _escribir(dist, "gastos/pd/index.html", _pagina(PAGINA_PD.replace(NOTA, "Es una anomalía.")))
    _falla(repo, "gastos/pd/index.html", "--pytest-log", str(_log(repo)), "--dist", str(dist))


@pytest.mark.parametrize("pagina,chip", [("gastos/pd/index.html", CHIP_PD), ("gastos/e2/index.html", CHIP_E2)])
def test_chip_ausente_de_todo_el_html_aunque_haya_marcas(repo, pagina, chip):
    dist = _dist(repo)
    _escribir(dist, pagina, _pagina("<h1>Sin marcas</h1>"))
    r = _correr(repo, "--pytest-log", str(_log(repo)), "--dist", str(dist))
    assert r.returncode != 0, _salida(r)
    assert chip in _salida(r) or "PD" in _salida(r) or "E2" in _salida(r)


def test_cantidad_de_paginas_documentada_coincide_con_el_build(repo):
    dist = _dist(repo)  # 5 páginas HTML, una de ellas redirección
    with (repo / "README.md").open("a", encoding="utf-8") as f:
        f.write("\nEl build generó 5 páginas.\n")
    r = _correr(repo, "--pytest-log", str(_log(repo)), "--dist", str(dist))
    assert r.returncode == 0, _salida(r)


def test_cantidad_de_paginas_documentada_distinta_del_build(repo):
    dist = _dist(repo)
    with (repo / "README.md").open("a", encoding="utf-8") as f:
        f.write("\nEl build generó 1362 páginas.\n")
    _falla(repo, "README.md", "--pytest-log", str(_log(repo)), "--dist", str(dist))
