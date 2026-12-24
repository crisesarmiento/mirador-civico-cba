"""Exporta Gastos desde DuckDB hacia site/src/data/*.json para Astro (guía Astro, paso 4).

Salidas (el contrato Zod las valida en el build de Astro):
- gastos.json: lista con una fila por cada fila del último corte por (tipo, ejercicio)
  (vista v_agregado_ultimo_corte). Montos en centavos enteros, nulos conservados.
- gastos-meta.json: un registro con el conteo de acumulados de devengado que bajan entre cortes.
- gastos-totales.json: 6 registros planos (uno por (tipo, ejercicio)) con SUM de DuckDB exacta en centavos
  sobre v_agregado_ultimo_corte; nulos conservados (un total sin ningún dato es nulo, nunca 0).
- gastos-marcas.json: {indicador, umbral_e2, marcas} con las marcas PD, E1 y E2 del último corte, calculadas
  con las funciones de export_web (centavos enteros) más corte, fuente y fórmula. Si una marca apunta a una
  clave compartida por más de una fila o programa, el export falla antes de escribir.

- Descargas CSV (RFC 4180, UTF-8, LF, montos en pesos decimales exactos) por vista, de marcas, de totales y
  de acumulados-devengado, en site/public/gastos/descargas/ (--descargas).

No usa red ni float. No cambia el esquema DuckDB. Toda validación (cruces con el CSV, sumas, privacidad,
formato de los CSV) ocurre antes de escribir; si falla, no se escribe nada. La escritura va por archivos
temporales y os.replace: cada archivo se reemplaza de forma atómica, pero el conjunto no es una transacción
(si el proceso muere entre dos reemplazos puede quedar una mezcla de archivos nuevos y viejos; regenerar
lo corrige).
"""
import argparse
import csv
import io
import json
import os
import re
import sys
import tempfile
import unicodedata
from collections import Counter, defaultdict, deque
from datetime import date
from decimal import Decimal, localcontext
from pathlib import Path

import duckdb

from gastos_abiertos import export_web

RAIZ = Path(__file__).resolve().parents[2]
DB_POR_DEFECTO = RAIZ / "data" / "processed" / "gastos.duckdb"
SALIDA_POR_DEFECTO = RAIZ / "site" / "src" / "data"
DESCARGAS_POR_DEFECTO = RAIZ / "site" / "public" / "gastos" / "descargas"

PAGINA_OFICIAL = "https://transparencia.cba.gov.ar/ejecuciones-presupuestarias/"
ARCHIVO_CSV = "data/processed/hecho_agregado.csv"
# Fecha del relevo documentado (README, docs/desvios.md, docs/etapa1.md): 2026-11-16.
# Cubre los cortes hasta el 2026-06-30, que es lo que hay en data/processed/.
FECHA_VERIFICACION_RELEVO = "2026-11-16"
CORTE_CUBIERTO_POR_RELEVO = date(2026, 6, 30)
VALORES_NOMINALES = "Pesos corrientes, sin ajuste por inflación"
INDICADOR_ACUMULADOS = "acumulados-devengado"
INDICADOR_MARCAS = "marcas-gastos"
INDICADOR_TOTALES = "totales-gastos"
NOTA_ANOMALIA = "Esto es una anomalía en los datos, no una acusación."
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
    return construir_completo(db, csv_ruta, fecha_verificacion)[:3]


def construir_completo(db, csv_ruta, fecha_verificacion=None):
    """Devuelve (filas, meta, marcas, totales, etiquetas) listos para serializar. No escribe nada."""
    if fecha_verificacion is not None:
        validar_fecha_iso(fecha_verificacion, "fecha_verificacion")
    con = _abrir(db)
    try:
        try:
            filas_db = _filas(con)
            historicas = _filas(con, "hecho_agregado")
            pares, ultimo = _pares(con)
            sumas = _sumas_sql(con)
            etiquetas = _etiquetas_oficiales(con)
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
    primera_linea = {}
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
        primera_linea[(tipo, ejercicio)] = min(linea, primera_linea.get((tipo, ejercicio), linea))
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
    totales = _construir_totales(sumas, filas, primera_linea, fecha_verificacion)
    return filas, meta, construir_marcas(registros, fecha_verificacion), totales, etiquetas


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


