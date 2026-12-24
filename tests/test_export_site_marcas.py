"""Marcas PD, E1 y E2 del export de Gastos para Astro (issue #49): gastos-marcas.json."""
import csv
import json
import shutil
from collections import Counter
from pathlib import Path

import duckdb
import pytest

from gastos_abiertos import export_site, export_web
from gastos_abiertos.export_site import exportar
from test_export_site import _construir_base  # noqa: F401  (misma construcción que el resto de los tests)

RAIZ = Path(__file__).resolve().parents[1]
PROCESSED = RAIZ / "data" / "processed"
CAB = ("tipo,ejercicio,mes,fecha_corte,jurisdiccion_codigo,unidad,programa,partida_principal,finalidad,"
       "funcion,presupuesto_vigente,compromiso,devengado,pagado,corrida_id")
CAMPOS_MARCA = {"id", "alcance", "clave", "calculo", "corte", "fechaVerificacion", "formula", "fuente"}


def fila(tipo="AC", ej=2025, mes=12, jur="101", unidad="U", prog="P", partida="01", vig="", dev="", pag="",
         corrida="z::a.xlsx", fin="1 - Fin", fun="2 - Fun", comp=""):
    from calendar import monthrange
    fecha = f"{ej}-{mes:02d}-{monthrange(ej, mes)[1]:02d}"
    return f"{tipo},{ej},{mes},{fecha},{jur},{unidad},{prog},{partida},{fin},{fun},{vig},{comp},{dev},{pag},{corrida}"


def base(tmp_path, filas, nombre="b"):
    d = tmp_path / nombre
    d.mkdir()
    (d / "hecho_agregado.csv").write_text(CAB + "\n" + "\n".join(filas) + "\n", encoding="utf-8")
    db = d / "g.duckdb"
    with duckdb.connect(str(db)) as con:
        con.execute((RAIZ / "docs" / "schema.sql").read_text())
        con.execute("INSERT INTO hecho_agregado BY NAME SELECT * FROM read_csv(?, header=true, all_varchar=true)",
                    [str(d / "hecho_agregado.csv")])
    return db


def marcas_de(tmp_path, filas, nombre="b"):
    db = base(tmp_path, filas, nombre)
    out = tmp_path / f"out-{nombre}"
    exportar(db=db, out=out)
    return json.loads((out / "gastos-marcas.json").read_text(encoding="utf-8"))


def ids(sobre):
    return [(m["id"], m["clave"]) for m in sobre["marcas"]]


# ---------------------------------------------------------------- datos reales

@pytest.fixture(scope="module")
def real(tmp_path_factory):
    d = tmp_path_factory.mktemp("processed")
    for c in PROCESSED.glob("*.csv"):
        shutil.copy(c, d / c.name)
    _construir_base(d, d / "gastos.duckdb")
    out = tmp_path_factory.mktemp("salida")
    exportar(db=d / "gastos.duckdb", out=out)
    web = tmp_path_factory.mktemp("web")
    export_web.export(str(d / "gastos.duckdb"), str(web))
    return (json.loads((out / "gastos-marcas.json").read_text(encoding="utf-8")),
            json.loads((web / "marcas.json").read_text(encoding="utf-8")))


def test_envoltorio_estricto_y_campos(real):
    sobre, _ = real
    assert list(sobre) == ["indicador", "umbral_e2", "marcas"]
    assert sobre["indicador"] == "marcas-gastos" and sobre["umbral_e2"] == 50 == export_web.umbral_e2
    for m in sobre["marcas"]:
        extra = {"sin_vigente"} if "sin_vigente" in m else set()
        extra |= {"filasPrograma"} if m["alcance"] == "programa" else set()
        assert set(m) == CAMPOS_MARCA | extra
        assert m["formula"].strip() and m["fechaVerificacion"] == "2026-11-16"
        assert set(m["fuente"]) == {"archivo", "paginaOficial", "filas"}
        assert m["fuente"]["paginaOficial"] == export_site.PAGINA_OFICIAL


