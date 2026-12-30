import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { aislarCache } from './cache-aislada.mjs';
import {
  AVISO_SIN_DATOS, SinDatosGastos, formatearValor, renderTexto, renderTextoSeguro, unirLista,
} from '../src/lib/editorial.mjs';
import { URL_REPORTE } from '../src/lib/glosario.mjs';
import { INDICADORES_POR_COLUMNA, INDICADORES_POR_ENTRADA, NOMBRES } from '../src/modulos/empresas-publicas/indicadores.mjs';

const site = fileURLToPath(new URL('..', import.meta.url));
const raiz = join(site, '..');
const json = (ruta) => JSON.parse(readFileSync(join(site, ruta), 'utf8'));
const meta = json('src/data/gastos-meta.json');
const marcas = json('src/data/gastos-marcas.json');
const epec = json('src/modulos/empresas-publicas/epec.json');
const entradasEpec = new Map(epec.bloques.flatMap((b) => b.grupos).flatMap((g) => g.entradas ?? []).map((e) => [e.id, e]));
const BASE = (() => {
  const partes = (process.env.BASE_PATH || '').split('/').filter(Boolean);
  return partes.length ? `/${partes.join('/')}` : '';
})();
const h = (ruta) => `${BASE}${ruta}`; // ruta interna con el BASE_PATH con el que se construyó dist
const dist = (ruta) => readFileSync(join(site, 'dist', ruta, 'index.html'), 'utf8');
const texto = (html) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<\/?(?:span|strong|a|code|time)\b[^>]*>/g, '').replace(/<[^>]*>/g, ' ')
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&').replace(/\s+/g, ' ');
const principal = (html) => html.match(/<main\b[\s\S]*<\/main>/)[0];
const PAGINAS = ['metodologia/', 'gastos/limites/', 'empresas-publicas/limites/', 'glosario/', 'reportar-errores/', 'correcciones/'];
const KICKER = 'Proyecto ciudadano no oficial · Datos públicos de Córdoba';
const AVISO = 'Sitio no oficial. Datos de fuentes públicas oficiales.';
const NOTA = 'Esto es una anomalía en los datos, no una acusación.';
const entradasGlosario = readdirSync(join(site, 'src/content/glosario')).map((f) => json(`src/content/glosario/${f}`));

// ---------- Marcadores (módulo puro) ----------
const ctx = (extra = {}) => ({
  archivo: 'site/src/content/prueba.json',
  base: '/',
  valores: { pares_comparados: 16202, pares_con_baja: 0, umbral_e2: 50, nominales: 'Pesos corrientes', ultimo_corte: '30/06/2026' },
  epec: {
    valor: (id) => { if (id !== 'x') throw new Error('id de EPEC inexistente'); return '$ 1 M'; },
    formula: () => '1 + 2',
    formulasFilas: () => 'a; b',
  },
  idsGlosario: new Set(['filas']),
  ...extra,
});

test('marcadores: valores válidos, formato de miles y un cero real', () => {
  assert.equal(renderTexto('{pares_comparados} pares, {pares_con_baja} con baja, {umbral_e2} %', ctx()), '<span data-marcador="pares_comparados">16.202</span> pares, <span data-marcador="pares_con_baja">0</span> con baja, <span data-marcador="umbral_e2">50</span> %');
  assert.equal(renderTexto('{epec:x} y {epec-formula:x} y {epec-formulas-filas}', ctx()), '<span data-marcador="epec:x">$ 1 M</span> y <span data-marcador="epec-formula:x">1 + 2</span> y <span data-marcador="epec-formulas-filas">a; b</span>');
  assert.equal(formatearValor(12.5), '12,5');
  assert.equal(formatearValor(2026), '2.026'); // los años llegan como texto desde el contexto, no como número
  assert.equal(unirLista(['2024', '2025', '2026']), '2024, 2025 y 2026');
  assert.equal(unirLista(['2024']), '2024');
});

test('marcadores: desconocido, sin valor o vacío fallan con archivo y marcador', () => {
  assert.throws(() => renderTexto('{inventado}', ctx()), /site\/src\/content\/prueba\.json: marcador \{inventado\}: marcador desconocido/);
  assert.throws(() => renderTexto('{}', ctx()), /marcador desconocido/);
  assert.throws(() => renderTexto('{ultimo_corte}', ctx({ valores: { ultimo_corte: undefined } })), /marcador \{ultimo_corte\}: sin valor/);
  assert.throws(() => renderTexto('{nominales}', ctx({ valores: { nominales: '  ' } })), /marcador \{nominales\}: sin valor/);
  assert.throws(() => renderTexto('{nominales}', ctx({ valores: { nominales: null } })), /sin valor/);
  assert.throws(() => renderTexto('{pares_con_baja}', ctx({ valores: { pares_con_baja: NaN } })), /sin valor/);
  assert.throws(() => renderTexto('{epec:no-existe}', ctx()), /marcador \{epec:no-existe\}: id de EPEC inexistente/);
});