# ---------------------------------------------------------------- totales por (tipo, ejercicio)

FORMULA_TOTALES = (
    "Suma exacta, calculada en DuckDB (SUM exacta de cada monto en DECIMAL(38,2), convertida a centavos enteros), de todas las filas de "
    "la vista v_agregado_ultimo_corte del (tipo, ejercicio), que son las del último corte. Un monto nulo no "
    "suma (sin dato ≠ cero) y si todos los montos de la columna son nulos el total es nulo. Es la misma fuente "
    "que gastos.json y los CSV de descargas. fuente.fila es la primera línea de "
    f"{ARCHIVO_CSV} (1 = encabezado) que aporta a este total; el resto de las filas del corte están citadas "
    "una por una en gastos.json."
)


def _sumas_sql(con):
    """SUM en DuckDB (DECIMAL(38,2), exacto) por (tipo, ejercicio) de v_agregado_ultimo_corte, en pesos."""
    sumas = ", ".join(f"sum(CAST({m} AS DECIMAL(38, 2)))" for m in MONTOS)
    return con.execute(f"""
        SELECT tipo, ejercicio, min(fecha_corte), max(fecha_corte), count(*), {sumas}
        FROM v_agregado_ultimo_corte GROUP BY tipo, ejercicio ORDER BY tipo, ejercicio
    """).fetchall()


def _etiquetas_oficiales(con):
    """Nombres oficiales de dim_jurisdiccion (ejercicio, tipo, código) y dim_partida (ejercicio, código, nivel
    principal), solo para los CSV. Devuelve {"jurisdicciones": {clave: nombre}, "partidas": {clave: nombre}};
    una clave repetida con el mismo nombre es válida, con dos nombres distintos es ambigua y falla."""
    jur, par = {}, {}
    consultas = (
        (jur, "SELECT ejercicio, tipo, codigo, nombre FROM dim_jurisdiccion"),
        (par, "SELECT ejercicio, codigo, nombre FROM dim_partida WHERE nivel = 'principal'"))
    for destino, sql in consultas:
        for *clave, nombre in con.execute(sql).fetchall():
            clave = tuple(clave)
            if nombre is not None and type(nombre) is not str:
                raise ExportError("Una dimensión oficial trae un nombre con un tipo inesperado.")
            if destino.get(clave, nombre) != nombre:
                raise ExportError("Una dimensión oficial (jurisdicción o partida) tiene dos nombres para la misma clave.")
            destino[clave] = nombre
    return {"jurisdicciones": jur, "partidas": par}


def _construir_totales(sumas, filas, primera_linea, fecha_verificacion):
    """Registros planos de gastos-totales.json; verifica los SUM de DuckDB contra las filas exportadas."""
    por_grupo = defaultdict(lambda: [0, 0, 0, 0, 0])
    for f in filas:
        g = por_grupo[(f["tipo"], f["ejercicio"])]
        g[0] += 1
        for i, m in enumerate(MONTOS):
            c = f[CAMPO_MONTO[m]]
            if c is not None:
                g[1 + i] += c
    totales = []
    for tipo, ejercicio, minimo, maximo, n, *montos in sumas:
        montos = [centavos_exactos(m) for m in montos]
        if type(tipo) is not str or type(ejercicio) is not int or minimo != maximo:
            raise ExportError("La vista v_agregado_ultimo_corte no tiene un único corte por (tipo, ejercicio).")
        registro = {"indicador": INDICADOR_TOTALES, "tipo": tipo, "ejercicio": ejercicio,
                    "unidad_monto": "centavos"}
        con_dato = [any(f[CAMPO_MONTO[m]] is not None for f in filas
                        if (f["tipo"], f["ejercicio"]) == (tipo, ejercicio)) for m in MONTOS]
        for i, (m, suma) in enumerate(zip(MONTOS, montos)):
            if suma is not None and (type(suma) is not int or abs(suma) > MAX_SEGURO):
                raise ExportError(
                    f"El total de «{m}» no es un entero seguro de JavaScript (2^53 - 1 centavos): no se "
                    "puede exportar sin perder precisión. No se escribió ningún archivo.")
            if (suma is not None) != con_dato[i] or (suma or 0) != por_grupo[(tipo, ejercicio)][1 + i]:
                raise ExportError("Un total de DuckDB no coincide con la suma de las filas exportadas. "
                                  "No se escribió ningún archivo.")
            registro[CAMPO_MONTO[m]] = suma
        if n != por_grupo[(tipo, ejercicio)][0]:
            raise ExportError("La cantidad de filas de un total no coincide con las filas exportadas.")
        registro.update(fecha=_fecha_corte(maximo), fechaVerificacion=fecha_verificacion,
                        fuente=_registro_fuente(ARCHIVO_CSV, primera_linea[(tipo, ejercicio)]),
                        esCalculo=True, formula=FORMULA_TOTALES)
        totales.append(registro)
    return totales


