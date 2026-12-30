import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  ENTRADAS_SIN_CIFRA, INDICADORES_POR_COLUMNA, INDICADORES_POR_ENTRADA, NOMBRES,
  indicadoresDeEntrada,
} from '../src/modulos/empresas-publicas/indicadores.mjs';

const ficha = JSON.parse(readFileSync(fileURLToPath(new URL('../src/modulos/empresas-publicas/epec.json', import.meta.url)), 'utf8'));
const ids = ficha.bloques.flatMap(({ grupos }) => grupos).flatMap(({ entradas }) => entradas ?? []).map(({ id }) => id);

test('cada entrada de EPEC tiene indicador asignado o está declarada sin cifras', () => {
  const conIndicador = Object.keys(INDICADORES_POR_ENTRADA);
  assert.deepEqual(ids.filter((id) => !conIndicador.includes(id) && !ENTRADAS_SIN_CIFRA.includes(id)), []);
  assert.deepEqual(conIndicador.filter((id) => ENTRADAS_SIN_CIFRA.includes(id)), []);
  assert.deepEqual([...conIndicador, ...ENTRADAS_SIN_CIFRA].filter((id) => !ids.includes(id)), []);
});

test('todo indicador asignado tiene nombre y `acta` enlaza a dos', () => {
  for (const i of [...Object.values(INDICADORES_POR_ENTRADA).flat(), ...INDICADORES_POR_COLUMNA]) {
    assert.ok(NOMBRES[i], i);
  }
  assert.deepEqual(indicadoresDeEntrada('acta').map(({ id }) => id),
    ['epec-capital-transformacion', 'epec-participacion-accionaria']);
  assert.deepEqual(indicadoresDeEntrada('objeto'), []);
  assert.deepEqual(indicadoresDeEntrada('constructor'), []);
});

test('columnas de la tabla de estados contables', () => {
  assert.deepEqual(INDICADORES_POR_COLUMNA, ['epec-eecc-rubro', 'epec-eecc-rubro', 'epec-variacion-real']);
});

test('rótulos de fila con monto o porcentaje enlazan a epec-eecc-rubro', async () => {
  const { indicadorDeRotulo } = await import('../src/modulos/empresas-publicas/indicadores.mjs');
  const filas = ficha.bloques.flatMap(({ grupos }) => grupos).flatMap(({ filas }) => filas ?? []);
  assert.deepEqual(
    filas.filter(({ rotulo }) => indicadorDeRotulo(rotulo)).map(({ id }) => id),
    ['activo', 'pasivo-total', 'patrimonio', 'prestamos'],
  );
  assert.equal(indicadorDeRotulo('Ingresos por ventas (Nota 9)'), undefined);
});

test('HTML construido: tres enlaces de encabezado, 4 de rótulo y ninguno por celda', () => {
  const html = readFileSync(fileURLToPath(new URL('../dist/empresas-publicas/epec/index.html', import.meta.url)), 'utf8');
  const tabla = html.slice(html.indexOf('<table'), html.indexOf('</table>'));
  const [cabecera, cuerpo] = tabla.split('<tbody');
  const enlaces = (t) => [...t.matchAll(/href="[^"]*\/glosario\/#([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(enlaces(cabecera), ['epec-eecc-rubro', 'epec-eecc-rubro', 'epec-variacion-real']);
  const rotulos = [...cuerpo.matchAll(/<th[^>]*scope="row"[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1]);
  assert.equal(rotulos.filter((r) => enlaces(r).length === 1).length, 4);
  assert.equal(enlaces(cuerpo.replace(/<th[^>]*scope="row"[\s\S]*?<\/th>/g, '')).length, 0);
});
