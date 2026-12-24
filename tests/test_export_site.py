import csv
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from collections import defaultdict
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from itertools import combinations
from pathlib import Path

import duckdb
import pytest

from gastos_abiertos import export_site
from gastos_abiertos.export_site import ExportError, a_centavos, exportar, main, validar_fecha_iso

RAIZ = Path(__file__).resolve().parents[1]
PROCESSED = RAIZ / "data" / "processed"
CAMPOS_FILA = {
    "tipo", "ejercicio", "jurisdiccion_codigo", "unidad", "programa", "partida_principal", "finalidad",
    "funcion", "unidad_monto", "presupuestoVigenteCentavos", "compromisoCentavos", "devengadoCentavos",
    "pagadoCentavos", "fecha", "fechaVerificacion", "fuente", "esCalculo",
}
CAMPOS_META = {
    "indicador", "paresComparados", "paresSinDevengado", "paresConBaja", "paresConBajaAlCentavo", "valoresNominales", "fecha", "fechaVerificacion",
    "fuente", "esCalculo", "formula",
}
MONTOS = ("presupuesto_vigente", "compromiso", "devengado", "pagado")
DIMS = ("jurisdiccion_codigo", "unidad", "programa", "partida_principal", "finalidad", "funcion")
SALIDA_JSON = {"presupuesto_vigente": "presupuestoVigenteCentavos", "compromiso": "compromisoCentavos",
               "devengado": "devengadoCentavos", "pagado": "pagadoCentavos"}