# ---------------------------------------------------------------- CSV de descargas (RFC 4180)

# Misma política que site/src/lib/privacidad.ts (palabras, sufijos, normalización y patrón de CUIT).
_PALABRAS = ("nombre", "nombres", "apellido", "apellidos", "dni", "persona", "personas", "titular", "titulares")
_SUFIJOS = ("completo", "fisica", "humana", "juridica", "legal", "pila")
_PEGADA = re.compile(rf"(?:nro|num|numero|id)?(?:{'|'.join(_PALABRAS)})(?:{'|'.join(_SUFIJOS)}|[0-9]+)?")
_CUIT_PERSONA = re.compile(r"(?<![0-9])(?:20|23|24|27)[-\s.]?[0-9]{8}[-\s.]?[0-9](?![0-9])")


def clave_de_persona(clave):
    """Un encabezado de persona (palabras sueltas, camelCase, pegadas con prefijo/sufijo, con tildes)."""
    base = "".join(c for c in unicodedata.normalize("NFD", clave) if not unicodedata.combining(c))
    partes = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", base))
    partes = [p for p in re.split(r"[^a-z0-9]+", partes.lower()) if p]
    pegada = re.sub(r"[^a-z0-9]", "", base.lower())
    return any(p in _PALABRAS for p in partes) or _PEGADA.fullmatch(pegada) is not None


_TIPO_SEGURO = re.compile(r"[A-Za-z0-9]+")

MONTOS_CSV = tuple(f"{m}_pesos" for m in MONTOS)  # encabezados explícitos y exclusivos de montos
COLUMNAS_GASTOS = ("tipo", "ejercicio", "fecha_corte", "jurisdiccion_codigo", "jurisdiccion_etiqueta",
                   "unidad", "programa", "partida_principal", "partida_etiqueta", "finalidad", "funcion", *MONTOS_CSV, "unidad_monto",
                   "fecha_verificacion", "fuente_archivo", "fuente_fila", "pagina_oficial")
COLUMNAS_MARCAS = ("tipo", "ejercicio", "id_marca", "alcance", "clave", "calculo", "nota_metodologica",
                   "fecha_corte", "corte", "fuente_archivo", "fuente_filas", "fecha_verificacion", "pagina_oficial")
COLUMNAS_TOTALES = ("tipo", "ejercicio", "fecha_corte", "filas", *MONTOS_CSV, "unidad_monto",
                    "fecha_verificacion", "fuente_archivo", "fuente_fila", "pagina_oficial")
COLUMNAS_ACUMULADOS = ("indicador", "pares_comparados", "pares_sin_devengado", "pares_con_baja",
                       "pares_con_baja_al_centavo", "valores_nominales", "fecha_corte", "fecha_verificacion",
                       "fuente_archivo", "fuente_fila", "pagina_oficial")
UNIDAD_MONTO_CSV = "ARS_nominales"


class Monto(int):
    """Centavos enteros que el CSV escribe como pesos decimales con punto (sin float)."""


def pesos_decimales(centavos):
    if centavos is None:
        return ""
    signo = "-" if centavos < 0 else ""
    pesos, resto = divmod(abs(centavos), 100)
    return f"{signo}{pesos}.{resto:02d}"


def _ignorable_al_inicio(c):
    return c.isspace() or unicodedata.category(c) in ("Cc", "Cf", "Zs", "Zl", "Zp")


