"""CSV de descargas de Gastos (issue #51): RFC 4180, paridad exacta, nulos, protección y privacidad."""
import csv
import io
import json
import re
from decimal import Decimal
from pathlib import Path

import pytest

from gastos_abiertos import export_site
import duckdb
from gastos_abiertos.export_site import ExportError, exportar, pesos_decimales, proteger_texto
from test_export_site import _base_chica, base_real, salida  # noqa: F401

RAIZ = Path(__file__).resolve().parents[1]
PROCESSED = RAIZ / "data" / "processed"
MONTOS_CSV = ("presupuesto_vigente_pesos", "compromiso_pesos", "devengado_pesos", "pagado_pesos")
CAMPOS_JSON = ("presupuestoVigenteCentavos", "compromisoCentavos", "devengadoCentavos", "pagadoCentavos")


def leer_csv(ruta):
    with Path(ruta).open(newline="", encoding="utf-8") as f:
        lector = csv.DictReader(f)
        filas = list(lector)
        return lector.fieldnames, filas


def a_centavos(txt):
    return None if txt == "" else int(Decimal(txt) * 100)


def test_archivos_y_bytes_estandar(salida):
    d = salida / "descargas"
    esperados = {f"{p}-{t}-{e}.csv" for p in ("gastos", "marcas") for t in ("ac", "emaee")
                 for e in (2024, 2025, 2026)} | {"totales.csv", "acumulados-devengado.csv"}
    assert {p.name for p in d.iterdir()} == esperados and len(esperados) == 14
    for p in d.iterdir():
        crudo = p.read_bytes()
        crudo.decode("utf-8")
        assert not crudo.startswith(b"\xef\xbb\xbf") and not crudo.startswith(b"#")
        assert b"\r" not in crudo and crudo.endswith(b"\n")
        # Reescribir con csv estándar reproduce los bytes exactos.
        filas = list(csv.reader(io.StringIO(crudo.decode("utf-8"), newline="")))
        buf = io.StringIO(newline="")
        csv.writer(buf, lineterminator="\n").writerows(filas)
        assert buf.getvalue().encode("utf-8") == crudo


def etiquetas_independientes():
    """Nombres oficiales leídos de los CSV versionados de dimensiones (no de DuckDB)."""
    with (PROCESSED / "dim_jurisdiccion.csv").open(newline="", encoding="utf-8") as f:
        jur = {(int(r["ejercicio"]), r["tipo"], r["codigo"]): r["nombre"] for r in csv.DictReader(f)}
    with (PROCESSED / "dim_partida.csv").open(newline="", encoding="utf-8") as f:
        par = {(int(r["ejercicio"]), r["codigo"]): r["nombre"]
               for r in csv.DictReader(f) if r["nivel"] == "principal"}
    return jur, par


def test_gastos_paridad_exacta_con_json_etiquetas_y_conteos(salida):
    filas_json = json.loads((salida / "gastos.json").read_text(encoding="utf-8"))
    jur, par = etiquetas_independientes()
    total = 0
    for tipo in ("AC", "EMAEE"):
        for ej in (2024, 2025, 2026):
            cab, filas = leer_csv(salida / "descargas" / f"gastos-{tipo.lower()}-{ej}.csv")
            assert tuple(cab) == export_site.COLUMNAS_GASTOS
            esperadas = [f for f in filas_json if (f["tipo"], f["ejercicio"]) == (tipo, ej)]
            assert len(filas) == len(esperadas)
            total += len(filas)
            for r, f in zip(filas, esperadas):
                for c, k in zip(MONTOS_CSV, CAMPOS_JSON):
                    assert a_centavos(r[c]) == f[k]
                    assert (r[c] == "") == (f[k] is None)  # nulo = vacío, nunca 0
                    if r[c]:
                        assert re.fullmatch(r"-?(0|[1-9][0-9]*)\.[0-9]{2}", r[c])
                assert r["unidad_monto"] == "ARS_nominales" and r["fecha_corte"] == f["fecha"]
                assert r["fuente_archivo"] == f["fuente"]["archivo"] and int(r["fuente_fila"]) == f["fuente"]["fila"]
                assert r["fecha_verificacion"] == f["fechaVerificacion"] and r["pagina_oficial"]
                for d in export_site.DIMENSIONES:
                    assert r[d] == (f[d] or "")  # los códigos siguen en sus columnas
                assert r["jurisdiccion_etiqueta"] == jur[(ej, tipo, f["jurisdiccion_codigo"])] != ""
                assert r["partida_etiqueta"] == par[(ej, f["partida_principal"])] != ""
            for c, k in zip(MONTOS_CSV, CAMPOS_JSON):
                assert sum(a_centavos(r[c]) or 0 for r in filas) == sum(f[k] or 0 for f in esperadas)
    assert total == len(filas_json) == 3849