def test_paridad_exacta_con_web(real):
    sobre, web = real
    proyeccion = lambda ms: [(m["id"], m["alcance"], m["clave"], m["calculo"], m.get("sin_vigente")) for m in ms]
    assert proyeccion(sobre["marcas"]) == proyeccion(web["marcas"])
    assert sobre["umbral_e2"] == web["umbral_e2"]


def test_conteos_por_vista_y_sin_marcas_2026_emaee(real):
    sobre, _ = real
    def vista(m):
        tipo, ej = m["clave"].split("|")[:2]
        return tipo, int(ej)
    pd = Counter(vista(m) for m in sobre["marcas"] if m["id"] == "PD")
    e1 = Counter(vista(m) for m in sobre["marcas"] if m["id"] == "E1")
    e2p = Counter(vista(m) for m in sobre["marcas"] if m["id"] == "E2")
    e2f = Counter()
    for m in sobre["marcas"]:
        if m["id"] == "E2":
            e2f[vista(m)] += m["filasPrograma"]
    assert not e1
    assert pd == {("AC", 2024): 17, ("AC", 2025): 32, ("AC", 2026): 22, ("EMAEE", 2025): 2}
    assert e2p == {("AC", 2024): 51, ("AC", 2025): 39, ("EMAEE", 2024): 4, ("EMAEE", 2025): 5}
    assert e2f == {("AC", 2024): 136, ("AC", 2025): 107, ("EMAEE", 2024): 19, ("EMAEE", 2025): 11}
    assert ("AC", 2026) not in e2p and not [m for m in sobre["marcas"] if vista(m) == ("EMAEE", 2026)]
    assert ("EMAEE", 2024) not in pd


def test_fuente_verificada_contra_el_csv(real):
    sobre, _ = real
    with (PROCESSED / "hecho_agregado.csv").open(newline="", encoding="utf-8") as f:
        lector = csv.reader(f)
        enc = next(lector)
        por_linea = {}
        while True:
            inicio = lector.line_num + 1
            try:
                por_linea[inicio] = dict(zip(enc, next(lector)))
            except StopIteration:
                break
    assert sobre["marcas"]
    for m in sobre["marcas"]:
        lineas = m["fuente"]["filas"]
        assert lineas == sorted(set(lineas)) and all(type(n) is int and n > 0 for n in lineas)
        rs = [por_linea[n] for n in lineas]
        assert m["fuente"]["archivo"] == sorted({r["corrida_id"] for r in rs})
        assert all(r["fecha_corte"] == m["corte"] for r in rs)
        if m["alcance"] == "fila":
            assert len(lineas) == 1 and "filasPrograma" not in m
            r = rs[0]
            assert (r["pagado"] != "" and r["devengado"] != "")
            assert m["clave"].split("|")[:3] == [r["tipo"], r["ejercicio"], r["jurisdiccion_codigo"]]
        else:
            assert m["filasPrograma"] == len(lineas) > 0
            for r in rs:
                assert r["mes"] == "12"
                assert "|".join((r["tipo"], r["ejercicio"], r["jurisdiccion_codigo"], r["programa"])) == m["clave"]


# ---------------------------------------------------------------- casos sintéticos

def test_vigente_negativo_a_grano_de_programa_como_en_web(tmp_path):
    s = marcas_de(tmp_path, [
        fila(partida="01", vig="-10.00", dev="100.00"), fila(partida="02", vig="5.00", dev="0.00"),  # suma -5
        fila(prog="Q", partida="01", vig="-1.00", dev="0.00"),
        fila(prog="R", partida="01", vig="-10.00", dev="1.00"), fila(prog="R", partida="02", vig="30.00", dev="1.00"),
    ])
    # P y Q quedan afuera; R suma vigente 20 y devengó 2 (10 %): E2 (el negativo no se descarta por partida).
    assert ids(s) == [("E2", "AC|2025|101|R")]