def proteger_texto(valor):
    """Neutraliza fórmulas de planilla en textos con prefijo « ' »: si empieza con tabulación, CR o LF (aun
    sin operador), o si tras espacios, controles o espacios Unicode iniciales viene = + - @. Solo se usa en
    columnas de texto; los montos y números no pasan por acá."""
    if not valor:
        return valor
    if valor[0] in "\t\r\n":
        return "'" + valor
    for c in valor:
        if not _ignorable_al_inicio(c):
            return "'" + valor if c in "=+-@" else valor
    return valor


def validar_privacidad_csv(columnas, filas_texto):
    """Falla (sin imprimir claves ni valores) si hay encabezados de persona o CUITs de persona física."""
    for i, c in enumerate(columnas, 1):
        if clave_de_persona(c) or _CUIT_PERSONA.search(c):
            raise ExportError(f"El encabezado {i} de un CSV es un campo de persona o un CUIT: no se exporta.")
    for fila in filas_texto:
        for i, (c, v) in enumerate(fila.items(), 1):
            if isinstance(v, str) and _CUIT_PERSONA.search(v):
                raise ExportError(f"Una celda de la columna {i} de un CSV contiene un CUIT de persona física: "
                                  "no se exporta. No se escribió ningún archivo.")


def _csv_texto(columnas, filas, numericas=()):
    """filas: dicts. Montos/cantidades llegan como Monto/int (no se protegen); el resto es texto protegido."""
    validar_privacidad_csv(columnas, [{c: v for c, v in f.items() if c not in numericas} for f in filas])
    salida = io.StringIO(newline="")
    escritor = csv.writer(salida, lineterminator="\n")
    escritor.writerow(columnas)
    for f in filas:
        celdas = []
        for c in columnas:
            v = f[c]
            if c in numericas:
                celdas.append(pesos_decimales(v) if isinstance(v, Monto) or v is None else str(v))
            else:
                celdas.append(proteger_texto("" if v is None else str(v)))
        escritor.writerow(celdas)
    return salida.getvalue()


def nombre_vista(prefijo, tipo, ejercicio):
    if not _TIPO_SEGURO.fullmatch(tipo):
        raise ExportError("Un tipo de gasto tiene caracteres no permitidos para un nombre de archivo.")
    return f"{prefijo}-{tipo.lower()}-{ejercicio}.csv"


