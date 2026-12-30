# Criterios de observaciones y marcas de dato

Contrato de documentación para #13, #14, #15 y #16. Este proyecto es cívico no oficial; la fuente es el Portal de Transparencia de la Provincia de Córdoba (transparencia.cba.gov.ar). `PD`, E1 y E2 se publican en Detalle.

## Alcance y cálculo común

- E1 y E2 son observaciones de Ejecución a nivel **programa**: suma de partidas dentro de un mismo `tipo`, `ejercicio`, `jurisdiccion`, `programa` y `fecha_corte`. No se suman programas de distintas jurisdicciones. AC y EMAEE se calculan por separado.
- Se comparan montos acumulados del **mismo corte**, en centavos enteros exactos, sin sumar cortes ni comparar entre años.
- E1 y E2 se aplican solo a cierres (`mes = 12`). El corte disponible de 2026 es de junio: no se marca con E1/E2. `PD` sí se aplica en cualquier mes.
- Si alguna partida del programa no tiene vigente o devengado en el archivo oficial, el programa completo no se evalúa en E1/E2 (sin dato ≠ cero); no se suman solo las partidas con dato. Vigente = 0 con devengado > 0 sigue marcando E1 como «Devengado sin crédito vigente».
- El vigente negativo queda fuera de E1/E2; se registra como [límite de datos](desvios.md#limites-de-las-observaciones). E2 requiere vigente positivo. Vigente = 0 y devengado = 0 no marca; devengado = vigente no marca E1.
- Los porcentajes de presentación se truncan a un decimal (`floor`), no se redondean; por debajo de 0,1 % se muestra «menos de 0,1 %». La clasificación usa los centavos exactos, no el porcentaje mostrado. Ejemplo defensivo, no un caso actual: 49,96 % se muestra como «49,9 %», no «50,0 %».

Los nombres internos E1/E2 no son etiquetas de UI. Los chips no usan «sobreejecución», «subejecución» ni «anomalía». La frase de anomalía de los textos acordados se usa en el detalle y, en Astro, como nota separada cuando el índice de Gastos resume marcas; nunca en chips ni en la leyenda.

### Contrato de presentación de marcas (#14)

En `web/data/marcas.json`, el campo `calculo` contiene solo la explicación del cálculo: **NO incluye** la nota «Esto es una anomalía en los datos, no una acusación.». La UI agrega esa nota una sola vez, en una línea separada del detalle. Los textos completos de E1/E2 de abajo describen el detalle compuesto, no el contenido literal de `calculo`.

La `clave` de una marca con `alcance: "fila"` coincide con `data-row-key` de Detalle:
`tipo|ejercicio|jur_codigo|unidad|programa|partida_codigo|finalidad_cod|funcion_cod`.
Las dos dimensiones finales usan **códigos**, no nombres: una misma función puede aparecer bajo distintas finalidades y el nombre de la función sin código varía entre cortes. La clave anterior, sin esas dimensiones, confundía líneas legítimas del archivo de origen; se conservan todas, sin sumarlas ni deduplicarlas. Nunca se usa el índice del array: cambia con el orden de inserción y no identifica la fila de forma estable.

`gastos.json` publica `finalidad_cod` / `finalidad` y `funcion_cod` / `funcion` como código y nombre por separado. El código es el texto anterior a « - ». Tanto `None - (en blanco)` como `None - None` se representan con código `""` y nombre `(en blanco)`. La clave de programa no cambia (`tipo|ejercicio|jur_codigo|programa`). El contrato conserva `version: 1`; sin tipos activos, `marcas.json` sigue siendo `{"version":1,"tipos_activos":[],"marcas":[]}` y no publica observaciones.

Finalidad y función se muestran tal como vienen en la fuente, sin completar ni inferir clasificaciones. «(en blanco)» indica que falta el código en el archivo oficial, no un dato generado por nosotros. Un texto con contenido sin el separador « - » se conserva íntegro como nombre, con código `""`.

El separador entre alcance y etiqueta del chip es «·», tanto para Programa como para Fila. El detalle de una marca de programa muestra «Programa completo: N filas de la jurisdicción …»: N cuenta todas las filas del programa, no códigos de partida distintos, y no cambia con los filtros de Unidad ni de Partida.

La línea de Fuente de PD, E1 y E2 usa `Fuente: <archivo> · Portal de Transparencia`, separada del cálculo y de la nota. El enlace lleva al Portal de Transparencia; el punto final del cálculo no es el separador de esta línea.

El export para Astro (`site/src/data/gastos-marcas.json`, paso 5b) conserva las claves, los criterios y el `calculo` de `web/data/marcas.json`. Usa el mismo `umbral_e2`; incluye el corte, la fecha de verificación, la fórmula y la fuente por marca. Para asociar las marcas, Astro toma los códigos del texto de finalidad y función del export del sitio, con la regla anterior. En el índice de Gastos, si hay marcas, la nota va en una línea separada del resumen; en el detalle de `PD` la oración de anomalía ocupa su propia línea dentro de la nota literal, sin reiterarla.

## E1

Regla: `devengado > presupuesto_vigente`, en centavos, al grano de programa y solo en cierres definidos arriba.

Chip: «Programa · Devengado mayor que el vigente».

Texto literal del detalle, para vigente positivo:

> `Al cierre de <año>, el devengado de este programa (<$>) supera su presupuesto vigente (<$>) en <$> (<%>).`
>
> `Fuente: <archivo> · Portal de Transparencia`
>
> `Esto es una anomalía en los datos, no una acusación.`

Si vigente = 0 y devengado > 0, es E1 con el chip «Programa · Devengado sin crédito vigente», **sin porcentaje**. Texto literal del detalle:

> `Al cierre de <año>, este programa devengó <$> con un presupuesto vigente de $ 0,00.`
>
> `Fuente: <archivo> · Portal de Transparencia`
>
> `Esto es una anomalía en los datos, no una acusación.`

La nota «Esto es una anomalía en los datos, no una acusación.» la agrega la UI en su propia línea, como con las otras marcas; no es parte de `calculo`.

casos actuales: 0

Es un conteo sobre estos archivos, al grano y cortes indicados, no una conclusión sobre la provincia.

## E2

Regla: `devengado / presupuesto_vigente < 50 %`, con vigente positivo, al mismo grano y cortes que E1. En centavos puede compararse sin división: `devengado * 100 < presupuesto_vigente * 50`. Exactamente 50 % **no marca**.

El umbral fijo y público es **`umbral_e2` = 50 %**. Solo se ajusta con una decisión documentada. La constante `umbral_e2` de `export_web.py` se usa en el cálculo y se publica en `marcas.json` para que la UI lea el mismo valor; un test comprueba que coincide con este contrato.

Chip: «Programa · Devengó menos del 50 % del vigente».

Texto literal del detalle:

> `Al cierre de <año>, este programa devengó el <%> de su presupuesto vigente (<$> de <$>). El criterio marca menos del 50 %.`
>
> `Fuente: <archivo> · Portal de Transparencia`
>
> `Esto es una anomalía en los datos, no una acusación.`

Si el devengado es positivo pero no llega al 0,1 % del vigente, el texto dice «devengó menos del 0,1 %» en lugar de «devengó el <%>».

## Pagado mayor que devengado

`PD` es una **marca de dato**, no una observación de ejecución. Regla: `pagado > devengado` en la misma fila y corte, comparación **estricta por centavo**, en cualquier mes (también 2026). No tiene tolerancia por monto o porcentaje ni se agrega por programa.

Si la fila no tiene pagado o devengado en el archivo oficial, no se marca (sin dato ≠ cero).

Chip: «Fila · Pagado mayor que devengado».

Línea de cálculo del detalle, separada de la nota, con centavos exactos y formato es-AR:

> Pagado $ X,XX − devengado $ Y,YY = $ D,DD · corte dd/mm/aaaa

Nota literal, en otra línea del detalle, no en el chip ni en la leyenda:

> En los archivos oficiales, el pagado acumulado de esta fila supera al devengado acumulado. En general se paga lo que ya se devengó, así que lo esperable es que el pagado sea igual o menor. La diferencia puede venir de cómo la fuente registra o corta los datos, y con estos archivos no la podemos explicar. Esto es una anomalía en los datos, no una acusación. Fuente: transparencia.cba.gov.ar, ejecuciones presupuestarias.

La [nota de límites](desvios.md#pagado-mayor-que-devengado) conserva la misma ancla en `docs/desvios.md`.

## Enlaces y trazabilidad de `corrida_id`

`corrida_id` ya existe en `data/processed/hecho_agregado.csv`: identifica el archivo oficial de origen de cada fila, con formato `{stem-del-zip}::{nombre-del-xlsx}` (`ZIP::xlsx`), construido por `ingest.py`. No identifica una exportación web ni es un hash nuevo. `docs/schema.sql` define además `meta_corrida` con `corrida_id`, `fuente`, `url`, `fecha_utc`, `filas`, `sha256` y `notas`.

`export_web` reutiliza ese identificador en `web/data/meta.json`: `corridas` asocia cada `tipo-ejercicio` con el `corrida_id` del último corte, o con una lista si hay más de uno (lista vacía si no está informado). La UI muestra en Fuente el nombre del XLSX, después de `::`; si hay varios, los separa con `; `. No inventa una URL a partir del identificador: el enlace actual lleva a `meta.fuente`, la página de ejecuciones presupuestarias del Portal, no directamente al archivo.

`meta.json` publica `cortes`, `corridas`, `fuente`, `atribucion` y `notas`. `gastos.json` no publica `corrida_id` por fila. Si falta la correspondencia en `meta.corridas`, el detalle muestra «archivo de la corrida no informado».

Cada marca enlaza al criterio y a la página de ejecuciones presupuestarias del Portal, donde se publica el ZIP de origen, y nombra el archivo XLSX de la corrida. GitHub Pages publica solo `web/`: los enlaces al criterio son estas **URL absolutas de GitHub**, no rutas relativas a `docs/`:

- E1: https://github.com/crisesarmiento/mirador-civico-cba/blob/main/docs/criterios-observaciones.md#e1
- E2: https://github.com/crisesarmiento/mirador-civico-cba/blob/main/docs/criterios-observaciones.md#e2
- `PD`: https://github.com/crisesarmiento/mirador-civico-cba/blob/main/docs/criterios-observaciones.md#pagado-mayor-que-devengado

Las PRs de UI verifican después del merge que el `href` devuelve 200. Cada detalle muestra el texto acordado «¿Algo no coincide? Avisá en Issues».
En `site/`, «Avisá en Issues» abre la
[plantilla de reporte](https://github.com/crisesarmiento/mirador-civico-cba/issues/new?template=reporte-error.yml).
En `web/` conserva el enlace general a los issues del repositorio.

## Conteos por vista y reproducción

Los conteos se obtienen de `data/processed/hecho_agregado.csv`. Si se regenera el CSV, se actualizan con el mismo cálculo, no con una interpretación nueva. E1/E2 cuentan programas; las filas E2 son las filas de partida dentro de esos programas, no observaciones independientes. `PD` cuenta filas del último corte por tipo y ejercicio, aunque su regla admite cualquier mes.

| Vista | E1 (programas, cierre dic.) | E2 (programas / filas, cierre dic.) | `PD` (filas, último corte) |
|---|---|---|---|
| AC 2024 | casos actuales: 0 | 51 / 136 | 17 |
| AC 2025 | casos actuales: 0 | 39 / 107 | 32 |
| AC 2026 (corte de junio) | no se evalúa | no se evalúa | 22 |
| EMAEE 2024 | casos actuales: 0 | 4 / 19 | 0 |
| EMAEE 2025 | casos actuales: 0 | 5 / 11 | 2 |
| EMAEE 2026 (corte de junio) | no se evalúa | no se evalúa | 0 |

Con estos archivos: 0 filas con `presupuesto_vigente` negativo; en `PD`, diferencia máxima $ 0,13 y 34 filas con diferencia de $ 0,01. El programa E2 más cercano al umbral, entre los que tienen vigente positivo, devengó 48,0 % del vigente (48,09…, truncado a un decimal con `floor`). Los casos AC 2024 de devengado mayor que el vigente por partida (marzo, programa 708, partida 06; junio, programa 213, partida 06) no son E1: E1 se evalúa solo al cierre y al grano de programa.

Comando reproducible (Python estándar, desde la raíz del repo):

```sh
python3 - <<'PY'
import csv, collections
from decimal import Decimal as D
R = list(csv.DictReader(open("data/processed/hecho_agregado.csv", encoding="utf-8-sig")))
d = lambda x: D(x or "0")
P = collections.defaultdict(list)
for r in R:
    P[(r["tipo"], r["ejercicio"], r["jurisdiccion_codigo"], r["programa"], r["fecha_corte"])].append(r)
e1, e2 = [], []
for k, rs in P.items():
    if not k[4].endswith("-12-31"):
        continue
    if any(not x["presupuesto_vigente"] or not x["devengado"] for x in rs):
        continue
    v = sum(d(x["presupuesto_vigente"]) for x in rs); dv = sum(d(x["devengado"]) for x in rs)
    if v >= 0 and dv > v: e1.append(k)
    if v > 0 and dv * 100 < v * 50: e2.append((k, rs, dv / v * 100))
print("E1", len(e1))
print("E2 programas", sorted(collections.Counter((k[0], k[1]) for k, _, _ in e2).items()))
print("E2 filas", sorted(collections.Counter((k[0], k[1]) for k, rs, _ in e2 for _ in rs).items()))
print("E2 maximo exacto", max(p for _, _, p in e2), "floor 1 dec", (max(p for _, _, p in e2) * 10).to_integral_value(rounding="ROUND_FLOOR") / 10)
ult = {}
for r in R: ult[(r["tipo"], r["ejercicio"])] = max(ult.get((r["tipo"], r["ejercicio"]), ""), r["fecha_corte"])
pd = [r for r in R if r["fecha_corte"] == ult[(r["tipo"], r["ejercicio"])] and r["pagado"] and r["devengado"] and d(r["pagado"]) > d(r["devengado"])]
dif = [d(r["pagado"]) - d(r["devengado"]) for r in pd]
print("PD", sorted(collections.Counter((r["tipo"], r["ejercicio"]) for r in pd).items()), "max", max(dif), "en 0,01:", sum(x == D("0.01") for x in dif))
print("vigente negativo", sum(d(r["presupuesto_vigente"]) < 0 for r in R))
PY
```