def test_nulos_en_ambos_ordenes_invalidan_el_programa(tmp_path):
    s = marcas_de(tmp_path, [
        fila(prog="A", partida="01", vig="", dev="1.00"), fila(prog="A", partida="02", vig="100.00", dev="1.00"),
        fila(prog="B", partida="01", vig="100.00", dev="1.00"), fila(prog="B", partida="02", vig="", dev="1.00"),
        fila(prog="C", partida="01", vig="100.00", dev=""), fila(prog="C", partida="02", vig="100.00", dev="1.00"),
        fila(prog="D", partida="01", vig="100.00", dev="1.00"), fila(prog="D", partida="02", vig="100.00", dev=""),
        fila(prog="OK", partida="01", vig="100.00", dev="1.00"),
        fila(prog="PD1", partida="01", vig="", dev="", pag="5.00"),
        fila(prog="PD2", partida="01", vig="1.00", dev="0.60", pag=""),
    ])
    assert ids(s) == [("E2", "AC|2025|101|OK")]


def test_umbral_49_96_y_exacto_50(tmp_path):
    s = marcas_de(tmp_path, [
        fila(prog="A", vig="10000.00", dev="4996.00"),    # 49,96 %: marca, se muestra 49,9 %
        fila(prog="B", vig="10000.00", dev="5000.00"),    # 50 % exacto: no marca
        fila(prog="C", vig="10000.00", dev="4999.99"),
        fila(prog="D", vig="10000.00", dev="5000.01"),
    ])
    assert ids(s) == [("E2", "AC|2025|101|A"), ("E2", "AC|2025|101|C")]
    assert "el 49,9 %" in s["marcas"][0]["calculo"] and "50,0" not in s["marcas"][0]["calculo"]
    assert "el 49,9 %" in s["marcas"][1]["calculo"]


def test_debajo_de_0_1_por_ciento(tmp_path):
    s = marcas_de(tmp_path, [
        fila(prog="A", vig="100000.00", dev="50.00"),   # 0,05 %
        fila(prog="B", vig="100000.00", dev="100.00"),  # 0,1 % justo
    ])
    por = {m["clave"][-1]: m["calculo"] for m in s["marcas"]}
    assert "devengó menos del 0,1 %" in por["A"]
    assert "devengó el 0,1 %" in por["B"]


def test_e1_ambas_variantes_y_limites(tmp_path):
    s = marcas_de(tmp_path, [
        fila(prog="A", vig="0.00", dev="10.00"),   # sin crédito vigente
        fila(prog="B", vig="10.00", dev="10.01"),  # mayor que el vigente
        fila(prog="C", vig="10.00", dev="10.00"),  # igual: no marca
        fila(prog="D", vig="0.00", dev="0.00"),    # cero y cero: no marca
        fila(prog="F", vig="1000000.00", dev="1000000.01"),  # menos de 0,1 %
    ])
    e1 = {m["clave"][-1]: m for m in s["marcas"] if m["id"] == "E1"}
    assert sorted(e1) == ["A", "B", "F"]
    assert e1["A"]["sin_vigente"] is True and "$ 0,00" in e1["A"]["calculo"] and "%" not in e1["A"]["calculo"]
    assert "sin_vigente" not in e1["B"] and "supera su presupuesto vigente" in e1["B"]["calculo"]
    assert "menos de 0,1 %" in e1["F"]["calculo"]
    assert all(m["filasPrograma"] == 1 for m in e1.values())
    assert not [m for m in s["marcas"] if m["id"] == "E2"]


def test_pd_por_centavo_sin_tolerancia(tmp_path):
    s = marcas_de(tmp_path, [
        fila(prog="A", vig="1000.00", dev="1000.00", pag="1000.01"),
        fila(prog="B", vig="1000.00", dev="1000.00", pag="1000.00"),
        fila(prog="C", vig="1000.00", dev="1000.00", pag="999.99"),
    ])
    assert ids(s) == [("PD", "AC|2025|101|U|A|01|1|2")]
    m = s["marcas"][0]
    assert m["calculo"] == "Pagado $ 1.000,01 − devengado $ 1.000,00 = $ 0,01 · corte 31/12/2025"
    assert m["alcance"] == "fila" and "filasPrograma" not in m and m["fuente"]["filas"] == [2]