def construir_csvs(filas, meta, marcas, totales, etiquetas):
    """{nombre de archivo: texto CSV}. Una vista por (tipo, ejercicio), aunque no tenga marcas."""
    csvs = {}
    vistas = sorted({(f["tipo"], f["ejercicio"]) for f in filas})
    por_vista = defaultdict(list)
    for f in filas:
        r = {"tipo": f["tipo"], "ejercicio": f["ejercicio"], "fecha_corte": f["fecha"],
             **{d: f[d] for d in DIMENSIONES},
             "jurisdiccion_etiqueta": etiquetas["jurisdicciones"].get(
                 (f["ejercicio"], f["tipo"], f["jurisdiccion_codigo"])),
             "partida_etiqueta": etiquetas["partidas"].get((f["ejercicio"], f["partida_principal"])),
             **{c: Monto(f[CAMPO_MONTO[m]]) if f[CAMPO_MONTO[m]] is not None else None
               for m, c in zip(MONTOS, MONTOS_CSV)},
             "unidad_monto": UNIDAD_MONTO_CSV, "fecha_verificacion": f["fechaVerificacion"],
             "fuente_archivo": f["fuente"]["archivo"], "fuente_fila": f["fuente"]["fila"],
             "pagina_oficial": f["fuente"]["paginaOficial"]}
        por_vista[(f["tipo"], f["ejercicio"])].append(r)
    marcas_vista = defaultdict(list)
    for m in marcas:
        tipo, ejercicio = m["clave"].split("|", 2)[:2]
        marcas_vista[(tipo, int(ejercicio))].append({
            "tipo": tipo, "ejercicio": int(ejercicio), "id_marca": m["id"], "alcance": m["alcance"],
            "clave": m["clave"], "calculo": m["calculo"], "nota_metodologica": NOTA_ANOMALIA,
            "fecha_corte": m["corte"], "corte": m["corte"], "fuente_archivo": "; ".join(m["fuente"]["archivo"]),
            "fuente_filas": "; ".join(str(n) for n in m["fuente"]["filas"]),
            "fecha_verificacion": m["fechaVerificacion"], "pagina_oficial": m["fuente"]["paginaOficial"]})
    if set(marcas_vista) - set(vistas):
        raise ExportError("Una marca apunta a un (tipo, ejercicio) que no está en las vistas exportadas.")
    for tipo, ejercicio in vistas:
        csvs[nombre_vista("gastos", tipo, ejercicio)] = _csv_texto(
            COLUMNAS_GASTOS, por_vista[(tipo, ejercicio)], numericas={"ejercicio", "fuente_fila", *MONTOS_CSV})
        csvs[nombre_vista("marcas", tipo, ejercicio)] = _csv_texto(
            COLUMNAS_MARCAS, marcas_vista[(tipo, ejercicio)], numericas={"ejercicio"})
    n_filas = Counter((f["tipo"], f["ejercicio"]) for f in filas)
    filas_totales = [{
        "tipo": t["tipo"], "ejercicio": t["ejercicio"], "fecha_corte": t["fecha"],
        "filas": n_filas[(t["tipo"], t["ejercicio"])],
        **{c: Monto(t[CAMPO_MONTO[m]]) if t[CAMPO_MONTO[m]] is not None else None
           for m, c in zip(MONTOS, MONTOS_CSV)},
        "unidad_monto": UNIDAD_MONTO_CSV, "fecha_verificacion": t["fechaVerificacion"],
        "fuente_archivo": t["fuente"]["archivo"], "fuente_fila": t["fuente"]["fila"],
        "pagina_oficial": t["fuente"]["paginaOficial"]} for t in totales]
    csvs["totales.csv"] = _csv_texto(COLUMNAS_TOTALES, filas_totales,
                                     numericas={"ejercicio", "filas", "fuente_fila", *MONTOS_CSV})
    csvs["acumulados-devengado.csv"] = _csv_texto(COLUMNAS_ACUMULADOS, [{
        "indicador": meta["indicador"], "pares_comparados": meta["paresComparados"],
        "pares_sin_devengado": meta["paresSinDevengado"], "pares_con_baja": meta["paresConBaja"],
        "pares_con_baja_al_centavo": meta["paresConBajaAlCentavo"],
        "valores_nominales": meta["valoresNominales"], "fecha_corte": meta["fecha"],
        "fecha_verificacion": meta["fechaVerificacion"], "fuente_archivo": meta["fuente"]["archivo"],
        "fuente_fila": meta["fuente"]["fila"], "pagina_oficial": meta["fuente"]["paginaOficial"]}],
        numericas={"pares_comparados", "pares_sin_devengado", "pares_con_baja", "pares_con_baja_al_centavo",
                   "fuente_fila"})
    return csvs


