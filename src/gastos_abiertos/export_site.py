"""Exporta Gastos desde DuckDB hacia site/src/data/*.json para Astro (guía Astro, paso 4).

Salidas (el contrato Zod las valida en el build de Astro):
- gastos.json: lista con una fila por cada fila del último corte por (tipo, ejercicio)
  (vista v_agregado_ultimo_corte). Montos en centavos enteros, nulos conservados.
- gastos-meta.json: un registro con el conteo de acumulados de devengado que bajan entre cortes.
- gastos-marcas.json: {indicador, umbral_e2, marcas} con las marcas PD, E1 y E2 del último corte, calculadas
  con las funciones de export_web (centavos enteros) más corte, fuente y fórmula. Si una marca apunta a una
  clave compartida por más de una fila o programa, el export falla antes de escribir.

No usa red ni float. No cambia el esquema DuckDB ni escribe nada si algo falla.
"""
import argparse
import csv
import json
import os
import re
import sys
import tempfile
from collections import Counter, defaultdict, deque
from datetime import date
from decimal import Decimal, localcontext
from pathlib import Path

import duckdb

from gastos_abiertos import export_web

RAIZ = Path(__file__).resolve().parents[2]
DB_POR_DEFECTO = RAIZ / "data" / "processed" / "gastos.duckdb"
SALIDA_POR_DEFECTO = RAIZ / "site" / "src" / "data"

PAGINA_OFICIAL = "https://transparencia.cba.gov.ar/ejecuciones-presupuestarias/"
ARCHIVO_CSV = "data/processed/hecho_agregado.csv"
# Fecha del relevo documentado (README, docs/desvios.md, docs/etapa1.md): 2026-11-16.
# Cubre los cortes hasta el 2026-06-30, que es lo que hay en data/processed/.
FECHA_VERIFICACION_RELEVO = "2026-11-16"
CORTE_CUBIERTO_POR_RELEVO = date(2026, 6, 30)
VALORES_NOMINALES = "Pesos corrientes, sin ajuste por inflación"
INDICADOR_ACUMULADOS = "acumulados-devengado"
INDICADOR_MARCAS = "marcas-gastos"
MAX_SEGURO = 2**53 - 1

DIMENSIONES = ("jurisdiccion_codigo", "unidad", "programa", "partida_principal", "finalidad", "funcion")
CLAVE_PAR = ("tipo", "ejercicio", *DIMENSIONES)
MONTOS = ("presupuesto_vigente", "compromiso", "devengado", "pagado")
CAMPO_MONTO = {
    "presupuesto_vigente": "presupuestoVigenteCentavos",
    "compromiso": "compromisoCentavos",
    "devengado": "devengadoCentavos",
    "pagado": "pagadoCentavos",
}
COLUMNAS_CSV = ("tipo", "ejercicio", "mes", "fecha_corte", *DIMENSIONES, *MONTOS, "corrida_id")

FORMULA_PARES = (
    "Se agrupan todas las filas de hecho_agregado (todos los cortes) por tipo, ejercicio, jurisdicción, "
    "unidad, programa, partida principal, finalidad y función; una dimensión vacía cuenta como un valor más. "
    "Dentro de cada grupo se toman todos los pares de cortes en orden cronológico (corte anterior, corte "
    "posterior). paresComparados es la cantidad de todos esos pares. paresSinDevengado es la de pares en que "
    "el devengado acumulado es nulo en alguno de los dos cortes: se excluyen de las dos comparaciones y un "
    "nulo nunca se toma como cero. De los pares restantes, paresConBajaAlCentavo cuenta los pares en que el "
    "devengado del corte posterior es menor que el del anterior, comparados al centavo; paresConBaja cuenta "
    "los pares en que round(devengado anterior, 0) > round(devengado posterior, 0), con ambos devengados "
    "redondeados al peso entero (mitades alejándose de cero), criterio compatible con el resultado "
    "documentado en docs/desvios.md. No se cambia, corrige ni oculta ningún valor."
)


class ExportError(Exception):
    """Error de uso o de datos con un mensaje pensado para quien corre el comando."""