def test_nulos_por_vista_23_25_26(salida):
    esperados_pagado = {2024: 23, 2025: 25, 2026: 26}
    for ej, n in esperados_pagado.items():
        filas = leer_csv(salida / "descargas" / f"gastos-emaee-{ej}.csv")[1]
        assert sum(r["pagado_pesos"] == "" for r in filas) == n
        assert all(r["compromiso_pesos"] == "" for r in filas)  # EMAEE no informa compromiso
        assert all(r["presupuesto_vigente_pesos"] != "" and r["devengado_pesos"] != "" for r in filas)
    assert sum(esperados_pagado.values()) == 74
    for ej in (2024, 2025, 2026):
        ac = leer_csv(salida / "descargas" / f"gastos-ac-{ej}.csv")[1]
        assert all(r[c] != "" for r in ac for c in MONTOS_CSV)


def test_totales_y_acumulados(salida):
    totales = json.loads((salida / "gastos-totales.json").read_text(encoding="utf-8"))
    cab, filas = leer_csv(salida / "descargas" / "totales.csv")
    assert tuple(cab) == export_site.COLUMNAS_TOTALES and len(filas) == 6
    for r, t in zip(filas, totales):
        assert (r["tipo"], int(r["ejercicio"]), r["fecha_corte"]) == (t["tipo"], t["ejercicio"], t["fecha"])
        for c, k in zip(MONTOS_CSV, CAMPOS_JSON):
            assert a_centavos(r[c]) == t[k] and (r[c] == "") == (t[k] is None)
        assert int(r["fuente_fila"]) == t["fuente"]["fila"]
    meta = json.loads((salida / "gastos-meta.json").read_text(encoding="utf-8"))
    cab, (r,) = leer_csv(salida / "descargas" / "acumulados-devengado.csv")
    assert (int(r["pares_comparados"]), int(r["pares_sin_devengado"]), int(r["pares_con_baja"]),
            int(r["pares_con_baja_al_centavo"])) == (16202, 3, 96, 97)
    assert r["valores_nominales"] == meta["valoresNominales"] and r["fecha_corte"] == meta["fecha"]


def test_marcas_csv_coinciden_con_json_incluso_vacias(salida):
    marcas = json.loads((salida / "gastos-marcas.json").read_text(encoding="utf-8"))["marcas"]
    leidas = 0
    for tipo in ("AC", "EMAEE"):
        for ej in (2024, 2025, 2026):
            cab, filas = leer_csv(salida / "descargas" / f"marcas-{tipo.lower()}-{ej}.csv")
            assert tuple(cab) == export_site.COLUMNAS_MARCAS
            propias = [m for m in marcas if m["clave"].startswith(f"{tipo}|{ej}|")]
            assert [(r["id_marca"], r["alcance"], r["clave"], r["calculo"], r["fecha_corte"]) for r in filas] == [
                (m["id"], m["alcance"], m["clave"], m["calculo"], m["corte"]) for m in propias]
            for r, m in zip(filas, propias):
                assert r["fecha_corte"] == m["corte"]
                assert "corte" not in r
                assert r["nota_metodologica"] == "Esto es una anomalía en los datos, no una acusación."
                assert "anomalía" not in r["calculo"]
                assert r["fuente_archivo"] == "; ".join(m["fuente"]["archivo"])
                assert r["fuente_filas"] == "; ".join(map(str, m["fuente"]["filas"]))
            leidas += len(filas)
    assert leidas == len(marcas) == 172

    assert (salida / "descargas" / "marcas-emaee-2026.csv").read_text(encoding="utf-8").count("\n") == 1


def test_reproducible_y_out_custom_fuera_del_repo(base_real, salida, tmp_path):
    out = tmp_path / "o"
    exportar(db=base_real, out=out)
    assert (out / "descargas").is_dir()  # sin --descargas, junto a --out
    otra = tmp_path / "otras-descargas"
    otra.mkdir()
    ajeno, antiguo = otra / "ajeno.csv", otra / "gastos-ac-2019.csv"
    ajeno.write_text("x\n", encoding="utf-8")
    antiguo.write_text("y\n", encoding="utf-8")
    exportar(db=base_real, out=tmp_path / "o2", descargas=otra)
    # En una carpeta elegida con --descargas no se borra nada, ni ajeno ni salida antigua no generada.
    assert ajeno.read_text(encoding="utf-8") == "x\n" and antiguo.read_text(encoding="utf-8") == "y\n"
    # Limpieza acotada (solo se usa en la carpeta oficial): únicamente el patrón exacto y ausente.
    carpeta = tmp_path / "limpieza"
    carpeta.mkdir()
    nombres = ["gastos-ac-2019.csv", "marcas-emaee-2018.csv", "gastos-ac-2024.csv", "ajeno.csv", "totales.csv",
               "gastos-ac-2019.csv.bak", "gastos-xx-2019.csv", "gastos-ac-19.csv", "Gastos-ac-2019.csv"]
    for n in nombres:
        (carpeta / n).write_text("z\n", encoding="utf-8")
    export_site.limpiar_vistas_obsoletas(carpeta, {"gastos-ac-2024.csv": "", "totales.csv": ""})
    assert {p.name for p in carpeta.iterdir()} == set(nombres) - {"gastos-ac-2019.csv", "marcas-emaee-2018.csv"}
    for p in (salida / "descargas").iterdir():
        assert (out / "descargas" / p.name).read_bytes() == p.read_bytes() == (otra / p.name).read_bytes()
    assert not (RAIZ / "site" / "public" / "gastos" / "descargas").samefile(otra)


