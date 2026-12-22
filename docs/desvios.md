# Desvíos y hallazgos de datos (v1, solo ZIPs oficiales)

No se hace validación microdato vs agregado: la v1 no usa la API (decisión del 2026-11-16). Ver "Pendientes".

## Validación hecha
- Σ presupuesto/compromiso/devengado/pagado por archivo, XLSX vs base: 80 controles, 0 desvíos (> 1 peso).
- Sin claves duplicadas ni devengados negativos en ningún corte.
- Los acumulados no se suman entre cortes: la vista `v_agregado_ultimo_corte` y la web usan el último corte por (tipo, ejercicio).

## Desvío encontrado: acumulados que bajan entre cortes
Un acumulado de devengado debería no disminuir entre cortes del mismo ejercicio. El conteo histórico de 96 bajas de 16 202 pares se reproduce al comparar los devengados redondeados al peso entero. Se cuentan todos los pares cronológicos del mismo tipo, ejercicio, jurisdicción, unidad, programa, partida, finalidad y función (cortes mar/jun/sep/dic), no solo los cortes consecutivos. A tres pares les falta el devengado en uno de los dos cortes y no se evalúan como bajas. Al comparar al centavo hay 97 bajas: la diferencia es un par de EMAEE 2026 que baja $ 0,04. Esto es una anomalía en los datos, no una acusación. El export de Astro reporta ambos conteos sin corregir ni ocultar los valores.

Detalle del conteo histórico:
| Tipo | Ejercicio | Pares con baja | Monto total de la baja |
|---|---|---|---|
| AC | 2024 | 32 | $ 7 546 598 883 |
| AC | 2025 | 32 | $ 344 092 039 |
| AC | 2026 | 13 | $ 117 457 670 274 |
| EMAEE | 2024 | 9 | $ 75 847 331 |
| EMAEE | 2025 | 9 | $ 97 898 940 |
| EMAEE | 2026 | 1 | $ 949 233 |
Ejemplo mayor: AC 2026, jurisdicción 115 (Agencia Córdoba de Inversión y Financiamiento), programa 084 "Aportes a Agencia...", partida 10: devengado marzo $285 430 035 699,86 → junio $168 209 504 105,05 (−$117 220 531 594,81). Posibles causas (no verificadas): anulaciones/reclasificaciones o cambio de criterio de imputación entre cortes. No se pudo confirmar con la fuente.

## Diferencias con el relevo del 2026-11-16
- Los XLSX tienen ~5 800 filas de hoja con filas vacías al final; las reales son ~1 000 (coincide con el relevo).
- Nombres de archivo de 2026 con mojibake ("Administraciвn"): se clasifica por prefijo.
- Nombres de jurisdicción/unidad cambian entre años (sufijo "S.E.M.", etc.); se normaliza por código.
- El catálogo respondió 403 (CloudFront) al User-Agent identificable; los ZIP se bajaron a mano. Ver `logs/etapa1-sonda.log`.
- Cobertura: 2024, 2025 y 2026 hasta junio. No hay 2015–2023.
- Compromiso en AC es igual a devengado en el 100 % de las filas de los cierres de diciembre de 2024 y 2025: 1 018 de 1 018 en 2024-12-31 y 1 030 de 1 030 en 2025-12-31. En los cortes parciales no se cumple esa igualdad en todas las filas. En el recorte del último corte disponible de cada ejercicio (diciembre de 2024, diciembre de 2025 y junio de 2026), son iguales en 2 664 de 3 104 filas AC; la única fila de ese recorte en la que el devengado supera al compromiso corresponde al corte 2026-06-30: esto es una anomalía en los datos, no una acusación. Ese conteo de una fila corresponde solo al corte 2026-06-30; en los cortes parciales 2024-09-30, 2025-03-31 y 2025-06-30 también hay 1 fila AC con devengado mayor que compromiso en cada uno. Viene así de la fuente; EMAEE no trae compromiso.

  Comando reproducible desde la raíz del repo, con las dependencias del README instaladas: agrupa las filas AC por `fecha_corte` en ese recorte y muestra iguales/total y la cantidad de filas con devengado mayor que compromiso, por corte y en total.

  ```sh
  .venv/bin/python -c "import duckdb; q = \"WITH ac AS (SELECT fecha_corte, CAST(compromiso AS DECIMAL(20,2)) AS c, CAST(devengado AS DECIMAL(20,2)) AS d FROM read_csv('data/processed/hecho_agregado.csv', all_varchar=true) WHERE tipo = 'AC' QUALIFY fecha_corte = max(fecha_corte) OVER (PARTITION BY ejercicio)) SELECT coalesce(fecha_corte, 'Últimos cortes'), count(*) FILTER (WHERE c = d), count(*), count(*) FILTER (WHERE d > c) FROM ac GROUP BY GROUPING SETS ((fecha_corte), ()) ORDER BY fecha_corte NULLS LAST\"; print('Corte | Iguales/total | Devengado > compromiso'); [print(f'{corte} | {iguales}/{total} | {mayores}') for corte, iguales, total, mayores in duckdb.sql(q).fetchall()]"
  ```

<a id="limites-de-las-observaciones"></a>

## Límites de las observaciones

Las reglas y su recálculo están en [Criterios de observaciones y marcas de dato](criterios-observaciones.md). `PD`, E1 y E2 se publican en Detalle.

- **Vigente negativo:** queda fuera de E1/E2 y no se marca como observación de ejecución. La regla se conserva aunque el CSV actual no tenga filas con `presupuesto_vigente < 0`.
- Si un programa tiene alguna partida sin vigente o sin devengado en el archivo oficial, no se evalúa por programa. Con estos archivos: 0 programas.
- **Cortes que no son de cierre (`mes ≠ 12`):** no se marcan E1 ni E2, incluido el corte de junio de 2026. La comparación es por programa, no por partida; `PD` sí admite cualquier mes.
- **Crédito original (E3):** `hecho_agregado.csv` no tiene esa columna. «Vigente vs original» queda como pedido de datos, no como criterio activo.
- **Publicidad:** solo hay `partida_principal`, no subpartidas; estos datos no permiten identificarla.
- **Finalidad y función:** se muestran tal como vienen en la fuente, sin completar ni inferir clasificaciones. «(en blanco)» significa que falta el código en el archivo oficial; no es un dato generado por nosotros.
- **Fuentes faltantes:** Cumplimiento y Prioridades necesitan datos nuevos (Ley 8803, Boletín Oficial); Municipio necesita una fuente nueva. Son pedidos de datos, no criterios activos ni gestiones formales de esta PR. Se mantienen los Pendientes del README.

### Pagado mayor que devengado

La marca de dato `PD` compara estrictamente por centavo el pagado y el devengado acumulados de la misma fila y corte, en cualquier mes. Ver la [regla y el texto literal del detalle](criterios-observaciones.md#pagado-mayor-que-devengado). Con estos archivos no se puede explicar la diferencia.

Nota acordada para el detalle de la UI, no para chips ni leyenda:

> En los archivos oficiales, el pagado acumulado de esta fila supera al devengado acumulado. En general se paga lo que ya se devengó, así que lo esperable es que el pagado sea igual o menor. La diferencia puede venir de cómo la fuente registra o corta los datos, y con estos archivos no la podemos explicar. Esto es una anomalía en los datos, no una acusación. Fuente: transparencia.cba.gov.ar, ejecuciones presupuestarias.

Con estos archivos, en las seis vistas publicadas hay 73 filas con pagado mayor que devengado; la mayor diferencia es de $ 0,13 y 34 filas difieren en $ 0,01.

## Pendientes
Ver README.