def _serializar(filas, meta, marcas=None, totales=None):
    def linea(o):
        return json.dumps(o, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    gastos = "[\n" + ",\n".join(linea(f) for f in filas) + "\n]\n"
    meta_texto = json.dumps(meta, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if marcas is None:
        return gastos, meta_texto
    totales_texto = "[\n" + ",\n".join(linea(t) for t in totales) + "\n]\n"
    envoltorio = {"indicador": INDICADOR_MARCAS, "umbral_e2": export_web.umbral_e2, "marcas": marcas}
    return (gastos, meta_texto, json.dumps(envoltorio, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
            totales_texto)


def _escribir(grupos):
    """Escribe temporales de todos los archivos y recién después los reemplaza con os.replace. Cada reemplazo
    es atómico, el conjunto no: un fallo al crear temporales no toca nada, pero un corte entre reemplazos
    puede dejar archivos nuevos y viejos mezclados."""
    pendientes = []
    try:
        for carpeta, textos in grupos:
            carpeta.mkdir(parents=True, exist_ok=True)
            for nombre, texto in textos.items():
                fd, tmp = tempfile.mkstemp(dir=carpeta, prefix=f".{nombre}.", suffix=".tmp")
                pendientes.append((tmp, carpeta / nombre))
                with os.fdopen(fd, "w", encoding="utf-8", newline="") as f:
                    f.write(texto)
        for tmp, destino in pendientes:
            os.replace(tmp, destino)
        pendientes = []
    finally:
        for tmp, _ in pendientes:
            Path(tmp).unlink(missing_ok=True)


VISTA_POR_ARCHIVO = re.compile(r"(?:gastos|marcas)-(?:ac|emaee)-[0-9]{4}\.csv")


def limpiar_vistas_obsoletas(carpeta, generados):
    """Borra de `carpeta` solo archivos regulares con el patrón exacto gastos|marcas-(ac|emaee)-AAAA.csv que
    ya no están en `generados`. Cualquier otro archivo (otros CSV, carpetas, enlaces) no se toca."""
    for viejo in Path(carpeta).iterdir():
        if (VISTA_POR_ARCHIVO.fullmatch(viejo.name) and viejo.name not in generados
                and viejo.is_file() and not viejo.is_symlink()):
            viejo.unlink()


def _descargas_por_defecto(out):
    out = Path(out)
    return DESCARGAS_POR_DEFECTO if out.resolve() == SALIDA_POR_DEFECTO.resolve() else out / "descargas"


def exportar(db=DB_POR_DEFECTO, out=SALIDA_POR_DEFECTO, csv_ruta=None, fecha_verificacion=None,
             descargas=None):
    """Escribe los 4 JSON en `out` y los CSV en `descargas` (por defecto site/public/gastos/descargas si
    `out` es el por defecto, si no `out/descargas`). Devuelve un resumen."""
    csv_ruta = Path(db).parent / "hecho_agregado.csv" if csv_ruta is None else csv_ruta
    filas, meta, marcas, totales, etiquetas = construir_completo(db, csv_ruta, fecha_verificacion)
    gastos, meta_texto, marcas_texto, totales_texto = _serializar(filas, meta, marcas, totales)
    textos = {"gastos.json": gastos, "gastos-meta.json": meta_texto, "gastos-marcas.json": marcas_texto,
              "gastos-totales.json": totales_texto}
    csvs = construir_csvs(filas, meta, marcas, totales, etiquetas)
    descargas = _descargas_por_defecto(out) if descargas is None else Path(descargas)
    _escribir([(Path(out), textos), (descargas, csvs)])
    # Solo en la carpeta oficial: en carpetas elegidas con --descargas no se borra nada.
    if descargas.resolve() == DESCARGAS_POR_DEFECTO.resolve():
        limpiar_vistas_obsoletas(descargas, csvs)
    return {"filas": len(filas), "marcas": len(marcas), "totales": len(totales), "csv": len(csvs),
            "paresComparados": meta["paresComparados"],
            "paresSinDevengado": meta["paresSinDevengado"], "paresConBaja": meta["paresConBaja"],
            "paresConBajaAlCentavo": meta["paresConBajaAlCentavo"], "fecha": meta["fecha"]}


def main(argv=None):
    p = argparse.ArgumentParser(prog="python -m gastos_abiertos.export_site",
                                description="Exporta Gastos desde DuckDB a site/src/data/*.json")
    p.add_argument("--db", default=str(DB_POR_DEFECTO))
    p.add_argument("--out", default=str(SALIDA_POR_DEFECTO))
    p.add_argument("--descargas", default=None,
                   help="carpeta de los CSV (por defecto site/public/gastos/descargas con la --out por defecto; "
                        "con otra --out, <out>/descargas)")
    p.add_argument("--csv", default=None, help="hecho_agregado.csv (por defecto, junto a la base)")
    p.add_argument("--fecha-verificacion", default=None,
                   help=f"AAAA-MM-DD; sin indicarla se usa {FECHA_VERIFICACION_RELEVO} "
                        f"solo si no hay cortes posteriores al {CORTE_CUBIERTO_POR_RELEVO.isoformat()}")
    args = p.parse_args(argv)
    try:
        r = exportar(args.db, args.out, args.csv, args.fecha_verificacion, args.descargas)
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
          f"gastos-totales.json: {r['totales']} totales · {r['csv']} CSV · "
          f"último corte {r['fecha']} · salida {destino}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