# ---------------------------------------------------------------- validaciones

def validar_fecha_iso(valor, nombre="fecha"):
    """Acepta solo texto AAAA-MM-DD de un día real del calendario (sin hora, sin Z)."""
    if type(valor) is not str or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", valor):
        raise ExportError(f"{nombre} debe ser texto AAAA-MM-DD (por ejemplo 2026-11-16).")
    try:
        date(int(valor[:4]), int(valor[5:7]), int(valor[8:]))
    except ValueError:
        raise ExportError(f"{nombre} no es un día real del calendario (AAAA-MM-DD).") from None
    return valor


def _fecha_corte(valor):
    if type(valor) is not date:
        raise ExportError("La base trae un fecha_corte que no es DATE.")
    return valor.isoformat()


def centavos_exactos(valor):
    """Decimal en pesos -> centavos enteros, exacto (sin float). Falla si hay fracción de centavo."""
    if valor is None:
        return None
    if type(valor) is not Decimal or not valor.is_finite():
        raise ExportError("Un monto no es un Decimal finito.")
    with localcontext() as ctx:
        ctx.prec = 80
        centavos = valor.scaleb(2)
        if centavos != centavos.to_integral_value():
            raise ExportError("Un monto tiene fracción de centavo.")
        return int(centavos)


def a_centavos(valor, campo="monto"):
    """Como centavos_exactos, pero exige entero seguro de JavaScript (|n| <= 2^53 - 1)."""
    centavos = centavos_exactos(valor)
    if centavos is not None and abs(centavos) > MAX_SEGURO:
        raise ExportError(
            f"Un monto de «{campo}» supera el entero seguro de JavaScript (2^53 - 1 centavos) y no se "
            "puede exportar sin perder precisión. No se escribió ningún archivo; "
            "revisá la fila en la base o ampliá el contrato."
        )
    return centavos


def _texto_o_nulo(valor, campo):
    if valor is not None and type(valor) is not str:
        raise ExportError(f"La base trae «{campo}» con un tipo inesperado (se esperaba texto o nulo).")
    return valor


# ---------------------------------------------------------------- CSV de procedencia

def _clave_semantica(tipo, ejercicio, mes, fecha, dims, centavos, corrida):
    return (tipo, int(ejercicio), int(mes), fecha,
            tuple(d if d != "" else None for d in dims), tuple(centavos), corrida)


def lineas_csv(ruta):
    """Mapa clave semántica completa -> líneas (1 = encabezado) de hecho_agregado.csv, en orden."""
    ruta = Path(ruta)
    if not ruta.is_file():
        raise ExportError(
            f"No está {ruta}: hace falta para citar la línea de origen. Verificá que la base "
            "y data/processed/hecho_agregado.csv sean de la misma corrida."
        )
    mapa = defaultdict(deque)
    with ruta.open(newline="", encoding="utf-8-sig") as f:
        lector = csv.reader(f)
        encabezado = next(lector, None)
        if encabezado is None or tuple(encabezado) != COLUMNAS_CSV:
            raise ExportError(f"El encabezado de {ruta.name} no es el esperado.")
        while True:
            inicio = lector.line_num + 1
            try:
                fila = next(lector)
            except StopIteration:
                break
            if len(fila) != len(COLUMNAS_CSV):
                raise ExportError(f"{ruta.name}, línea {inicio}: cantidad de columnas inesperada.")
            v = dict(zip(COLUMNAS_CSV, fila))
            try:
                centavos = [centavos_exactos(Decimal(v[m]) if v[m] != "" else None) for m in MONTOS]
                clave = _clave_semantica(v["tipo"], v["ejercicio"], v["mes"], v["fecha_corte"],
                                         [v[d] for d in DIMENSIONES], centavos, v["corrida_id"])
            except (ArithmeticError, ValueError, ExportError):
                raise ExportError(f"{ruta.name}, línea {inicio}: fila con valores no interpretables.") from None
            mapa[clave].append(inicio)
    if not mapa:
        raise ExportError(f"{ruta.name} no tiene filas de datos.")
    return mapa


# ---------------------------------------------------------------- consulta