# ---------------------------------------------------------------- helpers y casos borde

def test_pesos_decimales_exactos():
    assert [pesos_decimales(c) for c in (None, 0, 1, -1, 99, 100, -123456789, 2**53 - 1)] == [
        "", "0.00", "0.01", "-0.01", "0.99", "1.00", "-1234567.89", "90071992547409.91"]


PROTEGIDOS = ["=1+1", "+1", "-1", "@SUM(A1)", " =1", "\t=1", "\x01=1", "\n@x", "\xa0-3", "\u2003=1", "\u3000@a",
              "\ufeff+1", "\u2028-1", " \x01 \t=x", "\tx", "\rx", "\nx", "\t", "\r\n"]
SIN_TOCAR = ["", "(en blanco)", "a=b", "1-2", "Fiscalía De Estado", " x", "'=1", "x\t=1", "x\n@"]


@pytest.mark.parametrize("texto", PROTEGIDOS)
def test_proteger_texto_neutraliza(texto):
    assert proteger_texto(texto) == "'" + texto


@pytest.mark.parametrize("texto", SIN_TOCAR)
def test_proteger_texto_no_toca_lo_demas(texto):
    assert proteger_texto(texto) == texto


def _base_con_nombres(tmp_path, jur_nombre, partida_nombre, programa, unidad="U", partida="01", jur="103"):
    fila = (f'AC,2025,12,2025-12-31,{jur},"{unidad}","{programa.replace(chr(34), chr(34) * 2)}",{partida},F,N,'
            "-5.50,,1.00,,z::b.xlsx")
    db, _ = _base_chica(tmp_path, [fila])
    with duckdb.connect(str(db)) as con:
        con.execute("INSERT INTO dim_jurisdiccion (ejercicio, codigo, nombre, tipo) VALUES (2025, ?, ?, 'AC')",
                    [jur, jur_nombre])
        con.execute("INSERT INTO dim_partida (ejercicio, codigo, nombre, nivel) VALUES (2025, ?, ?, 'principal')",
                    [partida, partida_nombre])
    return db


def test_rfc4180_tres_nombres_con_coma_comillas_lf_y_cr(tmp_path):
    jur = 'Jurisdicción, "Alfa"\nBeta'
    programa = '001 - Programa, "Uno"\r\nDos'
    part = 'Partida, "Z"\rcierre'
    db = _base_con_nombres(tmp_path, jur, part, programa)
    out = tmp_path / "o"
    exportar(db=db, out=out)
    ruta = out / "descargas" / "gastos-ac-2025.csv"
    crudo = ruta.read_bytes()
    cab, filas = leer_csv(ruta)
    r = next(x for x in filas if x["jurisdiccion_codigo"] == "103")
    assert (r["jurisdiccion_etiqueta"], r["programa"], r["partida_etiqueta"]) == (jur, programa, part)
    assert (r["jurisdiccion_codigo"], r["partida_principal"]) == ("103", "01")
    assert len(filas) == 3  # misma cantidad de filas que la vista, con o sin etiquetas
    # Cada CR crudo está dentro de comillas: sin comillas, el único fin de registro es LF.
    sin_citado = re.sub(rb'"(?:[^"]|"")*"', b'""', crudo)
    assert b"\r" not in sin_citado and sin_citado.count(b"\n") == 4
    # Sin nombre oficial, la etiqueta queda vacía (no se inventa); la partida 01 sí está en el ejercicio.
    assert [x["jurisdiccion_etiqueta"] for x in filas if x is not r] == ["", ""]
    assert all(x["partida_etiqueta"] == part for x in filas)


def test_etiquetas_con_formula_se_protegen_y_montos_no(tmp_path):
    db = _base_con_nombres(tmp_path, "=Jur", "@Part", "-Prog")
    out = tmp_path / "o"
    exportar(db=db, out=out)
    r = next(x for x in leer_csv(out / "descargas" / "gastos-ac-2025.csv")[1] if x["jurisdiccion_codigo"] == "103")
    assert (r["jurisdiccion_etiqueta"], r["partida_etiqueta"], r["programa"]) == ("'=Jur", "'@Part", "'-Prog")
    assert r["presupuesto_vigente_pesos"] == "-5.50"  # negativo numérico sin apóstrofo