def test_cierre_parcial_no_evalua_e1_e2_pero_si_pd(tmp_path):
    s = marcas_de(tmp_path, [
        fila(tipo="AC", ej=2026, mes=6, prog="A", vig="100.00", dev="1.00"),
        fila(tipo="AC", ej=2026, mes=6, prog="B", vig="1.00", dev="5.00", pag="6.00"),
        fila(tipo="EMAEE", ej=2025, mes=9, prog="A", vig="100.00", dev="1.00"),
        fila(tipo="AC", ej=2025, mes=12, prog="A", vig="100.00", dev="1.00"),
    ])
    assert ids(s) == [("PD", "AC|2026|101|U|B|01|1|2"), ("E2", "AC|2025|101|A")]
    assert s["marcas"][0]["corte"] == "2026-06-30" and s["marcas"][1]["corte"] == "2025-12-31"


def test_varios_xlsx_y_filas_del_programa_ordenadas(tmp_path):
    s = marcas_de(tmp_path, [
        fila(partida="01", vig="100.00", dev="1.00", corrida="z::b.xlsx"),
        fila(partida="02", vig="100.00", dev="1.00", corrida="z::a.xlsx"),
        fila(partida="03", vig="100.00", dev="1.00", corrida="z::b.xlsx"),
        fila(jur="102", partida="01", vig="100.00", dev="1.00", corrida="z::c.xlsx"),  # otra jurisdicción
    ])
    m = [m for m in s["marcas"] if m["clave"] == "AC|2025|101|P"][0]
    assert m["fuente"]["archivo"] == ["z::a.xlsx", "z::b.xlsx"]
    assert m["fuente"]["filas"] == [2, 3, 4] and m["filasPrograma"] == 3
    otra = [m for m in s["marcas"] if m["clave"] == "AC|2025|102|P"][0]
    assert otra["filasPrograma"] == 1 and otra["fuente"] == {
        "archivo": ["z::c.xlsx"], "paginaOficial": export_site.PAGINA_OFICIAL, "filas": [5]}


def test_sin_marcas_es_archivo_valido(tmp_path):
    db = base(tmp_path, [fila(vig="100.00", dev="90.00", pag="90.00")])
    out = tmp_path / "o"
    r = exportar(db=db, out=out)
    texto = (out / "gastos-marcas.json").read_text(encoding="utf-8")
    assert r["marcas"] == 0 and r["filas"] == 1
    assert json.loads(texto) == {"indicador": "marcas-gastos", "umbral_e2": 50, "marcas": []}
    assert texto.endswith("\n")


def test_fecha_verificacion_igual_a_la_de_las_filas(tmp_path):
    db = base(tmp_path, [fila(vig="100.00", dev="1.00")])
    out = tmp_path / "o"
    exportar(db=db, out=out, fecha_verificacion="2027-01-05")
    s = json.loads((out / "gastos-marcas.json").read_text(encoding="utf-8"))
    meta = json.loads((out / "gastos-meta.json").read_text(encoding="utf-8"))
    assert {m["fechaVerificacion"] for m in s["marcas"]} == {"2027-01-05"} == {meta["fechaVerificacion"]}


def test_construir_conserva_su_contrato(tmp_path):
    db = base(tmp_path, [fila(vig="100.00", dev="1.00")])
    csv_ruta = Path(db).parent / "hecho_agregado.csv"
    resultado = export_site.construir(db, csv_ruta)
    assert len(resultado) == 2
    assert len(export_site.construir_todo(db, csv_ruta)) == 3


AMBIGUOS = {
    # Dos filas con la misma clave de fila (mismos códigos): solo una está marcada.
    "pd": [fila(prog="A", vig="100.00", dev="100.00", pag="100.01"),
           fila(prog="A", vig="100.00", dev="100.00", pag="100.00", fin="1 - Otro nombre")],
    # Dos programas distintos con el mismo texto de clave (AC|2025|a|b|c), ambos marcados.
    "programa": [fila(jur="a|b", prog="c", vig="100.00", dev="1.00"),
                 fila(jur="a", prog="b|c", vig="100.00", dev="1.00")],
}


@pytest.mark.parametrize("caso", sorted(AMBIGUOS))
def test_clave_ambigua_falla_antes_de_escribir(tmp_path, caso):
    db = base(tmp_path, AMBIGUOS[caso], caso)
    out = tmp_path / "salida"
    with pytest.raises(export_site.ExportError, match="clave única"):
        exportar(db=db, out=out)
    assert not out.exists()