def _abrir(db):
    db = Path(db)
    if not db.is_file():
        raise ExportError(
            f"No existe la base {db}. Reconstruila sin red con "
            "`.venv/bin/python scripts/build_db_from_processed.py` (desde data/processed/*.csv) "
            "o corré `ingest-official`, o indicá otra con --db."
        )
    try:
        return duckdb.connect(str(db), read_only=True)
    except duckdb.Error:
        raise ExportError(f"{db} no se pudo abrir como base DuckDB.") from None


def _pares(con):
    """Conteos de pares de cortes sobre todo hecho_agregado, más el último corte."""
    cond = " AND ".join(f"a.{c} IS NOT DISTINCT FROM b.{c}" for c in CLAVE_PAR)
    cols = ", ".join(CLAVE_PAR)
    cuentas = con.execute(f"""
        WITH g AS (SELECT {cols}, fecha_corte, devengado FROM hecho_agregado)
        SELECT count(*),
               count(*) FILTER (WHERE a.devengado IS NULL OR b.devengado IS NULL),
               count(*) FILTER (WHERE round(a.devengado, 0) > round(b.devengado, 0)),
               count(*) FILTER (WHERE a.devengado > b.devengado)
        FROM g a JOIN g b ON {cond} AND a.fecha_corte < b.fecha_corte
    """).fetchone()
    ultimo = con.execute("SELECT max(fecha_corte) FROM hecho_agregado").fetchone()[0]
    for n in cuentas:
        if type(n) is not int or not 0 <= n <= MAX_SEGURO:
            raise ExportError("El conteo de pares no es un entero seguro no negativo.")
    return cuentas, ultimo


def _filas(con, tabla="v_agregado_ultimo_corte"):
    dims = ", ".join(DIMENSIONES)
    orden = ", ".join(f"{c} NULLS FIRST" for c in (
        "tipo", "ejercicio", *DIMENSIONES, "fecha_corte", "mes", *MONTOS, "corrida_id"))
    return con.execute(f"""
        SELECT tipo, ejercicio, mes, fecha_corte, {dims}, {", ".join(MONTOS)}, corrida_id
        FROM {tabla} ORDER BY {orden}
    """).fetchall()


# ---------------------------------------------------------------- armado

def _registro_fuente(archivo, fila):
    return {"archivo": archivo, "fila": fila, "paginaOficial": PAGINA_OFICIAL}


def _clave_db(fila):
    tipo, ejercicio, mes, fecha, *resto = fila
    if type(tipo) is not str or type(ejercicio) is not int or type(mes) is not int:
        raise ExportError("La base trae tipo, ejercicio o mes con un tipo inesperado.")
    dims, montos, corrida = resto[:6], resto[6:10], resto[10]
    for nombre, d in zip(DIMENSIONES, dims):
        _texto_o_nulo(d, nombre)
    if type(corrida) is not str or not corrida.strip():
        raise ExportError("Una fila de la base no tiene corrida_id: no se puede citar su archivo.")
    return _clave_semantica(tipo, ejercicio, mes, _fecha_corte(fecha), dims,
                            [centavos_exactos(m) for m in montos], corrida)


def construir(db, csv_ruta, fecha_verificacion=None):
    """Devuelve (filas, meta) listos para serializar. No escribe nada."""
    filas, meta, _ = construir_todo(db, csv_ruta, fecha_verificacion)
    return filas, meta


