import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { aislarCache } from './cache-aislada.mjs';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const site = fileURLToPath(new URL('..', import.meta.url));
const archivo = 'src/modulos/empresas-publicas/epec.json';
const datos = JSON.parse(readFileSync(join(site, archivo), 'utf8'));
const grupos = datos.bloques.flatMap(({ grupos }) => grupos);
const entradas = grupos.flatMap(({ entradas }) => entradas ?? []);
const filas = grupos.flatMap(({ filas }) => filas ?? []);
const estado = (valor) => valor.replaceAll(' ', '-');
const escapeHTML = (texto) => texto.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const textoHTML = (html) => html.replace(/<[^>]*>/g, '')
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

// Valores esperados del issue #40, independientes de epec.json.
const eeccIssue = [
  ['1.670.233', '1.462.199', '+14,2 %'],
  ['1.464.884', '1.275.341', '+14,9 %'],
  ['48.575', '43.950', '+10,5 %'],
  ['104.091', '100.769', '+3,3 %'],
  ['10.341', '2.636', '+292,3 %'],
  ['7.565', '6.365', '+18,9 %'],
  ['471.793', '362.653', '+30,1 %'],
  ['244.164', '159.377', '+53,2 %'],
  ['99.078', '36.286', '+173,0 %'],
  ['2.619.694', '2.347.485', '+11,6 %'],
  ['925.691', '823.431', '+12,4 %'],
  ['1.694.003', '1.524.054', '+11,2 %'],
  ['27.791', '25.532', '+8,8 %'],
];
const valoresIssue = {
  acta: ['$ 154.518.151.622', '100 %', '14/04/2025', '31/12/2024'],
  inscripcion: ['28/04/2025', '43219-A', '28/04/2124'],
  contrato: ['diciembre de 2025', '4 años', 'diciembre de 2029', '4 cánones', '31/03'],
  alta: ['$ 105.994 M'],
  neto: ['$ 105.307 M', '$ 687 M'],
  pagos: ['$ 52.180 M'],
  pasivo: ['$ 53.820 M', '$ 0 corriente'],
  vencimientos: ['$ 4 M', '«-»', '$ 63.953 M', '$ 63.957 M'],
  'pregunta-leasing': ['52.180 / 105.994 = 49,2 %', '$ 4 millones', '«-»', '$ 63.953 millones'],
  red: ['6.836 km', '164 localidades', '120 Gbps', 'más de 100 Gbps', '681 servicios', '557 clientes', '38 cooperativas', '$ 17.906 M'],
  'cruce-telecom': ['$ 10.341 M', '$ 7.565 M', '$ 17.906 M'],
  subsidiarias: ['4 subsidiarias', '100 %'],
  'cooperativas-electricas': ['34 %', '38 cooperativas'],
  aportes: ['$ 155.193 M en 2025', '$ 56.146 M en 2024'],
};
const secciones = [
  'Línea de tiempo', 'Control público', 'Red Digital Córdoba', 'Datos personales y proveedores',
  'Cooperativas', 'Estados contables', 'Datos y límites',
];
const nota = 'Esto es una anomalía en los datos, no una acusación.';
const unidad = 'millones de pesos constantes de diciembre de 2025';

const htmlCompilado = () => readFileSync(
  join(site, 'dist/empresas-publicas/epec/index.html'),
  'utf8',
);

function comprobarProcedencia(html, dato) {
  assert.ok(html.includes(`data-estado="${estado(dato.estado)}"`), dato.id);
  assert.ok(html.includes(`datetime="${dato.fechaVerificacion}"`), dato.id);
  assert.ok(textoHTML(html).includes('21/12/2026'), dato.id);
  for (const cita of dato.citas) {
    const { url, documento, pagina } = datos.fuentes[cita];
    assert.ok(html.includes(`href="${escapeHTML(url)}"`), `${dato.id}: ${cita}`);
    assert.ok(textoHTML(html).includes(documento), dato.id);
    if (pagina) assert.ok(textoHTML(html).includes(pagina), `${dato.id}: página de ${cita}`);
  }
  if (dato.esCalculo) assert.ok(textoHTML(html).includes(dato.formula), dato.id);
}