test('marcadores: sin datos de Gastos se avisa, nunca se muestran ceros ni marcadores vacíos', () => {
  const sin = ctx({ valores: null });
  assert.throws(() => renderTexto('{pares_comparados}', sin), SinDatosGastos);
  assert.equal(renderTextoSeguro('Hay {pares_comparados} pares', sin), AVISO_SIN_DATOS);
  assert.equal(renderTextoSeguro('Sin marcadores', sin), 'Sin marcadores');
  assert.throws(() => renderTextoSeguro('{inventado}', sin), /marcador desconocido/); // el aviso no tapa errores reales
  // Un marcador desconocido o sin valor falla aunque venga después de uno que lanza SinDatosGastos.
  assert.throws(() => renderTextoSeguro('{pares_comparados} y {inventado}', sin), /marcador \{inventado\}: marcador desconocido/);
  assert.throws(() => renderTextoSeguro('{pares_comparados} {epec:no-existe}', sin), /id de EPEC inexistente/);
  assert.throws(() => renderTexto('[a {pares_comparados}](glosario:no-existe)', sin), SinDatosGastos);
});

test('texto editorial: los valores y el texto se escapan; los enlaces se validan', () => {
  assert.equal(renderTexto('<b>&</b> `<i>`', ctx()), '&lt;b&gt;&amp;&lt;/b&gt; <code>&lt;i&gt;</code>');
  assert.equal(
    renderTexto('{nominales}', ctx({ valores: { nominales: '<script>alert(1)</script>' } })),
    '<span data-marcador="nominales">&lt;script&gt;alert(1)&lt;/script&gt;</span>',
  );
  assert.equal(renderTexto('[Glosario](glosario:filas)', ctx({ base: '/mirador-civico-cba/' })),
    '<a href="/mirador-civico-cba/glosario/#filas">Glosario</a>');
  assert.equal(renderTexto('[Ir](/gastos/)', ctx({ base: '/mirador-civico-cba/' })), '<a href="/mirador-civico-cba/gastos/">Ir</a>');
  assert.match(renderTexto('[Fuente](https://example.org/a)', ctx()), /rel="noopener noreferrer"/);
  assert.throws(() => renderTexto('[x](glosario:no-existe)', ctx()), /indicador del glosario inexistente/);
  assert.throws(() => renderTexto('[x](javascript:alert(1))', ctx()), /destino no permitido/);
  assert.throws(() => renderTexto('[x](//example.org)', ctx()), /destino no permitido/);
  assert.throws(() => renderTexto('[x](http://example.org)', ctx()), /destino no permitido/);
});

// ---------- Páginas generadas ----------
test('las seis páginas existen con un h1, kicker, aviso y sin JavaScript', () => {
  for (const ruta of PAGINAS) {
    assert.ok(existsSync(join(site, 'dist', ruta, 'index.html')), ruta);
    const html = dist(ruta);
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1, ruta);
    assert.ok(html.includes(KICKER), ruta);
    assert.ok(html.includes(AVISO), ruta);
    assert.doesNotMatch(html, /<script\b/i, ruta);
    assert.doesNotMatch(principal(html), /\{[a-z_]+(?::[a-z0-9-]+)?\}/, `${ruta}: marcador sin reemplazar`);
  }
});

test('metodología: módulos, fuentes, proceso, verificación, correcciones y qué no es el sitio', () => {
  const t = texto(principal(dist('metodologia/')));
  for (const frase of [
    'Mirador Cívico Córdoba es un proyecto ciudadano no oficial.', 'ejercicios 2024, 2025 y 2026.', 'De dónde salen los datos',
    'Cómo se procesan', 'Cómo se verifica', 'Correcciones', 'Qué no es este sitio',
    'No es un sitio del Gobierno de la Provincia de Córdoba ni de ningún organismo público.',
    '$ 1.234.567,89', 'Sin dato no es cero.',
  ]) assert.ok(t.includes(frase), frase);
  const html = dist('metodologia/');
  for (const href of ['/gastos/', '/gastos/limites/', '/empresas-publicas/epec/', '/empresas-publicas/limites/', '/correcciones/', '/reportar-errores/']) {
    assert.ok(html.includes(`href="${h(href)}"`), href);
  }
});