def construir_todo(db, csv_ruta, fecha_verificacion=None):
    """Devuelve (filas, meta, marcas) listos para serializar. No escribe nada."""
    if fecha_verificacion is not None:
        validar_fecha_iso(fecha_verificacion, "fecha_verificacion")
    con = _abrir(db)
    try:
        try:
            filas_db = _filas(con)
            historicas = _filas(con, "hecho_agregado")
            pares, ultimo = _pares(con)
        except duckdb.Error:
            raise ExportError(
                "La base no tiene hecho_agregado / v_agregado_ultimo_corte con las columnas esperadas; "
                "reconstruila con scripts/build_db_from_processed.py."
            ) from None
    finally:
        con.close()
    if not filas_db or ultimo is None:
        raise ExportError("La vista v_agregado_ultimo_corte no tiene filas: no hay nada que exportar.")
    ultimo_iso = _fecha_corte(ultimo)
    if fecha_verificacion is None:
        if ultimo > CORTE_CUBIERTO_POR_RELEVO:
            raise ExportError(
                f"Hay cortes posteriores al {CORTE_CUBIERTO_POR_RELEVO.isoformat()}, que el relevo del "
                f"{FECHA_VERIFICACION_RELEVO} no cubre. Indicá la fecha de verificación real con "
                "--fecha-verificacion AAAA-MM-DD."
            )
        fecha_verificacion = FECHA_VERIFICACION_RELEVO
    if fecha_verificacion < ultimo_iso:
        raise ExportError("La fecha de verificación no puede ser anterior al último corte exportado.")

    lineas = lineas_csv(csv_ruta)
    # La fuente del meta cita todo el CSV: todas las filas históricas deben coincidir con él,
    # con el mismo conteo (multiconjunto), no solo las del último corte.
    en_db = Counter(_clave_db(f) for f in historicas)
    en_csv = Counter({k: len(v) for k, v in lineas.items()})
    if en_db != en_csv:
        raise ExportError(
            "hecho_agregado de la base no coincide con hecho_agregado.csv (filas distintas, de más o de "
            "menos en algún corte); la base y el CSV no son de la misma corrida. No se escribió nada."
        )
    filas = []
    registros = []
    for (tipo, ejercicio, mes, fecha, *resto) in filas_db:
        dims, montos, corrida = resto[:6], resto[6:10], resto[10]
        fecha_iso = _fecha_corte(fecha)
        clave = _clave_db((tipo, ejercicio, mes, fecha, *resto))
        candidatas = lineas.get(clave)
        if not candidatas:
            raise ExportError(
                "Una fila de la base no coincide con ninguna línea de hecho_agregado.csv (o está repetida "
                "de más); la base y el CSV no son de la misma corrida. No se escribió nada."
            )
        linea = candidatas.popleft()
        fila = {"tipo": tipo, "ejercicio": ejercicio, **dict(zip(DIMENSIONES, dims)),
                "unidad_monto": "centavos"}
        for nombre, m in zip(MONTOS, montos):
            fila[CAMPO_MONTO[nombre]] = a_centavos(m, nombre)
        registros.append(_registro_marcas(fila, fecha_iso, corrida, linea))
        fila.update(fecha=fecha_iso, fechaVerificacion=fecha_verificacion,
                    fuente=_registro_fuente(corrida, linea), esCalculo=False)
        filas.append(fila)

    meta = {
        "indicador": INDICADOR_ACUMULADOS,
        "paresComparados": pares[0],
        "paresSinDevengado": pares[1],
        "paresConBaja": pares[2],
        "paresConBajaAlCentavo": pares[3],
        "valoresNominales": VALORES_NOMINALES,
        # Último corte de todo hecho_agregado; fila 2 = primera fila de datos del CSV (1 = encabezado),
        # origen del recorrido que cubre todos los cortes.
        "fecha": ultimo_iso,
        "fechaVerificacion": fecha_verificacion,
        "fuente": _registro_fuente(ARCHIVO_CSV, 2),
        "esCalculo": True,
        "formula": FORMULA_PARES,
    }
    return filas, meta, construir_marcas(registros, fecha_verificacion)


# ---------------------------------------------------------------- marcas (PD, E1, E2)
# El cálculo es el de export_web (mismas funciones, sin cambiarlas): acá solo se adapta cada fila a la
# tupla de 17 columnas que esperan y se les agrega corte, fuente y fórmula.
# Las claves son locales a la vista (tipo|ejercicio|...), como en web, y no cambian. Cada marca debe
# poder asociarse por clave única: si la clave de una marca la comparten dos o más filas (PD) o dos o más
# programas (E1/E2), aunque solo una esté marcada, el export falla antes de escribir. La línea CSV nunca
# es identidad: solo se cita como procedencia en fuente.filas.

