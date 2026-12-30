# Guía para migrar a Astro

**Mirador Cívico Córdoba** · Proyecto ciudadano no oficial · Datos públicos de Córdoba.

Esta guía describe cómo pasar la web actual (HTML, CSS y JS planos en `web/`) a un sitio estático hecho con Astro, sin cambiar de dónde salen los datos. Es un plan: no cambia ningún comportamiento por sí sola. Cada paso del plan es un issue y una PR. Las decisiones ya tomadas están en [`DECISIONS.md`](DECISIONS.md) y esta guía las lee, no las copia.

Fuentes de los requisitos:

- **Producto y datos** (Cabildo, 09/12/2026): qué muestra el portal, qué se carga a mano y qué nunca.
- **UI** (Trazo, 09/12/2026): reglas de diseño, peso y accesibilidad.
- **Revisión del informe de reglas de Astro** (`crisesarmiento/research-lab`, repo privado, PR #44): los hallazgos 1 a 4, que esta guía resuelve.

## 1. Qué se decidió

- Un solo portal, un solo repo, con módulos: Gastos es el primero; después contrataciones municipales, más adelante pauta, tal vez centros vecinales, y un blog (D-004).
- Astro, sitio estático. Hoy se sirve desde GitHub Pages y tiene que poder pasar a Vercel sin reescribirse, así que nada puede depender solo de Pages. El modo servidor se usa únicamente cuando haga falta.
- El pipeline de datos sigue en Python y DuckDB.
- Los datos del Estado nunca se editan a mano, y los datos de prueba nunca aparecen como si fueran reales.
- Editor para personas que no programan: Decap CMS con cuentas de GitHub (D-003).
- Tope de JavaScript: hasta 30 KB por página.
- El sitio no es oficial. No se presenta como del Gobierno de Córdoba ni de la Municipalidad, y no usa marcas, colores ni lenguaje de ningún partido.

## 2. Arquitectura de destino

```
Fuentes oficiales (ZIP/XLSX, descarga manual)
        │  data/raw/            (no se versiona)
        ▼
Python: ingest-official  ──►  data/processed/  (DuckDB, Parquet, CSV, validacion.json)
        │
        ▼
Python: export del sitio  ──►  site/src/data/*.json y site/public/gastos/descargas/*.csv (ver §4)
        │
        ▼
Astro (astro build)       ──►  site/dist/   (HTML + CSS + CSV; JS mínimo)
        │
        ├──► GitHub Pages (hoy)
        └──► Vercel (portabilidad; mismo `dist`)

Texto editorial (blog, glosario, metodología…)  ──►  site/src/content/  ──►  Astro
        ▲
        └── Decap CMS en /admin  →  PR  →  revisión  →  merge
```

Estructura propuesta del repo (se confirma en el issue del paso 1):

| Carpeta | Contenido | Quién la escribe |
|---|---|---|
| `src/gastos_abiertos/`, `tests/` | Pipeline en Python y sus tests. El paquete sigue llamándose `gastos_abiertos`. | Código, con revisión |
| `data/raw/`, `data/processed/` | Entrada oficial y salida del pipeline. | El pipeline |
| `site/` | Proyecto Astro (se agrega en el paso 1). Mientras dura la migración, `web/` sigue publicado. | Código, con revisión |
| `site/src/data/` | **Datos generados por el pipeline.** Solo lectura para todo lo demás. | Solo el pipeline |
| `site/public/gastos/descargas/` | **CSV de Gastos generados por el pipeline.** Astro los copia tal cual a `dist/`. | Solo el pipeline |
| `site/src/content/` | **Texto editorial** (blog, glosario, metodología, preguntas frecuentes). | Editores, vía Decap |
| `.github/` | Workflows, CODEOWNERS. | Solo el dueño del repo |

En esta guía, `src/data/` es la carpeta de datos generados del sitio (`site/src/data/`).

Principios:

1. **Todo lo que se lee sin JavaScript viene en el HTML.** Las listas, las fichas, las marcas y los límites se generan en el build. Los filtros son enlaces o formularios hacia páginas ya generadas.
2. **Cero JavaScript por defecto.** Astro no envía JS si no se pide. Cualquier mejora con JS es una isla chica que entra en el tope de 30 KB.
3. **Los números se calculan en el pipeline**, y Astro los muestra. No se recalcula nada en el navegador. Desde 5c solo queda en el build el porcentaje de ejecución por fila (U9; ver §4, punto 5).
4. **Nada depende de un proveedor** (ver §10).

## 3. Plan de migración en pasos chicos

Cada fila es **un issue y una PR**. Se hacen en orden; ningún paso deja el sitio publicado roto. Hasta el paso 9 el sitio actual de `web/` sigue publicado, sin cambios.

| Paso | Qué entra | Cómo se verifica |
|---|---|---|
| 0 | Esta guía, D-003, D-004 y el renombre del repo en docs y README. | `rg -n gastos-abiertos-cba` solo da menciones históricas; tests existentes en verde. |
| 1 | Esqueleto Astro estático en `site/`, con `base` y `site` tomados de variables de entorno. Workflow de CI que hace `astro build`. No se publica. | El build corre en CI con Node en la versión que pida Astro (`engines`). |
| 2 | Layout común: kicker, aviso «Sitio no oficial. Datos de fuentes públicas oficiales.», cabecera, pie, enlace «Ir al contenido», estilos base (sistema tipográfico, sin fuentes descargadas), `forced-colors`, `prefers-reduced-motion`. | Chequeo de accesibilidad y de peso (paso 6) sobre la página vacía. |
| 3 | Contratos de datos: esquemas Zod en `site/src/content.config.ts` para `site/src/data/`. Exigen fuente (archivo, fila, página oficial), fecha de verificación y fórmula si el valor es un cálculo. Chequeo de CI que bloquea CUIT 20/23/24/27 y cualquier campo de persona. | Un archivo sin fuente o con CUIT de persona hace fallar el build. |
| 4 | Export del pipeline hacia `site/src/data/*.json` (nuevo comando; `export_web` queda hasta el paso 9). Montos en centavos enteros, fechas ISO como texto. | Test en Python que compara el export contra el recálculo independiente; test con `TZ=America/Argentina/Cordoba`. |
| 5a | Gastos en Astro: página por ejercicio y vista, con listas y fichas en HTML. | Los conteos y totales coinciden con `web/` (ver §12). |
| 5b | Gastos: marcas `PD`, E1 y E2 con su cálculo, fuente y nota de anomalía en su propia línea. | Mismos textos literales que los chequeos de `tests/web/marcas.check.mjs`. |
| 5c | Gastos: CSV por tabla y enlace permanente por caso e indicador. | Los CSV no cuentan en el tope de peso; los enlaces devuelven 200. |
| 6 | Presupuesto de peso y chequeos en CI: HTML+CSS ≤ 100 KB y JS ≤ 30 KB por página; sin fuentes descargadas ni scripts de terceros; muestra legible con JS apagado, WCAG 2.1 AA con axe, U5–U7 y 360 px. | Job `presupuesto y accesibilidad` y artefacto `reportes-astro`; ver §9. |
| 7 | Chequeo «doc = código» en CI. | Ver §11. |
| 8 | Seis páginas fijas: metodología, límites de Gastos y de Empresas públicas, glosario único, cómo reportar errores y correcciones. Gastos conserva los límites de §4. | Cada cifra del sitio enlaza a su indicador del glosario: 15 de Gastos y 16 de Empresas públicas. |
| 9 | Cambio de publicación: Pages despliega `site/dist` en lugar de `web/`, y se retira `web/` junto con `export_web`. | La URL de Pages responde; los enlaces de las marcas devuelven 200. |
| 10 | Decap CMS: `/admin`, configuración, Worker de OAuth, chequeo de ramas `cms/*`, CODEOWNERS. Requiere cambios de configuración de GitHub que Cristian aprueba antes. | Ver §7. |
| 11 | Blog «Análisis» como colección editorial separada. El texto sigue las mismas reglas del sitio: neutral, sin marcas de partido, sin datos personales, y con «Esto es una anomalía en los datos, no una acusación.» cuando habla de anomalías. | Cada cifra del blog enlaza a su indicador. |
| 12 | Módulo de contrataciones municipales. Tiene su propio plan y sus propios issues. | Fuera del alcance de esta guía. |
| 13 | Prueba de portabilidad: build en una vista previa de Vercel con `base` en `/`. | Ver §10. |

La analítica no está en el plan. Si alguna vez se decide, tiene que ser sin cookies y sin rastreo, y entra con su propio issue.

En el paso 8, los textos viven en `site/src/content/`, validados con Zod y
editados por PR. Las cifras variables se insertan en el build desde el export
de Gastos o `epec.json`; una corrección de EPEC se hace en ese archivo de
datos. El registro público vive en `site/src/correcciones.json`, fuera del
CMS, y arranca vacío. El reporte se abre en GitHub con la plantilla de §13.

## 4. Flujo de datos: Python y DuckDB → archivos generados → Astro

1. **Entrada.** Los ZIP oficiales se bajan a mano a `data/raw/zips/`. No se versionan.
2. **Pipeline.** `ingest-official` arma `data/processed/` (DuckDB, Parquet y CSV). Es el comando que ya existe.
3. **Export.** Un comando nuevo escribe `site/src/data/*.json` desde DuckDB. Reglas:
   - **Centavos en el export.** Los archivos que lee Astro llevan los montos en centavos enteros, como hace hoy `export_web` (`unidad_monto: "centavos"`); el formato `$ 1.234.567,89` se aplica solo al mostrar.
   - **La base sigue en `DECIMAL(18,2)`.** El esquema actual de DuckDB, en `docs/schema.sql` y en `src/gastos_abiertos/ingest.py`, guarda los montos como `DECIMAL(18,2)`, y el código lee y suma con `Decimal`. No se cambia. Pasar la base a centavos enteros, si alguna vez conviene, es un paso y un issue propios, con su propia decisión.
   - Fechas válidas del calendario como texto ISO `AAAA-MM-DD` (`2026-12-09`), nunca como `Date`: un `new Date('2026-01-01')` se interpreta en UTC y en Córdoba (UTC-3) se ve el día anterior.
   - Cada valor lleva su fuente: archivo, fila y página oficial, más la fecha de verificación. Si es un cálculo, lleva la fórmula.
   - No se escribe ningún campo de persona ni CUIT de persona física.
   - Para las marcas de Gastos (paso 5b), el mismo comando genera `gastos-marcas.json`. La regla, el cálculo, el corte y las referencias a todas las filas del programa o a la fila marcada salen del pipeline. El umbral de ejecución se publica en `umbral_e2`; Astro asocia por clave y muestra los valores ya exportados.
   - En el paso 5c, DuckDB calcula los seis totales de `gastos-totales.json` por tipo y ejercicio en la vista del último corte: ignora nulos y mantiene el total nulo si no se informó ningún monto. Astro muestra «Sin dato» en ese caso. El mismo export genera los CSV versionados de filas, marcas, totales e indicador; ver el [formato y las rutas en el README](../README.md#compilar-el-sitio-astro).
4. **Contrato.** Astro lee esos archivos con colecciones de contenido y un esquema Zod. El build falla si falta una fuente, una fecha o la fórmula de un cálculo, o si el formato del dato no cumple el contrato. También rechaza campos de persona y CUIT de prefijos 20, 23, 24 y 27 con o sin guiones. La única excepción al patrón numérico es un entero seguro en un campo monetario explícito del contrato; no se aplica a CUIT escritos como texto, claves de persona ni a otros campos numéricos. El [README](../README.md#compilar-el-sitio-astro) describe los campos y cómo probar el contrato.
5. **Build.** Astro genera las vistas, las fichas y el indicador y muestra los totales del export. Las fichas no suman montos por entidad. `site/tests/gastos.test.mjs` compara los totales exportados y el HTML con `web/data/gastos.json`; `test_totales_contra_sql_de_la_vista` los contrasta con `v_agregado_ultimo_corte`.
   - **Única excepción de 5a que queda:** el porcentaje U9 por fila. Es una derivación de presentación con los dos montos ya exportados: devengado / vigente, truncado a 1 decimal con enteros exactos. No es una agregación ni un indicador nuevo; si falta un monto o el vigente es cero, no se muestra porcentaje. Las marcas y las comparaciones entre cortes se calculan en el pipeline.
   - **Programas.** En AC 2026 hay 321 fichas `(jurisdicción, programa)` frente a 317 textos distintos. Desde 5c, la URL usa el código de jurisdicción y el prefijo de tres dígitos de programa, no el texto del nombre. Si falta un código identificable, la alternativa es `slug-` más ocho dígitos hexadecimales del SHA-256 de la pareja `(jurisdicción, texto de programa)`. En esa alternativa un cambio en el texto cambia la URL; si dos fichas de una misma vista resolvieran al mismo slug, el build falla.
6. **Actualizar datos.** Se corre el pipeline y el cambio llega como PR, con el diff de filas y de totales por año y los casos que entran y salen. Lo revisa el dueño de producto y lo aprueba Cristian.
7. **Correcciones.** Si un número está mal, se corrige el pipeline o la fuente, nunca el número. Cada corrección queda en un changelog público con la fecha.

**Límites del dato de Gastos que la migración tiene que conservar.** Son los que hoy están en [`desvios.md`](desvios.md), en [`criterios-observaciones.md`](criterios-observaciones.md) y en el README, y pasan a la página de límites del módulo (paso 8):

- **Los acumulados no se suman entre cortes.** Se usa el último corte por tipo y ejercicio (vista `v_agregado_ultimo_corte`).
- **Los valores son nominales**, en pesos corrientes. Por ahora el sitio no ajusta por inflación.
- **Acumulados que bajan entre cortes:** se conserva el conteo histórico de **96 de 16 202 pares** al comparar devengados redondeados al peso. El export también reporta **97** bajas al centavo y **3** pares a los que les falta el devengado en uno de los dos cortes (ver [`desvios.md`](desvios.md)). Se reporta, no se corrige ni se oculta.
- **Por ahora el sitio no suma ni compara ejercicios.** Para comparar años hacen falta cortes del mismo mes en los dos ejercicios, montos ajustados por inflación con un índice oficial y programas que se puedan identificar en los dos años. Esas condiciones todavía no están incorporadas.

Solo el pipeline escribe en `site/src/data/` y `site/public/gastos/descargas/`; nunca se editan a mano ni con el CMS.

## 5. Datos de prueba

Los datos de prueba viven solo en `tests/` y `site/tests/`, en fixtures marcados. Las pruebas de Astro copian los fixtures a un sitio temporal, nunca al `site/src/data/` del repo. Los datos a usar en el sitio deben tener fuentes reales: el esquema valida que haya una referencia con el formato esperado, no que la fuente sea oficial.

## 6. Qué se carga a mano y qué no

| Se carga a mano (colecciones del CMS) | Nunca se toca a mano (sale del pipeline) |
|---|---|
| Blog «Análisis» | Montos y conteos |
| Glosario de indicadores (texto de la definición) | Resultados de las reglas y marcas |
| Metodología y página de límites (texto editorial) | Links de fuente y fechas de verificación |
| Preguntas frecuentes | La nota de anomalía y el filtro de privacidad |

Los umbrales y los números que aparecen dentro de un texto editorial (por ejemplo en una página de límites) se inyectan desde los archivos generados, no se escriben a mano. Así el texto no puede desviarse del código.

**Aviso de personas humanas (requisito).** Hoy `web/app.js` y `web/index.html` no lo tienen. Al migrar a Astro tiene que aparecer; es propio del módulo de Contrataciones, que hoy no existe. Texto de Cabildo:

- **Al final del explorador**, para el año elegido: «Se excluyen <n> filas de personas humanas o sin clasificar, por $ <monto>. No se muestran nombres.»
- **En «Datos y límites»**, una tabla por año con lo excluido.
- **No aparece en las fichas.**
- Los números `<n>` y `$ <monto>` salen del pipeline; nunca se escriben a mano.

## 7. Decap CMS (D-003)

- **Versión.** Decap CMS 3.x, con la versión exacta fijada en el repo. Al 09/12/2026 la última es la 3.19.0.
- **Dónde vive.** Una página estática `/admin` dentro del mismo sitio, con su `config.yml`. El JS del CMS se carga solo en `/admin` y no cuenta para el tope de las páginas públicas.
- **Cuentas.** Cada editor entra con su propia cuenta de GitHub, con identidad real. Son un editor y un revisor, y Cristian aprueba la publicación.
- **Flujo editorial.** `publish_mode: editorial_workflow`. Cada borrador abre una PR en una rama `cms/<colección>/<nombre>`, pasa por los estados Borrador, En revisión y Listo, y se publica solo al mergear. El CMS nunca publica por sí solo.
- **Ingreso.** Un Worker de OAuth chico hace el intercambio con GitHub. El `client_id` y el secreto de la app de GitHub viven como secretos del Worker, nunca en el repo. El sitio público no depende del Worker: si cae, solo se corta la edición.
- **Configuración de referencia** (los valores entre `<>` se completan en el paso 10):

```yaml
backend:
  name: github
  repo: crisesarmiento/mirador-civico-cba
  branch: main
  base_url: <URL del Worker de OAuth>
publish_mode: editorial_workflow
media_folder: site/public/uploads
public_folder: /uploads
collections:
  - name: analisis        # blog «Análisis»
    folder: site/src/content/analisis
  - name: glosario
    folder: site/src/content/glosario
  - name: metodologia
    folder: site/src/content/metodologia
  - name: preguntas
    folder: site/src/content/preguntas
```

- **Colecciones permitidas.** Solo carpetas de `site/src/content/`. **Nunca `src/data/`, `data/`, `.github/`, scripts ni tests.** Las piezas que citan una cifra llevan `fuente` y `fecha` como campos obligatorios en su esquema.
- **Si hace falta cambiar de CMS.** Existe un plan B con el mismo flujo de PR; esta guía solo lo registra y no lo evalúa.

### Permisos (riesgo conocido)

Decap con GitHub necesita que el editor tenga permiso de escritura sobre el repo, y ese permiso alcanza a todo el repo: un editor podría, en su rama, tocar un workflow o el chequeo de CUIT. Tampoco hay borradores privados: con Pages gratis el repo es público y cada borrador es una PR pública antes de publicarse. Controles:

1. **CODEOWNERS** (se crea en el paso 10). Propuesta:

   ```
   *                    @crisesarmiento
   /.github/            @crisesarmiento
   /site/src/data/      @crisesarmiento
   /src/                @crisesarmiento
   /tests/              @crisesarmiento
   /site/src/content/   @crisesarmiento <usuario del revisor>
   ```

   El usuario del revisor se completa cuando exista.
2. **Revisión obligatoria de dueños de código** en el ruleset de GitHub. Es un cambio de configuración de GitHub: se propone aparte, con diff y rollback, y no se aplica sin el OK de Cristian.
3. **Chequeo de ramas `cms/*`** en CI: si una PR de una rama `cms/*` toca algo fuera de `site/src/content/` y `site/public/uploads/`, falla.
4. **Aviso a los editores:** los borradores son públicos hasta que se mergean. No se escribe nada que no deba verse.
5. **Worker.** Solo acepta el origen del sitio y solo pide el permiso mínimo de GitHub que el CMS necesite.

**El CMS no se enciende hasta que el ruleset exija revisión de dueños de código.** Hoy nada obliga a que solo Cristian apruebe la publicación: cualquiera con permiso de escritura puede mergear, Pages publica en cada push a `main` y no hay CODEOWNERS. Los controles de esta lista se hacen en el paso 10, con el OK de Cristian, y mientras no estén, `/admin` no se publica.

## 8. Cómo se cubren los hallazgos 1 a 4 de la revisión de `crisesarmiento/research-lab` #44 (repo privado)

| Hallazgo | Qué decía | Cómo lo cubre esta guía |
|---|---|---|
| 1 | Faltaban reglas para 8 requisitos del portal. | Las ocho reglas están en la tabla de abajo, con su sección. |
| 2 | La isla de React (65 KB gzip, 56,7 KB con brotli) no entra en el tope de 30 KB. | **No hay islas de React.** Una isla solo se acepta si es de peso comprobado y entra en el tope; hoy no hay ninguna prevista (§9). |
| 3 | El CMS apuntaba a la carpeta de datos del pipeline. | Las colecciones del CMS van solo sobre `site/src/content/`; `site/src/data/` es solo del pipeline y los esquemas exigen fuente y fecha (§4, §6, §7). |
| 4 | Faltaba el riesgo de permisos de los editores. | CODEOWNERS, revisión de dueños de código, chequeo de ramas `cms/*`, aviso de borradores públicos y Worker de mínimo permiso (§7). |

Las 8 reglas del hallazgo 1:

| Regla | Dónde |
|---|---|
| Fuente y fecha de verificación por cifra (esquema Zod) | §4, paso 3 |
| WCAG 2.1 AA y diseño primero para celular | §9 |
| Presupuesto HTML+CSS ≤ 100 KB y JS ≤ 30 KB, con medición definida | §9 |
| CSV por tabla y enlace permanente por caso, fuera del presupuesto | Paso 5c, §9 |
| Formato es-AR, montos en centavos y fechas dd/mm/aaaa | §4, §9 |
| Analítica sin cookies y sin rastreo | §1, §9 |
| Privacidad en CI (bloquear CUIT 20/23/24/27) | §4, paso 3 |
| Doc = código en CI y chequeo con JS apagado | §9, §11 |

## 9. Peso, JavaScript, accesibilidad y formato

**Tope por página:** HTML + CSS **≤ 102.400 B** (100 KB) y JavaScript **≤ 30.720 B** (30 KB), con **`1 KB = 1024 B`**. JavaScript solo para mejoras: por encima de 0 B se emite un aviso informativo, no un fallo mientras esté dentro del tope.

**Cómo se mide:** `site/scripts/check-budget.mjs` recorre todos los `.html` de `site/dist/`, comprime cada componente con **gzip nivel 6** y suma los bytes por página:

- **HTML + CSS:** el HTML sin el contenido de los bloques `<style>`, más cada bloque de CSS inline y cada hoja de estilos enlazada o importada con `@import`. Cada archivo CSS se cuenta una sola vez por página.
- **JS:** cada archivo de script enlazado y cada bloque `<script>` inline ejecutable; no cuenta JSON-LD ni otros datos como JS. El JS inline sigue siendo parte del HTML transferido.
- No se suman las descargas `.csv` ni las cargas de las URI `data:`.

El chequeo falla si se excede un tope, falta un recurso local referenciado con `<link href>` o `<script src>`, hay fuentes descargadas o se enlazan scripts de terceros. Verifica que existan los íconos y las precargas locales, pero no suma su peso solo por ese enlace. Se usan fuentes del sistema. Las tablas largas se paginan.

**Gráficos.** Solo si suman, siempre con tabla alternativa, y nunca en la primera pantalla.

**Accesibilidad automática en CI.** `tests/site/accessibility.check.mjs` abre una muestra del build en Chromium: inicio, índice de Gastos, ejercicio, vista, ficha de jurisdicción, fichas de programa con y sin marca (la primera con la nota literal de anomalía), indicador de acumulados, ficha EPEC y las seis páginas fijas del paso 8. Las redirecciones `meta refresh` se registran y no se evalúan como páginas de contenido. Comprueba:

- `axe` WCAG 2.1 AA (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`), incluido el contraste de texto (≥ 4,5:1 para texto normal).
- U5: objetivos táctiles ≥ 44 × 44 px; se exceptúan los enlaces inline en texto corrido y los elementos visualmente ocultos.
- U6: cuerpo de 16 px y texto visible de al menos 14 px.
- U7: un solo `h1`, landmarks básicos y enlace «Ir al contenido» con destino existente.
- Viewport de 360 × 800 px sin desborde horizontal; con JS apagado siguen visibles el `h1` y el contenido principal (cifras, tablas o listas según la página).

El job `presupuesto y accesibilidad` corre después de `astro build` y guarda ambos JSON en `reportes-astro` por 14 días, incluso si un chequeo falla.

**Revisión manual.** Pasar `axe` no certifica WCAG. Quedan para revisión manual el contraste de bordes de controles y chips ≥ 3:1, `forced-colors`, foco visible de 3 px, jerarquía de títulos y `prefers-reduced-motion`. La revisión manual de `web/` sigue en [#4](https://github.com/crisesarmiento/mirador-civico-cba/issues/4). La prueba con red lenta (U10) queda fuera de CI por no ser determinista; el presupuesto, las fuentes del sistema y la ausencia de scripts de terceros limitan el peso, pero no reemplazan esa prueba.

**Formato es-AR.** `$ 1.234.567,89` (punto de miles, coma decimal, espacio después de `$`), cálculos en centavos, fechas `dd/mm/aaaa`, porcentajes con 1 decimal, misma unidad dentro de una vista y `white-space: nowrap` en los números. No se suman años sin aviso. Un test usa `TZ=America/Argentina/Cordoba`.

**Sin rastreo.** Sin publicidad ni cookies. No se cargan scripts de terceros.

## 10. Portabilidad: de GitHub Pages a Vercel

- **Salida estática.** `astro build` produce `site/dist`, que sirve cualquier hosting estático. No hace falta ningún adaptador mientras no haya modo servidor.
- **`base` y `site` por variable de entorno.** En Pages el sitio vive en `/mirador-civico-cba/`; en Vercel, en `/`. Todos los enlaces se arman con el `base` configurado; no se escriben rutas absolutas desde la raíz.
- **Sin funciones propias de un proveedor.** No se usan funciones, edge, KV ni redirecciones que existan solo en un proveedor. Las redirecciones son páginas de Astro con `meta refresh`.
- **Modo servidor solo si hace falta.** Si algún día se necesita, el adaptador de referencia es `@astrojs/node`, que corre en cualquier lado. No se usa un adaptador de un proveedor.
- **Cabeceras.** Pages no permite configurar cabeceras (CSP, caché). Lo que haga falta de seguridad va en la página (`<meta>`); las cabeceras de Vercel son un extra opcional, nunca un requisito.
- **Dirección vieja.** La dirección anterior de Pages, `https://crisesarmiento.github.io/gastos-abiertos-cba/`, **da 404** (verificado el 09/12/2026). No redirige a `https://crisesarmiento.github.io/mirador-civico-cba/`, así que los enlaces ya compartidos con la dirección vieja están rotos. Hay que actualizarlos a la dirección nueva; una página mínima en la ruta vieja solo sería posible si algún día GitHub la permite.
- **Prueba.** El paso 13 compila en una vista previa de Vercel con `base` en `/` y compara las páginas.

## 11. «Doc = código» en CI

`scripts/check_doc_code.py` compara lo que dicen los docs y el README con el código. Corre en cada PR a `main` y en cada push a `main`:

1. Los nombres y las URLs del repo y de Pages (`mirador-civico-cba`, `https://github.com/crisesarmiento/mirador-civico-cba`, `https://crisesarmiento.github.io/mirador-civico-cba/`) son los mismos en `README.md`, `docs/`, `pyproject.toml`, `src/` y `web/`/`site/`. Se permiten solo las menciones históricas del nombre anterior (`DECISIONS.md`, `README.md`, `docs/etapa1.md`, `docs/plan-recoleccion.md` y `docs/guia-astro.md`, que tiene dos: la tabla del paso 0 y §10).
2. Los conteos de `pytest`, acumulados, marcas y descargas coinciden con los resultados y los datos generados; si se documenta el tamaño del build en páginas o archivos, se verifica contra `site/dist`.
3. Los chips, la nota de anomalía y el umbral coinciden con `docs/criterios-observaciones.md`. Con el build se verifican también los chips y la nota en el HTML que muestra marcas.
4. El aviso «Sitio no oficial. Datos de fuentes públicas oficiales.» y el kicker «Proyecto ciudadano no oficial · Datos públicos de Córdoba» aparecen en todas las páginas HTML, excepto las redirecciones `meta refresh`, que se listan en la salida.

Desde la raíz, `.venv/bin/python scripts/check_doc_code.py --pytest-log pytest.log` verifica las fuentes usando el resumen de `pytest`; sin el log, recolecta los tests sin ejecutarlos. Después de compilar Astro, `.venv/bin/python scripts/check_doc_code.py --dist site/dist` agrega la verificación del HTML. En CI se usa el log del job `pytest` y el mismo build que revisa el job `presupuesto y accesibilidad`.

El chequeo automático ya corre en CI; la tabla «doc = código» en la PR puede seguir como resumen.

## 12. Cobertura de requisitos

Cada requisito, con el paso del plan y la sección que lo cubre.

**Producto y datos**

| # | Requisito | Dónde |
|---|---|---|
| P1 | «Sitio no oficial. Datos de fuentes públicas oficiales.» en todas las páginas | Paso 2, §11 |
| P2 | Cada cifra con fuente (archivo, fila, página oficial), fecha de verificación y fórmula si es un cálculo | §4, paso 3 |
| P3 | Cada anomalía con su cálculo, su fuente y la nota en su propia línea | Paso 5b |
| P4 | Una página de límites del dato por módulo. Gastos conserva sus límites actuales (acumulados que no se suman entre cortes, valores nominales, 96 de 16 202 pares) | Paso 8, §4, §6 |
| P5 | Formato es-AR, cálculos en centavos, fechas dd/mm/aaaa y sin sumar años sin aviso | §4, §9 |
| P6 | CSV por tabla y enlace permanente por caso e indicador | Paso 5c |
| P7 | Tablas y cifras centrales sin JavaScript | §2, §9 |
| P8 | WCAG 2.1 AA y diseño primero para celular | §9 |
| P9 | Sin rastreo ni publicidad; analítica, si existe, sin cookies | §1, §9 |
| P10 | Hosting portable, sin funciones de un proveedor | §10 |
| P11 | Neutralidad: sin marcas, colores ni lenguaje de partido | §1, paso 2 |
| P12 | Páginas de metodología y de cómo reportar errores | Paso 8 |
| P13 | Glosario único de indicadores | Paso 8, §6 |
| P14 | Doc = código chequeado en CI | §11, paso 7 |
| P15 | Roles: editor, revisor y Cristian como único que aprueba la publicación | §7 |
| P16 | Qué se carga a mano y qué sale siempre del pipeline | §6 |
| P17 | Los datos se actualizan por PR con el diff de filas y totales por año | §4 |
| P18 | Correcciones: se corrige el pipeline o la fuente, con changelog público con fecha | §4, paso 8 |
| P19 | El panel nunca publica solo | §7 |
| P20 | Blog separado, con la etiqueta «Análisis», y cada cifra enlaza a su indicador. El texto es neutral, sin marcas de partido ni datos personales, y usa «Esto es una anomalía en los datos, no una acusación.» cuando habla de anomalías | Paso 11 |
| P21 | Privacidad: sin datos de personas físicas; CI que bloquea CUIT 20/23/24/27 | §4, paso 3 |
| P22 | Indicadores con definición neutra, fórmula y fuente; sin adjetivos valorativos | §6, §9, paso 8 |
| P23 | Aviso de personas humanas al final del explorador (para el año elegido) y en «Datos y límites», nunca en las fichas; hoy el sitio no lo tiene | §6, paso 12 |

**UI**

| # | Requisito | Dónde |
|---|---|---|
| U1 | HTML+CSS ≤ 100 KB y JS ≤ 30 KB por página; sin fuentes descargadas | §9, paso 6 |
| U2 | Sin JS se lee todo; los filtros son enlaces o formularios hacia páginas ya generadas | §2, §9 |
| U3 | Gráficos solo si suman, con tabla alternativa y no en la primera pantalla | §9 |
| U4 | Contraste de texto ≥ 4,5:1 y de bordes ≥ 3:1; `forced-colors` | §9, paso 2 |
| U5 | Objetivos táctiles ≥ 44 × 44 px | §9 |
| U6 | Cuerpo de 16 px; nada por debajo de 14 px | §9 |
| U7 | Estructura: un `h1`, landmarks, «Ir al contenido», foco de 3 px | §9, paso 2 |
| U8 | Respetar `prefers-reduced-motion` | §9, paso 2 |
| U9 | Montos es-AR, misma unidad por vista, `nowrap`, porcentajes con 1 decimal | §9 |
| U10 | Probar en 360 px y con red lenta | §9, paso 6 |
| U11 | Kicker del portal y de cada módulo, y nota de anomalía en la home y en cada caso marcado | Paso 2, paso 5b |
| U12 | Tarjetas en el celular en vez de tablas anchas; estado en la URL | Paso 5a |

**Hallazgos de la revisión de `crisesarmiento/research-lab` #44 (repo privado)**

| # | Dónde |
|---|---|
| 1 | §8 (las 8 reglas, una por una) |
| 2 | §8, §9 |
| 3 | §6, §7, §8 |
| 4 | §7, §8 |

## 13. Lo que queda abierto

- Dónde se aloja el Worker de OAuth y quién crea la app de GitHub: lo define el issue del paso 10, con el OK de Cristian. No implica compras.
- Usuario de GitHub del revisor para CODEOWNERS: se completa cuando exista.

Resuelto en el paso 8: la cola de reportes de errores son los issues públicos
de GitHub con la [plantilla de reporte](https://github.com/crisesarmiento/mirador-civico-cba/issues/new?template=reporte-error.yml).
No es una colección del CMS.