def _construir_base(processed, db):
    spec = importlib.util.spec_from_file_location("build_db", RAIZ / "scripts" / "build_db_from_processed.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    mod.construir_base(processed=processed, db=db)


@pytest.fixture(scope="session")
def base_real(tmp_path_factory):
    """DuckDB temporal construido desde los CSV versionados (no usa data/processed/gastos.duckdb)."""
    d = tmp_path_factory.mktemp("processed")
    for csv_ in PROCESSED.glob("*.csv"):
        shutil.copy(csv_, d / csv_.name)
    _construir_base(d, d / "gastos.duckdb")
    return d / "gastos.duckdb"


@pytest.fixture(scope="session")
def salida(base_real, tmp_path_factory):
    out = tmp_path_factory.mktemp("salida")
    exportar(db=base_real, out=out)
    return out


def leer(out):
    return (json.loads((out / "gastos.json").read_text(encoding="utf-8")),
            json.loads((out / "gastos-meta.json").read_text(encoding="utf-8")))


def csv_filas():
    with (PROCESSED / "hecho_agregado.csv").open(newline="", encoding="utf-8") as f:
        lector = csv.DictReader(f)
        return list(lector)


def dec(txt):
    return Decimal(txt) if txt != "" else None


def cent(txt):
    d = dec(txt)
    return None if d is None else int(d * 100)


def test_campos_exactos_y_totales_contra_recalculo_independiente(salida):
    filas, meta = leer(salida)
    assert all(set(f) == CAMPOS_FILA for f in filas)
    assert set(meta) == CAMPOS_META
    # Recálculo independiente en Python desde el CSV: último corte por (tipo, ejercicio).
    todas = csv_filas()
    ultimo = {}
    for r in todas:
        k = (r["tipo"], r["ejercicio"])
        ultimo[k] = max(ultimo.get(k, ""), r["fecha_corte"])
    esperadas = [r for r in todas if r["fecha_corte"] == ultimo[(r["tipo"], r["ejercicio"])]]
    assert len(filas) == len(esperadas)
    esperado, obtenido = defaultdict(lambda: [0] * 8), defaultdict(lambda: [0] * 8)
    for r in esperadas:
        acc = esperado[(r["tipo"], int(r["ejercicio"]), r["fecha_corte"])]
        for i, m in enumerate(MONTOS):
            c = cent(r[m])
            if c is not None:
                acc[i] += c
            else:
                acc[4 + i] += 1
    for f in filas:
        acc = obtenido[(f["tipo"], f["ejercicio"], f["fecha"])]
        for i, m in enumerate(MONTOS):
            c = f[SALIDA_JSON[m]]
            if c is not None:
                acc[i] += c
            else:
                acc[4 + i] += 1
    assert dict(obtenido) == dict(esperado)


def test_totales_contra_sql_de_la_vista(base_real, salida):
    """gastos-totales.json (SUM de DuckDB) contra una consulta SQL independiente y contra gastos.json."""
    totales = json.loads((salida / "gastos-totales.json").read_text(encoding="utf-8"))
    filas, _ = leer(salida)
    with duckdb.connect(str(base_real), read_only=True) as con:
        sql = con.execute("""
            SELECT tipo, ejercicio, max(fecha_corte),
                   sum(CAST(presupuesto_vigente * 100 AS HUGEINT)), sum(CAST(compromiso * 100 AS HUGEINT)),
                   sum(CAST(devengado * 100 AS HUGEINT)), sum(CAST(pagado * 100 AS HUGEINT))
            FROM v_agregado_ultimo_corte GROUP BY 1, 2 ORDER BY 1, 2""").fetchall()
    assert len(totales) == len(sql) == 6
    campos = tuple(SALIDA_JSON.values())
    for t, (tipo, ejercicio, corte, *montos) in zip(totales, sql):
        assert (t["tipo"], t["ejercicio"], t["fecha"]) == (tipo, ejercicio, corte.isoformat())
        assert [t[c] for c in campos] == montos
        propias = [f for f in filas if (f["tipo"], f["ejercicio"]) == (tipo, ejercicio)]
        for c in campos:
            vals = [f[c] for f in propias if f[c] is not None]
            assert t[c] == (sum(vals) if vals else None)
        assert t["indicador"] == "totales-gastos" and t["unidad_monto"] == "centavos" and t["esCalculo"] is True
        assert t["fuente"]["archivo"] == "data/processed/hecho_agregado.csv"
        assert t["fuente"]["fila"] == min(f["fuente"]["fila"] for f in propias)
        assert t["fuente"]["paginaOficial"] == export_site.PAGINA_OFICIAL and t["formula"].strip()
        assert all(t[c] is None or type(t[c]) is int and abs(t[c]) <= 2**53 - 1 for c in campos)
    assert totales[3]["compromisoCentavos"] is None  # EMAEE: sin compromiso en ninguna fila


def test_nulos_dimensiones_y_tipos(salida):
    filas, _ = leer(salida)
    esperadas = csv_filas()
    ultimo = {}
    for r in esperadas:
        ultimo[(r["tipo"], r["ejercicio"])] = max(ultimo.get((r["tipo"], r["ejercicio"]), ""), r["fecha_corte"])
    esperadas = [r for r in esperadas if r["fecha_corte"] == ultimo[(r["tipo"], r["ejercicio"])]]
    nulos_csv = {m: sum(1 for r in esperadas if r[m] == "") for m in MONTOS}
    nulos_json = {m: sum(1 for f in filas if f[SALIDA_JSON[m]] is None) for m in MONTOS}
    assert nulos_json == nulos_csv
    for f in filas:
        assert type(f["ejercicio"]) is int and f["unidad_monto"] == "centavos" and f["esCalculo"] is False
        for m in SALIDA_JSON.values():
            assert f[m] is None or (type(f[m]) is int and abs(f[m]) <= 2**53 - 1)
        for d in DIMS:
            assert f[d] is None or isinstance(f[d], str)


def test_fuente_fila_apunta_a_la_linea_real_del_csv(salida):
    filas, _ = leer(salida)
    with (PROCESSED / "hecho_agregado.csv").open(newline="", encoding="utf-8") as f:
        lector = csv.reader(f)
        encabezado = next(lector)
        por_linea = {}
        while True:
            inicio = lector.line_num + 1
            try:
                por_linea[inicio] = dict(zip(encabezado, next(lector)))
            except StopIteration:
                break
    lineas = set()
    for f in filas:
        r = por_linea[f["fuente"]["fila"]]
        lineas.add(f["fuente"]["fila"])
        assert f["fuente"]["archivo"] == r["corrida_id"]
        assert f["fuente"]["paginaOficial"] == export_site.PAGINA_OFICIAL
        assert (f["tipo"], f["ejercicio"], f["fecha"]) == (r["tipo"], int(r["ejercicio"]), r["fecha_corte"])
        for d in DIMS:
            assert (f[d] or "") == r[d]
        for m in MONTOS:
            assert f[SALIDA_JSON[m]] == cent(r[m])
    assert len(lineas) == len(filas)


def grupos_todas():
    grupos = defaultdict(list)
    for r in csv_filas():
        grupos[(r["tipo"], r["ejercicio"], *(r[d] for d in DIMS))].append((r["fecha_corte"], dec(r["devengado"])))
    return grupos


def _contar_pares(grupos):
    """Recálculo independiente: (todos, sin devengado, baja al peso, baja al centavo)."""
    total = sin = peso = centavo = 0
    for lista in grupos.values():
        for (f1, d1), (f2, d2) in combinations(sorted(lista, key=lambda x: x[0]), 2):
            if f1 == f2:
                continue
            total += 1
            if d1 is None or d2 is None:
                sin += 1
                continue
            peso += d1.quantize(Decimal(1), ROUND_HALF_UP) > d2.quantize(Decimal(1), ROUND_HALF_UP)
            centavo += d1 > d2
    return total, sin, peso, centavo


def test_meta_pares_contra_recalculo_independiente(salida):
    _, meta = leer(salida)
    assert _contar_pares(grupos_todas()) == (
        meta["paresComparados"], meta["paresSinDevengado"], meta["paresConBaja"], meta["paresConBajaAlCentavo"])
    assert meta["paresConBaja"] <= meta["paresConBajaAlCentavo"] < meta["paresComparados"]
    assert meta["indicador"] == "acumulados-devengado" and meta["esCalculo"] is True
    assert meta["valoresNominales"] == "Pesos corrientes, sin ajuste por inflación"
    assert meta["fecha"] == max(r["fecha_corte"] for r in csv_filas())
    assert meta["fuente"] == {"archivo": "data/processed/hecho_agregado.csv", "fila": 2,
                              "paginaOficial": export_site.PAGINA_OFICIAL}
    assert meta["fechaVerificacion"] == "2026-11-16" and meta["formula"].strip()


def test_determinista_y_sin_residuos(base_real, salida, tmp_path):
    out = tmp_path / "otra" / "salida"
    exportar(db=base_real, out=out)
    for nombre in ("gastos.json", "gastos-meta.json"):
        assert (out / nombre).read_bytes() == (salida / nombre).read_bytes()
        # El dato commiteado es exactamente la salida regenerada (solo lectura, no se escribe ahí).
        versionado = RAIZ / "site" / "src" / "data" / nombre
        assert versionado.is_file(), f"Falta {versionado}: correr el export del paso 4"
        assert versionado.read_bytes() == (out / nombre).read_bytes()
    assert (out / "gastos-marcas.json").read_bytes() == (salida / "gastos-marcas.json").read_bytes()
    marcas_versionado = RAIZ / "site" / "src" / "data" / "gastos-marcas.json"
    assert marcas_versionado.is_file(), f"Falta {marcas_versionado}: correr el export del paso 5b"
    assert marcas_versionado.read_bytes() == (out / "gastos-marcas.json").read_bytes()
    assert (out / "gastos-totales.json").read_bytes() == (salida / "gastos-totales.json").read_bytes()
    totales_versionado = RAIZ / "site" / "src" / "data" / "gastos-totales.json"
    assert totales_versionado.is_file(), f"Falta {totales_versionado}: correr el export del paso 5c"
    assert totales_versionado.read_bytes() == (out / "gastos-totales.json").read_bytes()
    assert sorted(p.name for p in out.iterdir()) == [
        "descargas", "gastos-marcas.json", "gastos-meta.json", "gastos-totales.json", "gastos.json"]
    for csv_ in (out / "descargas").iterdir():
        assert csv_.read_bytes() == (salida / "descargas" / csv_.name).read_bytes()
        versionado_csv = RAIZ / "site" / "public" / "gastos" / "descargas" / csv_.name
        assert versionado_csv.read_bytes() == csv_.read_bytes()
    assert sorted(p.name for p in (out / "descargas").iterdir()) == sorted(
        p.name for p in (RAIZ / "site" / "public" / "gastos" / "descargas").iterdir())


def test_export_con_tz_cordoba_identico(base_real, salida, tmp_path):
    out = tmp_path / "tz"
    env = {**os.environ, "TZ": "America/Argentina/Cordoba", "PYTHONPATH": str(RAIZ / "src")}
    r = subprocess.run([sys.executable, "-m", "gastos_abiertos.export_site", "--db", str(base_real),
                        "--out", str(out)], env=env, cwd=tmp_path, capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert "gastos.json" in r.stdout
    for nombre in ("gastos.json", "gastos-meta.json", "gastos-marcas.json"):
        assert (out / nombre).read_bytes() == (salida / nombre).read_bytes()


@pytest.mark.parametrize("valor", [
    "2025-02-30", "2026-11-16T00:00:00Z", "2026-11-16T00:00:00", "20261116", "2026-1-6", "2026-13-01",
    "２０２６-11-16", " 2026-11-16", "2026-11-16\n", "", None, date(2026, 11, 16), 20261116,
])
def test_fechas_invalidas(valor):
    with pytest.raises(ExportError):
        validar_fecha_iso(valor)


def test_fecha_valida_y_corte_estricto():
    assert validar_fecha_iso("2024-02-29") == "2024-02-29"
    assert export_site._fecha_corte(date(2025, 12, 31)) == "2025-12-31"
    for malo in ("2025-12-31", datetime(2025, 12, 31), None):
        with pytest.raises(ExportError):
            export_site._fecha_corte(malo)


@pytest.mark.parametrize(("pesos", "centavos"), [
    ("0.00", 0), ("0.01", 1), ("0.99", 99), ("1.01", 101), ("-0.01", -1), ("-1234567.89", -123456789),
    ("90071992547409.91", 2**53 - 1), ("-90071992547409.91", -(2**53 - 1)),
])
def test_centavos_exactos(pesos, centavos):
    assert a_centavos(Decimal(pesos)) == centavos
    assert a_centavos(None) is None


@pytest.mark.parametrize("valor", [
    Decimal("90071992547409.92"), Decimal("-90071992547409.92"), Decimal("9999999999999999.99"),
    Decimal("0.001"), Decimal("NaN"), Decimal("Infinity"), 1.5, 5, "1.00",
])
def test_centavos_rechaza_inseguros_sin_imprimir_el_valor(valor):
    with pytest.raises(ExportError) as exc:
        a_centavos(valor, "devengado")
    assert "9999999999999999" not in str(exc.value) and "90071992547409" not in str(exc.value)


def _base_chica(tmp_path, filas_extra=()):
    """Base mínima + CSV coherente, con filas controladas."""
    d = tmp_path / "chica"
    d.mkdir()
    cab = "tipo,ejercicio,mes,fecha_corte,jurisdiccion_codigo,unidad,programa,partida_principal,finalidad,funcion,presupuesto_vigente,compromiso,devengado,pagado,corrida_id"
    filas = [
        "AC,2025,6,2025-06-30,101,U,P,01,F,N,10.00,,5.00,1.00,z::a.xlsx",
        "AC,2025,12,2025-12-31,101,U,P,01,F,N,-0.01,0.00,4.99,,z::b.xlsx",
        "AC,2025,12,2025-12-31,102,U,P,01,,,9999999999999.99,1.01,0.99,0.01,z::b.xlsx",
        *filas_extra,
    ]
    (d / "hecho_agregado.csv").write_text(cab + "\n" + "\n".join(filas) + "\n", encoding="utf-8")
    db = d / "g.duckdb"
    with duckdb.connect(str(db)) as con:
        con.execute((RAIZ / "docs" / "schema.sql").read_text())
        con.execute("INSERT INTO hecho_agregado BY NAME SELECT * FROM read_csv(?, header=true, all_varchar=true)",
                    [str(d / "hecho_agregado.csv")])
    return db, d


def test_base_chica_signos_nulos_y_baja(tmp_path):
    db, d = _base_chica(tmp_path)
    out = tmp_path / "o"
    r = exportar(db=db, out=out)
    filas, meta = leer(out)
    assert r["filas"] == 2
    assert filas[0]["presupuestoVigenteCentavos"] == -1 and filas[0]["compromisoCentavos"] == 0
    assert filas[0]["pagadoCentavos"] is None and filas[0]["fuente"]["fila"] == 3
    assert filas[1]["finalidad"] is None and filas[1]["funcion"] is None
    assert filas[1]["presupuestoVigenteCentavos"] == 999999999999999 and filas[1]["fuente"]["fila"] == 4
    # Un solo par con devengado: 5,00 -> 4,99 baja al centavo pero no al peso entero (5 -> 5).
    assert (meta["paresComparados"], meta["paresSinDevengado"], meta["paresConBaja"],
            meta["paresConBajaAlCentavo"]) == (1, 0, 0, 1)


def test_pares_sinteticos_peso_subpeso_y_nulo(tmp_path):
    base = "AC,2025,{m},2025-{m:02d}-28,{j},U,P,01,F,N,1.00,,{d},,z::a.xlsx"
    filas = [
        # j=1: baja de más de un peso (10,00 -> 8,00): cuenta en ambos.
        base.format(m=3, j=1, d="10.00"), base.format(m=6, j=1, d="8.00"),
        # j=2: baja de subpeso que cruza el redondeo (10,50 -> 10,49: 11 > 10): cuenta en ambos.
        base.format(m=3, j=2, d="10.50"), base.format(m=6, j=2, d="10.49"),
        # j=3: baja de subpeso sin cruce (10,20 -> 10,10): solo al centavo.
        base.format(m=3, j=3, d="10.20"), base.format(m=6, j=3, d="10.10"),
        # j=4: tres cortes, el del medio nulo: 3 pares, 2 sin devengado, el de extremos (7 -> 9) sube.
        base.format(m=3, j=4, d="7.00"), base.format(m=6, j=4, d=""), base.format(m=9, j=4, d="9.00"),
    ]
    db, d = _base_chica(tmp_path, filas)
    exportar(db=db, out=tmp_path / "o")
    meta = leer(tmp_path / "o")[1]
    base_chica = (1, 0, 0, 1)  # el par de la base mínima
    esperado = tuple(a + b for a, b in zip(base_chica, (3 + 3, 2, 2, 3)))
    assert (meta["paresComparados"], meta["paresSinDevengado"], meta["paresConBaja"],
            meta["paresConBajaAlCentavo"]) == esperado


def test_monto_inseguro_falla_sin_escribir(tmp_path):
    db, d = _base_chica(tmp_path, ["AC,2025,12,2025-12-31,103,U,P,01,F,N,9999999999999999.99,,1.00,1.00,z::b.xlsx"])
    out = tmp_path / "o"
    with pytest.raises(ExportError, match="entero seguro"):
        exportar(db=db, out=out)
    assert not out.exists() or not list(out.iterdir())


def test_diferencia_historica_fuera_del_ultimo_corte_tambien_falla(tmp_path):
    db, d = _base_chica(tmp_path)
    with duckdb.connect(str(db)) as con:
        con.execute("UPDATE hecho_agregado SET devengado = 5.01 WHERE fecha_corte = DATE '2025-06-30'")
    with pytest.raises(ExportError, match="no coincide"):
        exportar(db=db, out=tmp_path / "o")
    assert not (tmp_path / "o").exists()


def test_csv_distinto_de_la_base_falla(tmp_path):
    db, d = _base_chica(tmp_path)
    texto = (d / "hecho_agregado.csv").read_text().replace("4.99", "4.98")
    (d / "hecho_agregado.csv").write_text(texto)
    out = tmp_path / "o"
    with pytest.raises(ExportError, match="no coincide"):
        exportar(db=db, out=out)
    assert not out.exists()


def test_fila_repetida_de_mas_en_la_base_falla(tmp_path):
    db, d = _base_chica(tmp_path)
    with duckdb.connect(str(db)) as con:
        con.execute("INSERT INTO hecho_agregado SELECT * FROM hecho_agregado WHERE jurisdiccion_codigo='102'")
    with pytest.raises(ExportError, match="no coincide"):
        exportar(db=db, out=tmp_path / "o")


def test_fecha_verificacion_explicita_y_por_defecto(tmp_path):
    db, d = _base_chica(tmp_path)
    exportar(db=db, out=tmp_path / "a", fecha_verificacion="2027-01-05")
    assert leer(tmp_path / "a")[1]["fechaVerificacion"] == "2027-01-05"
    with pytest.raises(ExportError):
        exportar(db=db, out=tmp_path / "b", fecha_verificacion="2025-02-30")
    with pytest.raises(ExportError, match="anterior"):
        exportar(db=db, out=tmp_path / "c", fecha_verificacion="2025-01-01")
    # Un corte posterior al relevo documentado exige fecha explícita.
    otro = tmp_path / "x"
    otro.mkdir()
    db2, _ = _base_chica(otro, ["AC,2026,9,2026-09-30,101,U,P,01,F,N,1.00,1.00,1.00,1.00,z::c.xlsx"])
    with pytest.raises(ExportError, match="--fecha-verificacion"):
        exportar(db=db2, out=tmp_path / "d")
    assert not (tmp_path / "d").exists()


def test_base_inexistente_es_accionable(tmp_path, capsys):
    assert main(["--db", str(tmp_path / "nada.duckdb"), "--out", str(tmp_path / "o")]) == 1
    err = capsys.readouterr().err
    assert "build_db_from_processed.py" in err and "Traceback" not in err
    assert not (tmp_path / "o").exists()


def test_main_ok(base_real, tmp_path, capsys):
    assert main(["--db", str(base_real), "--out", str(tmp_path / "o")]) == 0
    assert "gastos.json" in capsys.readouterr().out