test('EPEC: cifras del #40, datos del módulo y HTML generado coinciden', () => {
  const html = htmlCompilado(); // Ejecutar npm run build antes de npm test.
  const render = html.split(/data-dato="([^"]+)"/);
  assert.deepEqual(render.filter((_, i) => i % 2 === 1), entradas.map(({ id }) => id));
  for (const [i, dato] of entradas.entries()) {
    const fragmento = render[i * 2 + 2];
    const valor = textoHTML(fragmento.slice(0, fragmento.indexOf('</p>')).replace(/^>/, ''));
    assert.equal(valor, dato.valor, dato.id);
    comprobarProcedencia(fragmento, dato);
    for (const literal of valoresIssue[dato.id] ?? []) assert.ok(valor.includes(literal), `${dato.id}: ${literal}`);
  }

  const renderFilas = [...html.matchAll(/<tr\b[^>]*data-fila="([^"]+)"[^>]*>([\s\S]*?)<\/tr>/g)];
  assert.deepEqual(renderFilas.map((m) => m[1]), filas.map(({ id }) => id));
  assert.deepEqual(filas.map(({ valores }) => valores), eeccIssue);
  for (const [i, fila] of filas.entries()) {
    const fragmento = renderFilas[i][2];
    const celdas = [...fragmento.matchAll(/<td\b[^>]*data-valor="[^"]*"[^>]*>([\s\S]*?)<\/td>/g)];
    assert.deepEqual(celdas.map((m) => textoHTML(m[1]).trim()), fila.valores, fila.id);
    assert.ok(textoHTML(fragmento).includes(fila.rotulo), fila.id);
    comprobarProcedencia(fragmento, fila);
  }
  assert.ok(textoHTML(html.match(/<caption\b[^>]*>(.*?)<\/caption>/s)[1]).includes(unidad));
});

test('EPEC: siete secciones, textos fijos, nota singular y porcentaje U9', () => {
  const html = htmlCompilado();
  const h2 = [...html.matchAll(/<h2 id="([^"]+)">([^<]+)<\/h2>/g)];
  assert.deepEqual(h2.map((m) => m[2]), secciones);
  assert.match(html, /<title>EPEC S\.A\.U\. · Empresas públicas · Mirador Cívico Córdoba<\/title>/);
  assert.match(html, /Proyecto ciudadano no oficial · Datos públicos de Córdoba/);
  assert.match(html, /Sitio no oficial\. Datos de fuentes públicas oficiales\./);
  const indice = html.match(/<nav\b[^>]*aria-label="Secciones de la ficha"[^>]*>(.*?)<\/nav>/s)[1];
  assert.deepEqual([...indice.matchAll(/<a href="#([^"]+)">([^<]+)<\/a>/g)].map((m) => m.slice(1)), h2.map((m) => m.slice(1)));
  assert.equal(html.split(nota).length - 1, 1);
  const redDigital = html.split('<h2 id="red-digital-cordoba">')[1].split('</section>')[0];
  assert.ok(redDigital.indexOf(nota) > redDigital.indexOf('data-dato="pregunta-leasing"'));
  assert.ok(redDigital.includes(`<p class="nota-anomalia">${nota}</p>`));
  const porU9 = (Math.floor((52_180 * 1000) / 105_994) / 10).toFixed(1).replace('.', ',');
  assert.ok(textoHTML(redDigital).includes(`52.180 / 105.994 = ${porU9} %`));
  assert.doesNotMatch(html, /49,23 %|<script\b|research-lab/i);
});

test('EPEC: el build rechaza datos sin trazabilidad o con un CUIT de prueba', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mirador-epec-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const f of ['src', 'astro.config.mjs', 'package.json']) {
    cpSync(join(site, f), join(root, f), { recursive: true });
  }
  aislarCache(root);
  symlinkSync(join(site, 'node_modules'), join(root, 'node_modules'), 'dir');
  const cronologia = (d) => d.bloques[0].grupos[0].entradas[0];
  const casos = [
    ['fechaVerificacion', (d) => { delete cronologia(d).fechaVerificacion; }, /esquema inválido.*fechaVerificacion/],
    ['estado', (d) => { delete cronologia(d).estado; }, /esquema inválido.*estado/],
    ['fuente', (d) => { cronologia(d).citas = ['sin-fuente']; }, /cita sin fuente/],
    ['URL oficial HTTP(S)', (d) => { d.fuentes.dnu.url = 'ftp://example.org/fixture'; }, /esquema inválido.*url/],
    ['URL de otro dominio', (d) => { d.fuentes.dnu.url = 'https://example.org/fixture'; }, /esquema inválido.*url/],
    ['página del PDF', (d) => { delete d.fuentes.auditoria.pagina; }, /esquema inválido.*pagina/],
    ['fórmula', (d) => { delete d.bloques[2].grupos[2].entradas[0].formula; }, /esquema inválido.*formula/],
    ['privacidad', (d) => { cronologia(d).valor = 'CUIT INVENTADO DE PRUEBA: 20-00000000-1'; }, /chequeo de privacidad rechazado/],
  ];
  for (const [nombre, cambiar, error] of casos) {
    const fixture = structuredClone(datos);
    cambiar(fixture);
    writeFileSync(join(root, archivo), JSON.stringify(fixture));
    const { status, signal, stdout, stderr } = spawnSync(
      process.execPath, [join(site, 'node_modules/astro/bin/astro.mjs'), 'build'],
      { cwd: root, encoding: 'utf8', timeout: 120_000, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } },
    );
    const salida = `${stdout}\n${stderr}`;
    assert.equal(signal, null, nombre);
    assert.equal(status, 1, `${nombre}\n${salida}`);
    assert.match(salida, error, nombre);
    assert.doesNotMatch(salida, /20-00000000-1/, nombre);
  }
});