test('límites de Gastos: conteos, umbral, corte y verificación salen del export', () => {
  const html = dist('gastos/limites/');
  const t = texto(principal(html));
  const miles = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const p = `${meta.paresConBaja} de ${miles(meta.paresComparados)} pares`;
  assert.ok(t.includes(p), p);
  assert.ok(t.includes(`${meta.paresConBajaAlCentavo} al compararlos al centavo`));
  assert.ok(t.includes(`${meta.paresSinDevengado} pares sin devengado`));
  assert.ok(t.includes(`menos del ${marcas.umbral_e2} % de su presupuesto vigente. Exactamente ${marcas.umbral_e2} % no marca.`));
  assert.ok(t.includes(`${meta.valoresNominales}.`));
  assert.ok(t.includes('Ejercicios 2024, 2025 y 2026.'));
  assert.ok(t.includes('El último corte disponible es el 30/06/2026.'));
  assert.ok(t.includes(`Verificación: ${meta.fechaVerificacion.split('-').reverse().join('/')}.`));
  for (const frase of [
    'Los acumulados no se suman entre cortes.', 'Los valores son nominales', NOTA,
    'Por ahora el sitio no suma ni compara ejercicios. Para comparar años hacen falta cortes del mismo mes en los dos ejercicios, montos ajustados por inflación con un índice oficial y programas que se puedan identificar en los dos años. Esas condiciones todavía no están incorporadas.',
    'Por ahora el sitio no ajusta por inflación.',
    'No incluyen CUIT, proveedor, razón social ni comprobantes.', 'Los chips no usan «sobreejecución», «subejecución» ni «anomalía».',
    'Publicidad: solo hay partida principal', 'EMAEE no informa compromiso',
  ]) assert.ok(t.includes(frase), frase);
  assert.equal(t.split(NOTA).length - 1, 1);
  assert.ok(html.includes(`href="${h('/gastos/indicadores/acumulados-devengado/')}"`));
  assert.ok(html.includes(`href="${h('/glosario/#acumulados-devengado')}"`));
  assert.ok(html.includes(`href="${h('/glosario/#marca-e2')}"`));
  assert.ok(html.includes(`href="${h('/glosario/#valores-nominales')}"`));
  assert.ok(html.includes('href="https://transparencia.cba.gov.ar/ejecuciones-presupuestarias/"'));
});

