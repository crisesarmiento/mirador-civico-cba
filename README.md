# mirador-civico-cba
**Mirador Cívico Córdoba** · Proyecto ciudadano no oficial · Datos públicos de Córdoba. Es un solo portal con módulos; Gastos es el primero. Este repo se llamaba `gastos-abiertos-cba` hasta el 09/12/2026 (ver [D-004](docs/DECISIONS.md)). El plan para migrar a Astro está en [`docs/guia-astro.md`](docs/guia-astro.md).

Scraper respetuoso y visualización estática de los gastos públicos de la Provincia de Córdoba. Inspirado en https://bsaenz.shinyapps.io/pauta-cordoba/ (pauta publicitaria), pero para todos los gastos. Proyecto cívico no oficial; la web está publicada en GitHub Pages (ver "Web publicada").

**Estado: v1 completa (Etapa 4), web publicada en GitHub Pages.** ZIPs oficiales ingeridos (2024–jun 2026) desde descarga manual; la API no se usa (decisión del 2026-11-16).

## Fuentes
- A) ZIPs oficiales de ejecución presupuestaria: https://transparencia.cba.gov.ar/ejecuciones-presupuestarias/ (Administración Central y EMAEE; acumulados, sin objeto 3090000, CUIT, comprobante ni proveedor).
- B) API JSON `jurisdiccionesApi.php` (microdato/comprobantes). robots.txt: Crawl-delay 10 y Disallow `/wp-content/themes/`, y el sitio dio 403. **No se usa desde el 2026-11-16**: la v1 trabaja solo con los ZIP oficiales.
- Relevo verificado el 2026-11-16. Si algo no coincide, se prioriza lo verificado y se anota acá.

## Límites
La v1 no tiene CUIT, proveedor, razón social ni comprobantes: los ZIP oficiales no los traen, y no se adivinan ni se usan padrones externos. Los ZIP son acumulados: no se suman cortes. Excluyen partidas 20 (y 21 en AC). Fuera de v1: transferencias a municipios y ejecución por ubicación geográfica. Opcional luego: filtro 3090000 y ajuste por inflación.

## Correr
`uv venv && uv pip install -r requirements.txt && python -m pytest` · CLI: `inventory`, `download-official`, `ingest-official`, `crawl-api` (existe en el CLI pero **no se usa**: no está implementado y la API no se usa desde el 2026-11-16).

## Docs
`docs/schema.sql`, `docs/validacion.md`, `docs/plan-recoleccion.md`, [`docs/guia-astro.md`](docs/guia-astro.md).