_CRITERIO = "docs/criterios-observaciones.md"
FORMULAS_MARCAS = {
    "PD": ("Se marca la fila si pagado > devengado en el mismo corte, comparados al centavo y sin tolerancia; "
           "si falta pagado o devengado no se marca (sin dato ≠ cero). "
           f"Criterio: {_CRITERIO}#pagado-mayor-que-devengado."),
    "E1": ("Se suman vigente y devengado de todas las partidas del programa (tipo, ejercicio, jurisdicción, "
           "programa) en el cierre de diciembre, en centavos, y se marca si devengado > vigente. Si alguna "
           "partida no tiene vigente o devengado el programa no se evalúa; el vigente negativo queda fuera. "
           f"Criterio: {_CRITERIO}#e1."),
    "E2": ("Se suman vigente y devengado de todas las partidas del programa (tipo, ejercicio, jurisdicción, "
           "programa) en el cierre de diciembre, en centavos, y se marca si el vigente es positivo y "
           f"devengado * 100 < vigente * {export_web.umbral_e2}. Si alguna partida no tiene vigente o "
           f"devengado el programa no se evalúa. Criterio: {_CRITERIO}#e2."),
}


def _orden(v):
    return (v is None, v if v is not None else 0)  # NULLS LAST, como el ORDER BY de export_web


def _registro_marcas(fila, fecha_iso, corrida, linea):
    """Fila exportada -> registro con la tupla de 17 columnas de export_web, su corrida y su línea CSV."""
    try:
        fin = export_web.codigo_y_nombre(fila["finalidad"])
        fun = export_web.codigo_y_nombre(fila["funcion"])
    except (TypeError, ValueError):
        raise ExportError("Una fila tiene finalidad o función que no se puede interpretar.") from None
    tupla = (fila["tipo"], fila["ejercicio"], fecha_iso, fila["jurisdiccion_codigo"], None, fila["unidad"],
             fila["programa"], fila["partida_principal"], None, fila["presupuestoVigenteCentavos"],
             fila["compromisoCentavos"], fila["devengadoCentavos"], fila["pagadoCentavos"], *fin, *fun)
    orden = tuple(_orden(v) for v in (
        fila["tipo"], fila["ejercicio"], fecha_iso, fila["jurisdiccion_codigo"], fila["unidad"],
        fila["programa"], fila["partida_principal"], fila["finalidad"], fila["funcion"],
        fila["presupuestoVigenteCentavos"], fila["compromisoCentavos"], fila["devengadoCentavos"],
        fila["pagadoCentavos"]))
    return {"tupla": tupla, "corrida": corrida, "linea": linea, "orden": orden}


def _completar(marca, filas, fecha_verificacion, programa):
    marca = dict(marca)
    marca.update(
        corte=filas[0]["tupla"][2],
        fechaVerificacion=fecha_verificacion,
        formula=FORMULAS_MARCAS[marca["id"]],
        fuente={"archivo": sorted({f["corrida"] for f in filas}),
                "paginaOficial": PAGINA_OFICIAL,
                "filas": sorted(f["linea"] for f in filas)},
    )
    if programa:
        marca["filasPrograma"] = len(filas)
    return marca


def _texto_clave(valores):
    return "|".join(str(v) if v is not None else "" for v in valores)


def _clave_fila(t):
    return _texto_clave((t[0], t[1], t[3], t[5], t[6], t[7], t[13], t[15]))


def _ambigua(clave):
    return ExportError(
        f"La clave «{clave}» de una marca la comparten varias filas o programas del corte: la marca no "
        "se podría asociar por clave única. No se escribió ningún archivo; revisá esos datos."
    )