test('límites de EPEC: inserta las entradas de epec.json, con estado, fuente y fecha, sin copiarlas', () => {
  const html = dist('empresas-publicas/limites/');
  const ids = ['informe-parcial', 'unidad', 'eecc-retenidos', 'robots', 'acceso-prohibido', 'acceso-no-autorizado',
    'faltantes-transformacion', 'faltantes-leasing', 'faltantes-proveedores', 'faltantes-memoria', 'temas-acceso', 'privacidad'];
  assert.deepEqual([...html.matchAll(/data-epec-id="([^"]+)"/g)].map((m) => m[1]), ids);
  const t = texto(html);
  for (const id of ids) {
    const e = entradasEpec.get(id);
    assert.ok(e, id);
    assert.ok(t.includes(e.valor), `${id}: valor`);
    assert.ok(t.includes(e.fechaVerificacion.split('-').reverse().join('/')), `${id}: fecha`);
    assert.ok(html.includes(`data-estado="${e.estado.replaceAll(' ', '-')}"`), `${id}: estado`);
  }
  assert.ok(html.includes(`href="${h('/empresas-publicas/epec/')}"`));
  for (const estado of ['Verificado', 'Inferencia', 'Condicional', 'No publicado', 'No verificado']) assert.ok(t.includes(`${estado}:`), estado);
  // El texto de los límites vive solo en epec.json: no está duplicado en src/content/.
  const contenido = readFileSync(join(site, 'src/content/limites/empresas-publicas.json'), 'utf8');
  for (const id of ids) assert.ok(!contenido.includes(entradasEpec.get(id).valor), `${id}: copiado en content`);
});

test('glosario: 31 entradas (15 + 16), ancla igual al id, y todos los campos', () => {
  const html = dist('glosario/');
  assert.equal(entradasGlosario.length, 31);
  assert.equal(entradasGlosario.filter((e) => e.modulo === 'Gastos').length, 15);
  assert.equal(entradasGlosario.filter((e) => e.modulo === 'Empresas públicas').length, 16);
  const ids = [...html.matchAll(/<section class="glosario-entrada" id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, 31);
  assert.deepEqual([...ids].sort(), entradasGlosario.map((e) => e.id).sort());
  const todos = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(todos).size, todos.length, 'ids repetidos en la página');
  for (const e of entradasGlosario) {
    const bloque = html.split(`id="${e.id}"`)[1].split('</section>')[0];
    for (const campo of ['Definición', 'Fórmula', 'Unidad', 'Fuente oficial', 'Dónde se usa']) assert.ok(bloque.includes(`<dt>${campo}</dt>`), `${e.id}: ${campo}`);
    for (const campo of ['definicion', 'formula', 'unidad', 'fuenteOficial', 'dondeSeUsa']) assert.ok(e[campo].trim().length > 0, `${e.id}: ${campo}`);
  }
  // Los 15 de Gastos y los 16 de EPEC del issue.
  assert.deepEqual(entradasGlosario.filter((e) => e.modulo === 'Gastos').map((e) => e.id).sort(), [
    'acumulados-devengado', 'compromiso', 'corte', 'devengado', 'ejecucion-devengado-vigente', 'elementos-lista', 'filas',
    'marca-e1', 'marca-e2', 'marca-pd', 'pagado', 'presupuesto-vigente', 'sin-dato', 'total-vista', 'valores-nominales',
  ]);
  assert.deepEqual(entradasGlosario.filter((e) => e.modulo === 'Empresas públicas').map((e) => e.id).sort(), Object.keys(NOMBRES).sort());
  for (const [id, nombre] of Object.entries(NOMBRES)) assert.equal(entradasGlosario.find((e) => e.id === id).titulo, nombre, id);
});

test('glosario: la fórmula en lenguaje claro de acumulados conserva el significado de la exportada', () => {
  const exportada = meta.formula;
  const clara = entradasGlosario.find((e) => e.id === 'acumulados-devengado').formula;
  // Cada elemento del significado debe estar en las dos versiones (la exportada usa nombres internos).
  const pares = [
    ['tipo, ejercicio, jurisdicción, unidad, programa, partida principal, finalidad y función', 'tipo, ejercicio, jurisdicción, unidad, programa, partida principal, finalidad y función'],
    ['una dimensión vacía cuenta como un valor más', 'una dimensión vacía cuenta como un valor más'],
    ['todos los pares de cortes en orden cronológico', 'todos los pares de cortes en orden cronológico'],
    ['un nulo nunca se toma como cero', 'un nulo nunca se toma como cero'],
    ['comparados al centavo', 'comparados al centavo'],
    ['mitades alejándose de cero', 'mitades alejándose de cero'],
    ['No se cambia, corrige ni oculta ningún valor', 'No se cambia, corrige ni oculta ningún valor'],
  ];
  for (const [enExportada, enClara] of pares) {
    assert.ok(exportada.includes(enExportada), `exportada: ${enExportada}`);
    assert.ok(clara.includes(enClara), `glosario: ${enClara}`);
  }
  assert.match(exportada, /round\(devengado anterior, 0\) > round\(devengado posterior, 0\)/);
  assert.match(clara, /menor que el del anterior/);
  assert.match(clara, /redondeados al peso entero/);
  assert.doesNotMatch(clara, /hecho_agregado|paresComparados|paresConBaja|paresSinDevengado|round\(/);
});

test('glosario: el índice no anida enlaces y los títulos con marcador salen como texto', () => {
  const html = dist('glosario/');
  const indice = html.match(/<nav aria-label="Indicadores del glosario">[\s\S]*?<\/nav>/)[0];
  assert.doesNotMatch(indice, /<a\b[^>]*>(?:(?!<\/a>)[\s\S])*<a\b/);
  assert.equal([...indice.matchAll(/<a href="#/g)].length, 31);
  assert.ok(indice.includes(`<a href="#marca-e2">Devengó menos del <span data-marcador="umbral_e2">${marcas.umbral_e2}</span> % del vigente (E2)</a>`));
});

test('glosario: umbral, fórmulas de EPEC y enlaces a la ficha salen de los datos', () => {
  const t = texto(principal(dist('glosario/')));
  assert.ok(t.includes(`Devengó menos del ${marcas.umbral_e2} % del vigente (E2)`));
  assert.ok(t.includes(`devengado * 100 < vigente * ${marcas.umbral_e2}`));
  assert.ok(t.includes(entradasEpec.get('pregunta-leasing').formula));
  assert.ok(t.includes(entradasEpec.get('cruce-telecom').formula));
  const filas = epec.bloques.flatMap((b) => b.grupos).flatMap((g) => g.filas ?? []);
  assert.equal(filas.length, 13);
  assert.ok(t.includes(filas.map((f) => f.formula).join('; ')));
  assert.doesNotMatch(t, /hecho_agregado|paresComparados|paresConBaja|paresSinDevengado/); // sin nombres internos
  assert.doesNotMatch(t, /reserva|Ley 9086 (?:vigente|es)/i);
  const html = dist('glosario/');
  const bloques = new Set(epec.bloques.map((b) => b.id));
  const destinos = [...html.matchAll(/href="[^"#]*\/empresas-publicas\/epec\/#([^"]+)"/g)].map((m) => m[1]);
  assert.ok(destinos.length >= 16);
  // U5: los enlaces que son todo el contenido de un ítem del índice, de un dd o de un título miden al menos 44 × 44 px.
  const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('');
  assert.match(css, /\.editorial nav li>a,\.glosario-entrada dd>a,\.glosario-entrada h3 a\{[^}]*min-block-size:44px[^}]*min-inline-size:44px/);
  assert.match(css, /\.editorial \.enlace-solo a\{[^}]*min-block-size:44px/);
  // Las entradas con cifras insertadas enlazan su título a su propia sección.
  assert.ok(html.includes(`<h3 id="marca-e2-titulo"><a href="${h('/glosario/#marca-e2')}">`));
  assert.ok(!html.includes('<h3 id="filas-titulo"><a'));
  for (const d of destinos) assert.ok(bloques.has(d), `ancla ${d} inexistente en la ficha`);
});

test('reportar errores: enlaza a la plantilla, pide los datos, avisa que es público y no promete plazos', () => {
  const html = dist('reportar-errores/');
  const t = texto(principal(html));
  assert.equal(URL_REPORTE, 'https://github.com/crisesarmiento/mirador-civico-cba/issues/new?template=reporte-error.yml');
  assert.ok(html.includes(`href="${URL_REPORTE}"`));
  for (const frase of [
    'Hace falta una cuenta de GitHub.', 'La dirección de la página donde está el dato.',
    'Qué muestra el sitio y qué muestra la fuente oficial, con el enlace a esa fuente.',
    'El corte o la fecha que figura junto al dato, si corresponde.', 'El reporte es público: cualquiera puede leerlo.',
    'No incluyas datos personales tuyos ni de otras personas', 'no recibe pedidos de acceso a la información pública',
    'Cada reporte se revisa contra la fuente oficial.',
  ]) assert.ok(t.includes(frase), frase);
  assert.doesNotMatch(t, /\b(?:horas|días|plazo|en \d+)\b/i);
  assert.doesNotMatch(html, /mailto:|<form\b/i);
});

test('plantilla de reporte: existe, es un formulario de GitHub y tiene los campos de la sección 3', () => {
  const ruta = join(raiz, '.github/ISSUE_TEMPLATE/reporte-error.yml');
  assert.ok(existsSync(ruta));
  const y = readFileSync(ruta, 'utf8');
  assert.match(y, /^name: Reportar un error$/m);
  assert.match(y, /^title: "\[Error\] "$/m);
  for (const [id, label, requerido] of [
    ['pagina', 'Página', true], ['sitio', 'Qué muestra el sitio', true], ['fuente', 'Qué muestra la fuente oficial', true],
    ['enlace', 'Enlace a la fuente oficial', false], ['fecha', 'Corte o fecha', false], ['publico', 'Antes de enviar', true],
  ]) {
    const bloque = y.split(`id: ${id}\n`)[1]?.split(/\n  - type:/)[0];
    assert.ok(bloque, id);
    assert.ok(bloque.includes(`label: ${label}`), id);
    if (id !== 'publico') assert.ok(bloque.includes(`required: ${requerido}`), id);
  }
  assert.match(y, /- label: Entiendo que el reporte es público y que no debo incluir datos personales\n\s+required: true/);
  assert.match(y, /Este reporte es público: cualquiera puede leerlo\. No incluyas datos personales/);
  assert.match(y, /no recibe pedidos de acceso a la información pública/);
  // Todo enlace de reporte del sitio apunta a la plantilla (también «Avisá en Issues» de las marcas).
  const recorrer = (dir) => {
    for (const e of readdirSync(join(site, 'dist', dir), { withFileTypes: true })) {
      if (e.isDirectory()) recorrer(`${dir}${e.name}/`);
      else if (e.name === 'index.html') {
        const html = readFileSync(join(site, 'dist', dir, e.name), 'utf8');
        for (const m of html.matchAll(/href="(https:\/\/github\.com\/crisesarmiento\/mirador-civico-cba\/issues[^"]*)"/g)) {
          assert.equal(m[1], URL_REPORTE, `${dir}: enlace de reporte`);
        }
      }
    }
  };
  recorrer('');
});

test('correcciones: estado vacío con el texto del issue y archivo sin entradas retroactivas', () => {
  const t = texto(principal(dist('correcciones/')));
  assert.ok(t.includes('Acá se registran, con su fecha, las correcciones de datos publicados o del pipeline.'));
  assert.ok(t.includes('Si un número está mal, se corrige en su origen, nunca solo en la página.'));
  assert.ok(t.includes('Todavía no hay correcciones registradas.'));
  assert.deepEqual(json('src/correcciones.json'), { correcciones: [] });
  assert.doesNotMatch(dist('correcciones/'), /<ol\b/);
});

test('contenido: todos los archivos pasan el filtro de campos de persona y no hay carpeta paralela', () => {
  const dirs = readdirSync(join(site, 'src/content'));
  assert.deepEqual(dirs.sort(), ['correcciones', 'glosario', 'limites', 'metodologia', 'reportes']);
  for (const e of entradasGlosario) assert.ok(!('nombre' in e));
  for (const e of entradasGlosario) {
    assert.match(e.fecha, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(e.fuente.length > 0);
  }
  assert.ok(!existsSync(join(site, 'src/data/glosario')));
});

// ---------- Builds de fixtures: fallos de esquema, marcadores y orden ----------
function construir(t, cambiar, env = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mirador-editorial-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const f of ['src', 'astro.config.mjs', 'package.json']) cpSync(join(site, f), join(root, f), { recursive: true });
  // El pipeline de datos de Gastos lee ../data/processed; sin ese CSV el modelo cae al código.
  aislarCache(root);
  symlinkSync(join(site, 'node_modules'), join(root, 'node_modules'), 'dir');
  cambiar(root);
  const r = spawnSync(process.execPath, [join(site, 'node_modules/astro/bin/astro.mjs'), 'build'], {
    cwd: root, encoding: 'utf8', timeout: 180_000, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', ...env },
  });
  return { root, status: r.status, signal: r.signal, salida: `${r.stdout}\n${r.stderr}` };
}
const editar = (root, ruta, f) => {
  const archivo = join(root, ruta);
  const d = JSON.parse(readFileSync(archivo, 'utf8'));
  f(d);
  writeFileSync(archivo, JSON.stringify(d));
};

test('build: marcadores desconocidos o sin valor, ids de EPEC inexistentes y esquemas inválidos fallan indicando el archivo', (t) => {
  const casos = [
    ['marcador desconocido', 'src/content/metodologia/metodologia.json', (d) => { d.bloques[0].texto += ' {inventado}'; },
      /site\/src\/content\/metodologia\/metodologia\.json: marcador \{inventado\}: marcador desconocido/],
    ['id de EPEC inexistente', 'src/content/limites/empresas-publicas.json', (d) => { d.bloques[2].texto = '{epec:no-existe}'; },
      /empresas-publicas\.json: marcador \{epec:no-existe\}: id de EPEC inexistente/],
    ['id de EPEC inexistente en línea', 'src/content/limites/gastos.json', (d) => { d.bloques[0].texto += ' {epec:no-existe}'; },
      /gastos\.json: marcador \{epec:no-existe\}: id de EPEC inexistente/],
    ['enlace al glosario inexistente', 'src/content/limites/gastos.json', (d) => { d.bloques[0].texto += ' [x](glosario:no-existe)'; },
      /gastos\.json: enlace \(glosario:no-existe\): indicador del glosario inexistente/],
    ['campo faltante', 'src/content/metodologia/metodologia.json', (d) => { delete d.fuente; }, /metodologia\.json: esquema inválido \(fuente\)/],
    ['fecha inválida en contenido', 'src/content/metodologia/metodologia.json', (d) => { d.fecha = '2026-02-30'; }, /esquema inválido \(fecha\)/],
    ['glosario sin fórmula', 'src/content/glosario/filas.json', (d) => { delete d.formula; }, /glosario\/filas\.json: esquema inválido \(formula\)/],
    ['glosario con nombre de archivo distinto del id', 'src/content/glosario/filas.json', (d) => { d.id = 'otro'; }, /el nombre del archivo debe ser el id/],
    ['glosario con campo de persona', 'src/content/glosario/filas.json', (d) => { d.nombre = 'x'; }, /chequeo de privacidad rechazado/],
    ['glosario con CUIT de persona', 'src/content/glosario/filas.json', (d) => { d.definicion = '20-00000000-1'; }, /chequeo de privacidad rechazado/],
    ['corrección con fecha inválida', 'src/correcciones.json',
      (d) => { d.correcciones.push({ fecha: '2026-13-01', modulo: 'Gastos', mostrabaAntes: 'a', muestraAhora: 'b', origen: 'pipeline', pr: 'https://github.com/crisesarmiento/mirador-civico-cba/pull/1' }); },
      /correcciones\.json: esquema inválido \(correcciones\.0\.fecha\)/],
    ['corrección con PR de otro repositorio', 'src/correcciones.json',
      (d) => { d.correcciones.push({ fecha: '2026-12-01', modulo: 'Gastos', mostrabaAntes: 'a', muestraAhora: 'b', origen: 'pipeline', pr: 'https://github.com/otro/repo/pull/1' }); },
      /correcciones\.json: esquema inválido \(correcciones\.0\.pr\)/],
    ['corrección con enlace que no es una PR', 'src/correcciones.json',
      (d) => { d.correcciones.push({ fecha: '2026-12-01', modulo: 'Gastos', mostrabaAntes: 'a', muestraAhora: 'b', origen: 'pipeline', pr: 'https://github.com/crisesarmiento/mirador-civico-cba/issues/1' }); },
      /correcciones\.json: esquema inválido \(correcciones\.0\.pr\)/],
    ['corrección incompleta', 'src/correcciones.json',
      (d) => { d.correcciones.push({ fecha: '2026-12-01', modulo: 'Gastos', mostrabaAntes: 'a', origen: 'pipeline', pr: 'https://github.com/crisesarmiento/mirador-civico-cba/pull/1' }); },
      /correcciones\.json: esquema inválido \(correcciones\.0\.muestraAhora\)/],
  ];
  for (const [nombre, ruta, cambiar, error] of casos) {
    const r = construir(t, (root) => editar(root, ruta, cambiar));
    assert.equal(r.signal, null, nombre);
    assert.equal(r.status, 1, `${nombre}\n${r.salida}`);
    assert.match(r.salida, error, nombre);
    assert.doesNotMatch(r.salida, /20-00000000-1/, nombre);
  }
});

test('build: glosario con id repetido o una entrada de EPEC sin ubicación en la ficha falla', (t) => {
  let r = construir(t, (root) => {
    cpSync(join(root, 'src/content/glosario/filas.json'), join(root, 'src/content/glosario/otro.json'));
  });
  assert.equal(r.status, 1, r.salida);
  assert.match(r.salida, /el nombre del archivo debe ser el id/);
  r = construir(t, (root) => {
    const e = JSON.parse(readFileSync(join(root, 'src/content/glosario/filas.json'), 'utf8'));
    e.id = 'epec-sin-entradas';
    e.modulo = 'Empresas públicas';
    writeFileSync(join(root, 'src/content/glosario/epec-sin-entradas.json'), JSON.stringify(e));
  });
  assert.equal(r.status, 1, r.salida);
  assert.match(r.salida, /epec-sin-entradas\.json: ninguna entrada de la ficha de EPEC usa este indicador/);
});

test('build con BASE_PATH: enlaces internos y anclas llevan el prefijo; correcciones en orden, la más reciente primero', (t) => {
  const pr = (n) => `https://github.com/crisesarmiento/mirador-civico-cba/pull/${n}`;
  const r = construir(
    t,
    (root) => editar(root, 'src/correcciones.json', (d) => {
      d.correcciones.push(
        { fecha: '2026-03-05', modulo: 'Gastos', mostrabaAntes: 'ANTES-VIEJA', muestraAhora: 'AHORA-VIEJA', origen: 'pipeline', pr: pr(1) },
        { fecha: '2026-11-20', modulo: 'Empresas públicas', mostrabaAntes: 'ANTES-NUEVA', muestraAhora: 'AHORA-NUEVA', origen: 'archivo de datos de EPEC', pr: pr(2) },
      );
    }),
    { BASE_PATH: '/mirador-civico-cba/' },
  );
  assert.equal(r.status, 0, r.salida);
  const leer = (ruta) => readFileSync(join(r.root, 'dist', ruta, 'index.html'), 'utf8');
  for (const ruta of PAGINAS) {
    const html = leer(ruta);
    assert.doesNotMatch(html, /href="\/(?!mirador-civico-cba\/)/, `${ruta}: enlace sin BASE_PATH`);
    assert.ok(html.includes('href="/mirador-civico-cba/glosario/"'), ruta); // pie
  }
  assert.ok(leer('gastos/limites/').includes('href="/mirador-civico-cba/glosario/#acumulados-devengado"'));
  assert.ok(leer('metodologia/').includes('href="/mirador-civico-cba/gastos/limites/"'));
  assert.ok(leer('glosario/').includes('href="/mirador-civico-cba/empresas-publicas/epec/#estados-contables"'));
  const c = leer('correcciones/');
  assert.ok(c.indexOf('ANTES-NUEVA') < c.indexOf('ANTES-VIEJA'));
  assert.ok(c.indexOf('20/11/2026') < c.indexOf('05/03/2026'));
  assert.ok(c.includes(`href="${pr(2)}"`));
  const t2 = texto(c);
  for (const campo of ['Fecha', 'Módulo', 'Qué se mostraba', 'Qué se muestra ahora', 'Qué se corrigió', 'Enlace a la PR']) assert.ok(t2.includes(campo), campo);
  assert.doesNotMatch(t2, /Todavía no hay correcciones registradas/);
});

test('build sin datos de Gastos: las páginas avisan en lugar de mostrar cifras o marcadores vacíos', (t) => {
  const r = construir(t, (root) => {
    for (const f of readdirSync(join(root, 'src/data'))) rmSync(join(root, 'src/data', f));
    writeFileSync(join(root, 'src/data/vacio.json'), '[]');
  });
  assert.equal(r.status, 0, r.salida);
  const leer = (ruta) => readFileSync(join(r.root, 'dist', ruta, 'index.html'), 'utf8');
  for (const ruta of ['gastos/limites/', 'metodologia/', 'glosario/']) {
    const html = leer(ruta);
    assert.ok(html.includes(AVISO_SIN_DATOS), ruta);
    const t2 = texto(principal(html));
    assert.doesNotMatch(t2, /\b0 de 0\b|\{[a-z_]+\}|undefined|NaN/, ruta);
    assert.doesNotMatch(html, /data-marcador="(?:pares_|umbral_e2|ultimo_corte|verificacion|ejercicios|nominales)/, ruta);
  }
  // Los textos fijos y la nota se mantienen; el indicador no se inventa.
  assert.ok(texto(principal(leer('gastos/limites/'))).includes(NOTA));
  assert.ok(texto(principal(leer('empresas-publicas/limites/'))).includes('Informe parcial'));
});

test('build con datos cambiados: umbral E2, conteos (con un cero) y verificaciones distintas se reflejan solos', (t) => {
  const r = construir(t, (root) => {
    editar(root, 'src/data/gastos-marcas.json', (d) => { d.umbral_e2 = 40; });
    editar(root, 'src/data/gastos-meta.json', (d) => {
      Object.assign(d, { paresComparados: 20000, paresConBaja: 5, paresConBajaAlCentavo: 7, paresSinDevengado: 0 });
    });
    const archivo = join(root, 'src/data/gastos.json');
    const filas = JSON.parse(readFileSync(archivo, 'utf8'));
    for (const f of filas) if (f.tipo === 'AC' && f.ejercicio === 2024) f.fechaVerificacion = '2026-12-01';
    writeFileSync(archivo, JSON.stringify(filas));
  });
  assert.equal(r.status, 0, r.salida);
  const leer = (ruta) => readFileSync(join(r.root, 'dist', ruta, 'index.html'), 'utf8');
  const lim = texto(principal(leer('gastos/limites/')));
  assert.ok(lim.includes('5 de 20.000 pares con baja'), lim);
  assert.ok(lim.includes('7 al compararlos al centavo'));
  assert.ok(lim.includes('0 pares sin devengado en uno de los dos cortes'));
  assert.ok(lim.includes('menos del 40 % de su presupuesto vigente. Exactamente 40 % no marca.'));
  assert.ok(lim.includes('Verificación: 16/11/2026 y 01/12/2026.'));
  assert.doesNotMatch(lim, /\b50 %|16\.202/);
  const glo = texto(principal(leer('glosario/')));
  assert.ok(glo.includes('Devengó menos del 40 % del vigente (E2)'));
  assert.ok(glo.includes('devengado * 100 < vigente * 40'));
  assert.doesNotMatch(glo, /\b50 %/);
  assert.ok(texto(principal(leer('metodologia/'))).includes('ejercicios 2024, 2025 y 2026.'));
});

test('glosario: las fuentes de EPEC se derivan de las citas de epec.json y las cuatro métricas citan a la Legislatura', () => {
  const html = dist('glosario/');
  const bloqueDe = (id) => html.split(`<section class="glosario-entrada" id="${id}"`)[1].split('</section>')[0];
  const items = epec.bloques.flatMap((b) => b.grupos).flatMap((g) => [...(g.entradas ?? []), ...(g.filas ?? [])]);
  const porId = new Map(items.map((x) => [x.id, x]));
  const filas = epec.bloques.flatMap((b) => b.grupos).flatMap((g) => g.filas ?? []);
  for (const e of entradasGlosario.filter((x) => x.modulo === 'Empresas públicas')) {
    const usadas = Object.entries(INDICADORES_POR_ENTRADA).filter(([, l]) => l.includes(e.id)).map(([id]) => porId.get(id));
    if (INDICADORES_POR_COLUMNA.includes(e.id)) usadas.push(...filas);
    assert.ok(usadas.length > 0, e.id);
    const bloque = bloqueDe(e.id);
    const esperadas = new Set();
    for (const x of usadas) {
      for (const cita of x.citas) {
        const f = epec.fuentes[cita];
        esperadas.add(JSON.stringify([f.url, f.pagina ?? '', f.referencia ?? '', f.documento]));
        assert.ok(bloque.includes(`href="${f.url}"`), `${e.id}: ${cita}`);
        assert.ok(texto(bloque).includes(f.documento), `${e.id}: ${f.documento}`);
        if (f.pagina) assert.ok(texto(bloque).includes(`PDF p${/^\d+\s*[–-]\s*\d+/.test(f.pagina) ? 'p' : ''}. ${f.pagina}`), `${e.id}: página ${f.pagina}`);
      }
    }
    // Sin repetir: una <li> por fuente distinta.
    assert.equal((bloque.match(/<ul class="fuentes-glosario">[\s\S]*?<\/ul>/)[0].match(/<li>/g) ?? []).length, esperadas.size, e.id);
  }
  // alta -> Nota 15, PDF p. 95; rubros -> las citas de las 13 filas.
  assert.ok(texto(bloqueDe('epec-leasing-alta')).includes('(Nota 15), PDF p. 95'));
  assert.ok(texto(bloqueDe('epec-eecc-rubro')).includes('Estado de situación financiera'));
  for (const id of ['presupuesto-vigente', 'compromiso', 'devengado', 'pagado']) {
    const b = bloqueDe(id);
    assert.ok(b.includes('href="https://transparencia.cba.gov.ar/ejecuciones-presupuestarias/"'), id);
    assert.match(b, /Fuente de la definición: <a href="https:\/\/legislaturacba\.gob\.ar\/glosario\/"[^>]*>Glosario de la Legislatura de Córdoba<\/a>/, id);
  }
  assert.ok(!bloqueDe('filas').includes('legislaturacba'));
});

test('glosario: el literal de cooperativas conserva «34 %» y coincide con epec.json, con enlace propio a su sección', () => {
  const entrada = entradasEpec.get('cooperativas-electricas');
  assert.ok(entrada.valor.includes('34 %'));
  assert.ok(entrada.valor.includes('página de origen no identificada en el relevamiento'));
  const g = entradasGlosario.find((e) => e.id === 'epec-cooperativas-participacion');
  assert.ok(g.definicion.includes('Página de origen del 34 % no identificada en el relevamiento.'));
  const html = dist('glosario/');
  const bloque = html.split('<section class="glosario-entrada" id="epec-cooperativas-participacion"')[1].split('</section>')[0];
  assert.ok(texto(bloque).includes('Página de origen del 34 % no identificada en el relevamiento.'));
  assert.ok(bloque.includes(`href="${h('/empresas-publicas/epec/#cooperativas')}"`));
  assert.ok(entradasEpec.has('cooperativas-electricas') && epec.bloques.some((b) => b.id === 'cooperativas'));
});