def test_etiqueta_ambigua_falla_sin_escribir(tmp_path):
    db = _base_con_nombres(tmp_path, "J", "P1", "Prog")
    with duckdb.connect(str(db)) as con:
        con.execute("INSERT INTO dim_partida (ejercicio, codigo, nombre, nivel) VALUES (2025, '01', 'P2', 'principal')")
    with pytest.raises(ExportError, match="dos nombres"):
        exportar(db=db, out=tmp_path / "o")
    assert not (tmp_path / "o").exists()


def textos_inicio_de_formula(filas):
    """Celdas de texto que un lector de planillas interpretaría como fórmula."""
    return [(c, v) for r in filas for c, v in r.items()
            if c not in MONTOS_CSV and re.match(r"(?:[\t\r\n]|\s*[=+@-])", v)]


def test_csv_con_formulas_en_textos_y_negativos_de_montos(tmp_path):
    db, _ = _base_chica(tmp_path, [
        'AC,2025,12,2025-12-31,104,U2,  @x,01,F,N,-5.50,,1.00,,z::b.xlsx',
        'AC,2025,12,2025-12-31,105,"\n=U",=P,01,F,N,2.00,,1.00,1.00,z::b.xlsx'])
    out = tmp_path / "o"
    exportar(db=db, out=out)
    filas = leer_csv(out / "descargas" / "gastos-ac-2025.csv")[1]
    assert textos_inicio_de_formula(filas) == []
    por_jur = {r["jurisdiccion_codigo"]: r for r in filas}
    assert por_jur["104"]["programa"] == "'  @x" and por_jur["105"]["unidad"] == "'\n=U"
    assert por_jur["104"]["presupuesto_vigente_pesos"] == "-5.50"
    assert por_jur["102"]["presupuesto_vigente_pesos"] == "9999999999999.99"


@pytest.mark.parametrize("clave", [
    "nombre", "Nombre", "nombreCompleto", "nombre_completo", "nro_dni", "dni", "NumeroDNI", "titulares",
    "persona_fisica", "personaFísica", "apellidos", "idPersona", "titular2"])
def test_privacidad_encabezado_de_persona_sin_imprimir_la_clave(clave):
    with pytest.raises(ExportError) as e:
        export_site.validar_privacidad_csv(("tipo", clave), [])
    assert clave not in str(e.value) and "persona" not in str(e.value).lower().replace("de persona", "")


@pytest.mark.parametrize("clave", ["tipo", "programa", "unidad_monto", "fuente_archivo", "jurisdiccion_etiqueta",
                                   "partida_etiqueta", "presupuesto_vigente_pesos", "pagina_oficial"])
def test_privacidad_encabezados_propios_no_se_marcan(clave):
    export_site.validar_privacidad_csv((clave,), [])


@pytest.mark.parametrize("cuit", ["20123456789", "27-12345678-4", "27 12345678 4", "23.12345678.9", "24123456781"])
def test_privacidad_cuit_de_persona_sin_imprimir_valor(cuit):
    with pytest.raises(ExportError) as e:
        export_site.validar_privacidad_csv(("programa",), [{"programa": f"x {cuit} y"}])
    assert cuit not in str(e.value) and "programa" not in str(e.value)


@pytest.mark.parametrize("texto", ["30123456789", "2012345678", "201234567890", "x20123456789y"])
def test_privacidad_no_marca_persona_juridica_ni_numeros_mas_largos_o_cortos(texto):
    if texto.startswith("x"):
        with pytest.raises(ExportError):  # sin separador alfanumérico delante, el patrón TS lo marca igual
            export_site.validar_privacidad_csv(("programa",), [{"programa": texto}])
    else:
        export_site.validar_privacidad_csv(("programa",), [{"programa": texto}])


def test_cuit_de_persona_en_los_datos_no_escribe_nada(tmp_path):
    db, _ = _base_chica(tmp_path, ["AC,2025,12,2025-12-31,105,U,Programa 20123456789,01,F,N,1.00,,1.00,1.00,z::b.xlsx"])
    out = tmp_path / "o"
    with pytest.raises(ExportError, match="CUIT"):
        exportar(db=db, out=out)
    assert not out.exists()


def test_csv_reales_sin_cuit_de_persona_ni_encabezados_de_persona(salida):
    for p in (salida / "descargas").iterdir():
        cab, filas = leer_csv(p)
        export_site.validar_privacidad_csv(
            cab, [{c: v for c, v in r.items() if c not in MONTOS_CSV} for r in filas])
        assert textos_inicio_de_formula(filas) == []