def construir_marcas(registros, fecha_verificacion):
    """Marcas PD + E1 + E2 en el mismo orden que web/data/marcas.json (último corte por tipo y ejercicio)."""
    registros = sorted(registros, key=lambda r: r["orden"])
    por_clave_fila = Counter(_clave_fila(r["tupla"]) for r in registros)
    pd = []
    for r in registros:
        for m in export_web._marcas_pd([r["tupla"]]):
            if por_clave_fila[m["clave"]] != 1:
                raise _ambigua(m["clave"])
            pd.append(_completar(m, [r], fecha_verificacion, False))
    programas = {}
    for r in registros:
        t = r["tupla"]
        if t[2][5:7] == "12":
            programas.setdefault((t[0], t[1], t[3], t[6]), []).append(r)
    por_clave_programa = Counter(_texto_clave(k) for k in programas)
    e1, e2 = [], []
    for rs in programas.values():
        for destino, calcular in ((e1, export_web._marcas_e1), (e2, export_web._marcas_e2)):
            for m in calcular([r["tupla"] for r in rs]):
                if por_clave_programa[m["clave"]] != 1:
                    raise _ambigua(m["clave"])
                destino.append(_completar(m, rs, fecha_verificacion, True))
    return pd + e1 + e2


def _serializar(filas, meta, marcas=None):
    def linea(o):
        return json.dumps(o, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    gastos = "[\n" + ",\n".join(linea(f) for f in filas) + "\n]\n"
    meta_texto = json.dumps(meta, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if marcas is None:
        return gastos, meta_texto
    envoltorio = {"indicador": INDICADOR_MARCAS, "umbral_e2": export_web.umbral_e2, "marcas": marcas}
    return gastos, meta_texto, json.dumps(envoltorio, ensure_ascii=False, indent=2, allow_nan=False) + "\n"


def exportar(db=DB_POR_DEFECTO, out=SALIDA_POR_DEFECTO, csv_ruta=None, fecha_verificacion=None):
    """Escribe gastos.json, gastos-meta.json y gastos-marcas.json en `out`. Devuelve un resumen."""
    csv_ruta = Path(db).parent / "hecho_agregado.csv" if csv_ruta is None else csv_ruta
    filas, meta, marcas = construir_todo(db, csv_ruta, fecha_verificacion)
    gastos, meta_texto, marcas_texto = _serializar(filas, meta, marcas)
    textos = {"gastos.json": gastos, "gastos-meta.json": meta_texto, "gastos-marcas.json": marcas_texto}
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    pendientes = []
    try:
        for nombre, texto in textos.items():
            fd, tmp = tempfile.mkstemp(dir=out, prefix=f".{nombre}.", suffix=".tmp")
            pendientes.append((tmp, out / nombre))
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
                f.write(texto)
        for tmp, destino in pendientes:
            os.replace(tmp, destino)
        pendientes = []
    finally:
        for tmp, _ in pendientes:
            Path(tmp).unlink(missing_ok=True)
    return {"filas": len(filas), "marcas": len(marcas), "paresComparados": meta["paresComparados"],
            "paresSinDevengado": meta["paresSinDevengado"], "paresConBaja": meta["paresConBaja"],
            "paresConBajaAlCentavo": meta["paresConBajaAlCentavo"], "fecha": meta["fecha"]}


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m gastos_abiertos.export_site",
                                description="Exporta Gastos desde DuckDB a site/src/data/*.json")
    p.add_argument("--db", default=str(DB_POR_DEFECTO))
    p.add_argument("--out", default=str(SALIDA_POR_DEFECTO))
    p.add_argument("--csv", default=None, help="hecho_agregado.csv (por defecto, junto a la base)")
    p.add_argument("--fecha-verificacion", default=None,
                   help=f"AAAA-MM-DD; sin indicarla se usa {FECHA_VERIFICACION_RELEVO} "
                        f"solo si no hay cortes posteriores al {CORTE_CUBIERTO_POR_RELEVO.isoformat()}")
    args = p.parse_args(argv)
    try:
        r = exportar(args.db, args.out, args.csv, args.fecha_verificacion)
    except ExportError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 1
    destino = Path(args.out).resolve()
    try:
        destino = destino.relative_to(RAIZ)
    except ValueError:
        pass
    print(f"gastos.json: {r['filas']} filas · gastos-meta.json: {r['paresConBaja']} de "
          f"{r['paresComparados']} pares con baja ({r['paresConBajaAlCentavo']} al centavo, "
          f"{r['paresSinDevengado']} sin devengado) · gastos-marcas.json: {r['marcas']} marcas · "
          f"último corte {r['fecha']} · salida {destino}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