Criterios de observaciones y marcas de dato: [`docs/criterios-observaciones.md`](docs/criterios-observaciones.md). Casos no marcados y pedidos de datos: [límites de las observaciones](docs/desvios.md#limites-de-las-observaciones).

Registro de decisiones del proyecto: [`docs/DECISIONS.md`](docs/DECISIONS.md).

## Atribución
Datos: Portal de Transparencia de la Provincia de Córdoba (transparencia.cba.gov.ar).

## Web (Etapa 3)
`PYTHONPATH=src python -m gastos_abiertos.export_web` genera `web/data/*.json` desde DuckDB; luego `python3 -m http.server -d web 8000` y abrir http://localhost:8000/. HTML/CSS/JS plano, sin CDN. v1 usa solo ZIP oficiales: sin CUIT, proveedor ni comprobantes (decisión del 2026-11-16: sin API).

## Web publicada
URL: https://crisesarmiento.github.io/mirador-civico-cba/

Se despliega sola con el workflow `.github/workflows/pages.yml` cada vez que se pushea a `main` un cambio en `web/` (o a mano con "Run workflow"). Sirve la carpeta `web/` tal cual; no hay build ni scripts externos.

Para actualizar los datos: `ingest-official` → `export_web` → commit de `web/data/` en una PR; al mergearla se vuelve a desplegar.

## Compilar el sitio Astro

Usá Node 24 como en CI (Astro requiere Node `>=22.23.4`). Desde la raíz del repo:

```bash
cd site
npm ci
TZ=America/Argentina/Cordoba npm run build
npm test
```

El build estático genera `site/dist/`. Si necesitás configurarlo para un subdirectorio o un dominio, corré por ejemplo `BASE_PATH=/mirador-civico-cba/ SITE_URL=https://example.org npm run build`. Sin esas variables, `base` es `/` y `site` queda sin configurar.

Para correr los chequeos del paso 6 después del build, volvé a la raíz del repo:

```bash
TZ=America/Argentina/Cordoba BUDGET_REPORT=reports/astro-budget.json node site/scripts/check-budget.mjs
npm ci --prefix tests/site
CHROMIUM_PATH=/usr/bin/chromium SITE_A11Y_REPORT=reports/astro-a11y.json node tests/site/accessibility.check.mjs
```

Si compilaste para un subdirectorio, pasá el mismo `BASE_PATH` a ambos scripts. `CHROMIUM_PATH` permite indicar otro ejecutable de Chromium.

La página de inicio usa el layout común con cabecera, pie, enlace «Ir al contenido», la bajada «Proyecto ciudadano no oficial · Datos públicos de Córdoba» y el aviso «Sitio no oficial. Datos de fuentes públicas oficiales.».

El contrato Zod de [`site/src/content.config.ts`](site/src/content.config.ts) valida la colección `datos`, leída de los JSON de `site/src/data/`. Cada archivo contiene un registro o una lista de registros. El registro genérico, las filas de Gastos y la metadata de acumulados exigen:

- `fecha` y `fechaVerificacion`: fechas de calendario válidas en texto `AAAA-MM-DD`, como `2026-12-09`; no `Date` ni fechas con hora.
- `fuente`: `archivo` no vacío, `fila` como entero positivo seguro y `paginaOficial` como URL HTTP(S) de la página oficial.
- `esCalculo`: booleano. Si es `true`, exige `formula`. Cuando está presente, `formula` debe ser texto no vacío. Los campos ajenos al esquema se rechazan.

El registro genérico del paso 3 exige `montoCentavos` como entero seguro de JavaScript. `gastos.json` usa un registro por fila, con las dimensiones de Gastos, `unidad_monto: "centavos"` y cuatro campos monetarios obligatorios (`presupuestoVigenteCentavos`, `compromisoCentavos`, `devengadoCentavos`, `pagadoCentavos`). Cada uno es un entero seguro en centavos o `null` si falta el monto original; `null` no equivale a cero. El export falla si un monto no cabe en el rango entero seguro, en lugar de redondearlo. `gastos-meta.json` ubica el indicador de bajas del devengado en su contexto: todos los cortes, fórmula del conteo y valores nominales en pesos corrientes, sin ajuste por inflación.

`gastos-marcas.json` (paso 5b, [#49](https://github.com/crisesarmiento/mirador-civico-cba/issues/49)) contiene `indicador: "marcas-gastos"`, `umbral_e2` y la lista `marcas` (puede estar vacía). Cada marca exige `id`, `alcance`, `clave`, `calculo` sin la nota, `corte`, `fechaVerificacion`, `formula` y `fuente`. La fuente cita los `corrida_id` en `archivo`, las líneas del CSV procesado en `filas` y la `paginaOficial`; para una marca de programa se publica además `filasPrograma`. El pipeline en Python calcula todas las marcas con las [reglas y claves documentadas](docs/criterios-observaciones.md); Astro solo asocia por clave y muestra el cálculo y su procedencia.

El build rechaza los CUIT de persona física de prefijos **20, 23, 24 y 27**, con o sin guiones. También rechaza los campos incluidos en la [lista de privacidad](site/src/lib/privacidad.ts), como `nombre`, `apellido`, `dni`, `persona` y `titular`, y variantes como `nombreCompleto`. Los prefijos 30, 33 y 34 no se bloquean por prefijo. Solo se exceptúan del patrón CUIT los números enteros seguros en los campos monetarios enumerados en `CAMPOS_MONETARIOS`, en la raíz de cada registro de `datos`. No se exceptúan textos, claves ni campos numéricos no monetarios. El chequeo no certifica que una fuente sea oficial ni que un archivo esté libre de otros datos personales.

Para regenerar los JSON y CSV de Gastos, desde la raíz del repo y con las dependencias de Python instaladas:

```bash
.venv/bin/python scripts/build_db_from_processed.py
PYTHONPATH=src .venv/bin/python -m gastos_abiertos.export_site
```

No requiere los ZIP ni acceso a la red. `site/src/data/` y `site/public/gastos/descargas/` contienen solo la salida real del pipeline; no se editan a mano. `npm test` ejecuta builds aislados con fixtures marcados como de prueba, sin escribir en esas carpetas del repo.

El export comprueba que DuckDB y `data/processed/hecho_agregado.csv` coincidan. En cada fila, `fuente.archivo` es el `corrida_id` (identifica el ZIP y el XLSX) y `fuente.fila` es la línea del CSV procesado, con el encabezado en la línea 1: **no** es la fila del XLSX. En la metadata, `fuente` refiere al CSV completo (la línea 2 es el comienzo de los datos) y `fecha` indica el último corte de ese histórico. La `fechaVerificacion` por defecto es la del relevo documentado en [Fuentes](#fuentes), `2026-11-16`; para cortes posteriores al `2026-06-30` hay que indicar una nueva fecha documentada con `--fecha-verificacion AAAA-MM-DD`.

La ficha EPEC del módulo **Empresas públicas** se genera en
`/empresas-publicas/epec/` ([#40](https://github.com/crisesarmiento/mirador-civico-cba/issues/40), D-006).
Usa datos del módulo fuera de `site/src/data/`, con su propio contrato de
fuentes, verificación y privacidad. Después de `npm run build`, `npm test`
también contrasta el HTML generado con esos datos y con las cifras del issue.
La ficha no se publica con el workflow actual de Pages.

El paso 5a ([#47](https://github.com/crisesarmiento/mirador-civico-cba/issues/47))
genera las vistas de **Gastos** en HTML, sin JavaScript:

| Ruta (relativa a `BASE_PATH`) | Contenido |
|---|---|
| `/gastos/` | Índice de ejercicios disponibles. |
| `/gastos/<ejercicio>/` | Cortes de Administración Central y EMAEE, por separado. |
| `/gastos/<ejercicio>/<ac\|emaee>/` | Totales y cantidad de filas del último corte para ese tipo y ejercicio. |
| `/gastos/<ejercicio>/<tipo>/<jurisdicciones\|programas\|partidas>/` | Listas de entidades con fichas HTML en `.../<slug>/`. |

Las fichas muestran filas del export, no totales monetarios por entidad. Desde
el paso 5c, DuckDB suma los montos informados de cada tipo y ejercicio y el
export los guarda en `gastos-totales.json`, en centavos. Si todos los montos
son nulos, el total es nulo y se muestra «Sin dato», no cero. Para el Pagado de EMAEE se aclara que la suma es parcial
si solo algunas filas informan el monto, y se cuentan las filas nulas del corte exportado. No se
suman cortes, ejercicios ni tipos entre sí. El único cálculo de 5a que queda en el build es el porcentaje
de ejecución por fila (U9): devengado / vigente, truncado a un decimal; queda sin
porcentaje si falta un monto de esa razón o si el vigente es cero.

Las vistas muestran el corte, la procedencia y la fecha de verificación. Los
nombres de jurisdicción y partida se consultan en las dimensiones versionadas;
si no hay nombre, se conserva el código. Los programas se distinguen por
jurisdicción y texto completo; no se corrigen las etiquetas originales
`None - (en blanco)` y `None - None` de función. Después del build, `npm test` verifica los
conteos y el total de cada monto al centavo contra `web/data/gastos.json`,
y las marcas y sus cálculos contra `web/data/marcas.json`.

**Descargas y enlaces permanentes** ([#51](https://github.com/crisesarmiento/mirador-civico-cba/issues/51)).
Astro copia los **14 CSV** de `site/public/gastos/descargas/` a `dist/gastos/descargas/`; los enlaces
respetan `BASE_PATH`. Se descargan sin JS y no cuentan en el presupuesto de peso.

| CSV | Contenido |
|---|---|
| `gastos-<ac\|emaee>-<ejercicio>.csv` | Filas del último corte de la vista completa; dimensiones, etiquetas de jurisdicción y partida si constan en la fuente, montos y procedencia por fila. |
| `marcas-<ac\|emaee>-<ejercicio>.csv` | Casos PD, E1 y E2, clave, cálculo, nota separada y procedencia, con `fecha_corte` como columna del corte. Si no hay casos, se descarga solo el encabezado. |
| `totales.csv` | Los seis totales del último corte por tipo y ejercicio y su cantidad de filas. |
| `acumulados-devengado.csv` | Cuatro conteos del indicador de bajas entre cortes, sin montos. |

Los CSV usan UTF-8 sin BOM, coma, comillas dobles escapadas y terminaciones de registro LF.
Las cuatro columnas `*_pesos` llevan dos decimales con punto, sin moneda ni separador de miles, y
`unidad_monto` declara `ARS_nominales`. Los nulos quedan vacíos. Fechas ISO y procedencia
(`fecha_corte`, `fecha_verificacion`, `fuente_archivo`, `pagina_oficial`) van en columnas, no en
comentarios. Los identificadores y textos se conservan, salvo el prefijo apóstrofo en textos con
inicio de fórmula de planilla; no se agrega a números negativos. El build valida la privacidad
de los CSV con las mismas reglas de campos y CUIT de persona física: solo se tratan como numéricos los
montos decimales válidos en las columnas de pesos explícitas con la unidad declarada.

El indicador tiene fórmula y procedencia en `/gastos/indicadores/acumulados-devengado/`.
Los casos se abren en la ficha de programa: `#e1` y `#e2` para sus marcas únicas por criterio,
`#pd-<hash>` (diez dígitos hexadecimales de SHA-256 de la clave canónica) para cada fila PD.
El ancla PD cambia si cambia el texto de la unidad o el programa en esa clave. Las anclas existen
mientras la marca siga en el último corte: no son un archivo de casos históricos.
Las fichas de jurisdicción o partida pueden reunir varios programas; usan anclas locales con hash
para E1 y E2 y enlazan al caso canónico. Las fichas de programa usan `jur_codigo-prog_codigo`;
si falta un código, `slug-<hash de ocho dígitos>` de la pareja jurisdicción y texto de programa.
El build rechaza colisiones, en vez de cambiar un enlace según el orden de las filas.

El paso 8 agrega seis páginas fijas: `/metodologia/`, `/gastos/limites/`,
`/empresas-publicas/limites/`, `/glosario/`, `/reportar-errores/` y
`/correcciones/`. El pie común enlaza a metodología, glosario, reportes y
correcciones. Las rutas se sirven bajo el `BASE_PATH` configurado.

El texto editorial vive en `site/src/content/`, validado con Zod y editado por
PR; las cifras variables se insertan en el build desde el export de Gastos o
`epec.json`. El glosario único tiene 31 entradas con anclas estables: 15 de
Gastos y 16 de Empresas públicas. Los rótulos de Gastos, las entradas de
EPEC con cifras y los encabezados de valores en su tabla enlazan a la
definición correspondiente.

Los [reportes de errores](https://github.com/crisesarmiento/mirador-civico-cba/issues/new?template=reporte-error.yml)
son issues públicos de GitHub; no incluyas datos personales. El registro en
`site/src/correcciones.json` arranca vacío, fuera del CMS. Cada corrección de
datos publicados se registra por PR junto con el cambio en su origen; un
corte nuevo no es una corrección.

`site/` todavía no se publica: GitHub Pages sigue sirviendo `web/`.

## CI

Los workflows [`.github/workflows/ci.yml`](.github/workflows/ci.yml) y [`.github/workflows/astro.yml`](.github/workflows/astro.yml) corren en cada PR a `main` y en cada push a `main`, sin filtros de paths. Entre los dos hay cuatro jobs:

- **`pytest`**: Python 3.12, uv y las versiones fijadas en `requirements.txt`. Reconstruye `data/processed/gastos.duckdb` con `scripts/build_db_from_processed.py`: ejecuta `docs/schema.sql` (incluidos `hecho_recurso` y la vista `v_agregado_ultimo_corte`, compartidos con `write_db`) y carga los seis CSV de `data/processed/`. Corre `.venv/bin/python -m pytest -q` con `GASTOS_DB=data/processed/gastos.duckdb`. Esperado: **259 passed, 0 skipped**; falla si hay tests salteados. Las pruebas del export a Astro usan una base temporal, sin escribir en `site/src/data/` ni en `site/public/gastos/descargas/`.
- **`chequeos de navegador`**: Node 22, `npm ci --prefix tests/web` y Chromium del runner (`CHROMIUM_PATH=/usr/bin/chromium`). Corre `node tests/web/detalle.check.mjs` y `node tests/web/marcas.check.mjs` (marcas corre aunque Detalle falle) y sube los reportes como artifact `reportes-web`, conservado 14 días.
- **`astro build`**: Node 24, `npm ci`, `npm run build` y `npm test` dentro de `site/`, sin publicar. Comparte `site/dist/` con el siguiente job.
- **`presupuesto y accesibilidad`**: usa el mismo build. Chequea los límites gzip de 102.400 B para HTML+CSS y 30.720 B para JS, los archivos enlazados, las fuentes descargadas y los scripts de terceros en todos los HTML. En Chromium revisa una muestra que incluye las seis páginas fijas, con axe WCAG 2.1 AA, U5–U7, viewport de 360 × 800 px y lectura con JS apagado. Sube `astro-budget.json` y `astro-a11y.json` en `reportes-astro` por 14 días, también ante fallos. Ver [guía Astro §9](docs/guia-astro.md#9-peso-javascript-accesibilidad-y-formato).

No usan secretos; tienen `permissions: contents: read` y checkout sin persistir credenciales. Los jobs tienen timeout de 10, 15, 10 y 10 minutos, respectivamente. El CI **todavía no es un check obligatorio para mergear**.

**Doc = código** ([guía Astro §11](docs/guia-astro.md#11-doc--código-en-ci)): después de los tests, el job `pytest` ejecuta `scripts/check_doc_code.py --pytest-log pytest.log` para comparar nombres, URLs, conteos, umbrales y textos. El job `presupuesto y accesibilidad` ejecuta `python3 scripts/check_doc_code.py --dist site/dist` para verificar también los textos del HTML sobre el mismo build, recolectando los tests sin ejecutarlos.

## Cómo correr (completo)
1. `uv venv .venv && uv pip install -r requirements.txt --python .venv/bin/python`
2. Poner los ZIP oficiales en `data/raw/zips/` (el sitio dio 403 a requests automáticos; `download-official` existe pero solo se probó con mocks).
3. `PYTHONPATH=src .venv/bin/python -m gastos_abiertos.cli ingest-official` → `data/processed/` (DuckDB, Parquet, CSV, `validacion.json`).
4. `PYTHONPATH=src .venv/bin/python -m gastos_abiertos.export_web` y `python3 -m http.server -d web 8000`.
5. Tests: `.venv/bin/python -m pytest -q` (259 tests, sin red; incluye el export a Astro, sus descargas CSV, `PD`, E1 y E2 en centavos, contraste independiente con el CSV procesado y paridad del esquema entre ingesta y CI). E1 y E2 cubren cierres de diciembre al grano de programa, separación por tipo/ejercicio/jurisdicción, casos borde y porcentaje truncado. Si alguna partida no tiene vigente o devengado, no se evalúa el programa completo; vigente cero sí puede marcar E1. E2 verifica además el umbral documental, la igualdad exacta con el umbral y las claves y filas publicadas contra el recálculo independiente. Para incluir las pruebas de `export_web` que requieren la base real, usá `GASTOS_DB=/ruta/a/gastos.duckdb .venv/bin/python -m pytest -q` (259 passed); sin `GASTOS_DB`, esas dos pruebas se saltean (257 passed, 2 skipped).

Chequeo de Detalle en navegador: `npm ci --prefix tests/web && node tests/web/detalle.check.mjs` (usa Chromium del sistema; ruta alternativa con `CHROMIUM_PATH`).
Chequeo de marcas con `PD`, E1 y E2 publicados y fixtures E1/E2: `npm ci --prefix tests/web && node tests/web/marcas.check.mjs` (conteos de programas y filas E2 por vista, textos literales, cálculo y nota, teclado y mobile; mismo Chromium; reporte configurable con `MARCAS_REPORT`).
El chequeo sirve `web/` solo en local y deja el reporte en `mirador-civico-cba/detalle-report.json` dentro del directorio temporal del sistema (`os.tmpdir()`, configurable con `DETALLE_REPORT`).

En Detalle, «Ver todas las columnas» se conserva en el enlace con `todas=1` (se omite al apagarlo). Las dimensiones y los montos de la tabla son ordenables; «% del vigente» es informativo y no ordenable a propósito, sin botón ni flecha de orden.

## Estado de cada comando
`inventory`, `ingest-official`: funcionan. `download-official`: implementado, solo con mocks (User-Agent identificable, sin mail; delay 10 s; para ante 403, exit 3). `crawl-api`: **no implementado** (v1 sin API).

## Validación y desvíos
Ver [`docs/desvios.md`](docs/desvios.md): 80 controles XLSX vs base sin desvíos. De 16 202 pares de cortes, 96 bajan al comparar el devengado redondeado al peso y 97 al compararlo al centavo; 3 pares tienen el devengado nulo en uno de los dos cortes y no se evalúan como bajas. El export del paso 4 reporta los tres conteos sin corregir montos. Los montos de la web se suman en centavos enteros (BigInt).

## Pendientes / fuera de v1
- Microdato por proveedor/CUIT, comprobantes y filtro 3090000 "Publicidad y Propaganda": requieren la API (bajo Disallow, 403 en el sitio) o un pedido formal al portal (Ley 8803). Datos personales: los CUIT de personas físicas (Ley 25.326) exigen decisión antes de mostrarlos.
- Años 2015–2023 (solo disponibles por API).
- Ajuste por inflación (fuente a documentar); ARS constantes.
- Transferencias a municipios y ejecución por ubicación geográfica.
- Web: sin probar con lector de pantalla ni en otros navegadores; contraste sin medir.
- Esquema `docs/schema.sql` incluye tablas de microdato (`hecho_devengado*`) vacías, reservadas para una versión con API.

## Datos y licencia
- Los datos son **públicos y agregados** (ejecución presupuestaria por jurisdicción, unidad, programa y partida). No incluyen CUIT, proveedores ni comprobantes ni datos personales.
- Fuente: Portal de Transparencia de la Provincia de Córdoba. ZIPs oficiales en https://transparencia.cba.gov.ar/ejecuciones-presupuestarias/ (los datos pertenecen a su fuente; este repo no es un sitio oficial).
- Los ZIP originales no se incluyen en el repo (`data/raw/`); se bajan de la página anterior y se dejan en `data/raw/zips/`.
- Regenerar la base: `ingest-official` (paso 3 de "Cómo correr") reconstruye `data/processed/` (Parquet/CSV; el archivo DuckDB no se versiona). Luego `export_web` regenera `web/data/`.
- Ver la web: `python3 -m http.server -d web 8000` y abrir http://localhost:8000/.
- Licencia del código: MIT (`LICENSE`). Los datos conservan los términos de la fuente.
