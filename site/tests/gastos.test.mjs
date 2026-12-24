import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import {
  armarGastos, formatoDimension, formatoFecha, formatoMonto, formatoPorcentaje,
} from '../src/modulos/gastos/modelo.mjs';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');
const web = JSON.parse(leer('../../web/data/gastos.json'));
const gastos = JSON.parse(leer('../src/data/gastos.json'));
const meta = JSON.parse(leer('../src/data/gastos-meta.json'));
const campos = {
  presupuestoVigenteCentavos: 'presupuesto_vigente',
  compromisoCentavos: 'compromiso',
  devengadoCentavos: 'devengado',
  pagadoCentavos: 'pagado',
};
const categorias = {
  jurisdicciones: ({ jur_codigo }) => JSON.stringify(jur_codigo),
  programas: ({ jur_codigo, programa }) => JSON.stringify([jur_codigo, programa]),
  partidas: ({ partida_codigo }) => JSON.stringify(partida_codigo),
};
const clavesAstro = {
  jurisdicciones: ({ jurisdiccion_codigo }) => JSON.stringify(jurisdiccion_codigo),
  programas: ({ jurisdiccion_codigo, programa }) => JSON.stringify([jurisdiccion_codigo, programa]),
  partidas: ({ partida_principal }) => JSON.stringify(partida_principal),
};
const html = (ruta) => leer(`../dist/${ruta}index.html`);
const filasWeb = web.filas.map((fila) => Object.fromEntries(web.columnas.map((col, i) => [col, fila[i]])));
const sumaWeb = (filas, columna) => {
  const montos = filas.map((fila) => fila[columna]).filter((monto) => monto !== null);
  return montos.length ? String(montos.reduce((a, b) => a + BigInt(b), 0n)) : 'null';
};

test('Gastos: HTML del último corte y totales coinciden al centavo con web/ en las seis vistas', () => {
  assert.equal(web.unidad_monto, 'centavos');
  assert.equal(filasWeb.length, 3849);
  for (const ejercicio of [2024, 2025, 2026]) {
    for (const tipo of ['AC', 'EMAEE']) {
      const vista = `gastos/${ejercicio}/${tipo.toLowerCase()}/`;
      const filas = filasWeb.filter((fila) => fila.ejercicio === ejercicio && fila.tipo === tipo);
      const cortes = new Set(filas.map((fila) => fila.fecha_corte));
      assert.equal(cortes.size, 1);
      const corte = [...cortes][0].split('-').reverse().join('/');
      const pagina = html(vista);
      assert.ok(pagina.includes(corte), vista);
      assert.ok(pagina.includes(`data-filas="${filas.length}"`), vista);
      for (const [campo, columna] of Object.entries(campos)) {
        const nodo = pagina.match(new RegExp(`<[^>]+\\bdata-monto="${campo}"[^>]*>([^<]*)<`));
        assert.ok(nodo, `${vista}: falta ${campo}`);
        const esperado = sumaWeb(filas, columna);
        assert.ok(nodo[0].includes(`data-centavos="${esperado}"`), `${vista}: ${campo}`);
        const texto = nodo[1].trim();
        if (esperado === 'null') assert.equal(texto, 'Sin dato');
        else {
          assert.match(texto, /^-?\$ [\d.]+,\d{2}$/);
          assert.equal(texto.replace(/[$ .,]/g, ''), esperado);
        }
      }
      for (const [categoria, clave] of Object.entries(categorias)) {
        const carpeta = new URL(`../dist/${vista}${categoria}/`, import.meta.url);
        const fichas = readdirSync(carpeta, { withFileTypes: true }).filter((f) => f.isDirectory());
        assert.equal(fichas.length, new Set(filas.map(clave)).size, `${vista}${categoria}`);
        const lista = html(`${vista}${categoria}/`);
        assert.ok(lista.includes(`data-filas="${fichas.length}"`), `${vista}${categoria}`);
        const agrupadas = Map.groupBy(
          gastos.filter((f) => f.tipo === tipo && f.ejercicio === ejercicio),
          clavesAstro[categoria],
        );
        const lineas = (nums) => nums.sort((a, b) => a - b).join(',');
        const esperadas = [...agrupadas.values()].map((grupo) => lineas(grupo.map((f) => f.fuente.fila))).sort();
        const renderizadas = fichas.map(({ name }) => {
          assert.ok(existsSync(new URL(`${name}/index.html`, carpeta)), name);
          assert.ok(lista.includes(`/${name}/"`), `${vista}${categoria}: enlace a ${name}`);
          const ficha = html(`${vista}${categoria}/${name}/`);
          return lineas([...ficha.matchAll(/\bdata-fuente-fila="(\d+)"/g)].map((m) => Number(m[1])));
        }).sort();
        assert.deepEqual(renderizadas, esperadas, `${vista}${categoria}: filas de las fichas`);
      }
    }
  }
  assert.equal(gastos.filter((fila) => fila.tipo === 'EMAEE' && fila.compromisoCentavos === null).length, 745);

  // Nombres conocidos de las dimensiones, contrastados con web/ y exactos en el HTML (AC 2024).
  const jurWeb = filasWeb.find((f) => f.tipo === 'AC' && f.ejercicio === 2024 && f.jur_codigo === '101');
  assert.equal(jurWeb.jur_nombre, 'Dependencia Inmediata Del Poder Ejecutivo');
  assert.ok(html('gastos/2024/ac/jurisdicciones/').includes('101 · Dependencia Inmediata Del Poder Ejecutivo'));
  const partidaWeb = filasWeb.find((f) => f.tipo === 'AC' && f.ejercicio === 2024 && f.partida_codigo === '01');
  assert.equal(partidaWeb.partida_nombre, 'Personal');
  assert.ok(html('gastos/2024/ac/partidas/').includes('01 · Personal'));
});

test('Gastos: formatos de fecha, nulos, ceros, negativos, cifras grandes y truncado', () => {
  assert.equal(formatoFecha('2026-06-30'), '30/06/2026');
  assert.equal(formatoMonto(null), 'Sin dato');
  assert.equal(formatoMonto(0n), '$ 0,00');
  assert.equal(formatoMonto(-102n), '-$ 1,02');
  assert.equal(formatoMonto(28_000_000_000n), '$ 280.000.000,00');
  assert.equal(formatoMonto(1_217_769_051_300_000n), '$ 12.177.690.513.000,00');
  assert.equal(formatoPorcentaje(null, 1), '—');
  assert.equal(formatoPorcentaje(1, 0), '—');
  assert.equal(formatoPorcentaje(1, null), '—');
  assert.equal(formatoPorcentaje(0, 1), '0,0 %');
  assert.equal(formatoPorcentaje(2, 3), '66,6 %');
  assert.equal(formatoPorcentaje(-2, 3), '-66,6 %');
  assert.equal(formatoDimension('None - (en blanco)'), 'None - (en blanco)');
  assert.equal(formatoDimension('None - None'), 'None - None');
  assert.equal(formatoDimension(null), 'Sin dato');
});

// Filas sintéticas para probar el modelo; nunca se escriben en src/data.
function filaPrueba(cambios = {}) {
  return {
    tipo: 'AC', ejercicio: 2026, fecha: '2026-06-30', fechaVerificacion: '2026-11-16',
    fuente: { archivo: 'fixture (no oficial)', fila: 2, paginaOficial: 'https://example.org/' },
    jurisdiccion_codigo: '101', programa: '001 - Prueba', partida_principal: '01',
    unidad: null, finalidad: null, funcion: 'None - (en blanco)',
    unidad_monto: 'centavos', esCalculo: false,
    presupuestoVigenteCentavos: 0, compromisoCentavos: null, devengadoCentavos: null, pagadoCentavos: null,
    ...cambios,
  };
}

test('Gastos: conserva filas con nulos, ceros y negativos; no mezcla cortes dentro de una vista', () => {
  const filas = [
    filaPrueba(),
    filaPrueba({ compromisoCentavos: -66, presupuestoVigenteCentavos: 200, devengadoCentavos: -300 }),
    filaPrueba({ tipo: 'EMAEE', presupuestoVigenteCentavos: 50 }),
    filaPrueba({ ejercicio: 2025, fecha: '2025-12-31', presupuestoVigenteCentavos: 100 }),
  ];
  const { vistas } = armarGastos(filas, meta);
  const ac26 = vistas.find(({ tipo, ejercicio }) => tipo === 'AC' && ejercicio === 2026);
  assert.equal(vistas.length, 3);
  assert.equal(ac26.filas.length, 2);
  assert.deepEqual(ac26.totales, {
    presupuestoVigenteCentavos: 200n, compromisoCentavos: -66n, devengadoCentavos: -300n, pagadoCentavos: null,
  });
  assert.throws(() => armarGastos([filaPrueba(), filaPrueba({ fecha: '2026-03-31' })], meta), /corte/i);
});

test('Gastos: slugs únicos y estables con dimensiones vacías, nombres largos y programas repetidos', () => {
  const filas = [
    filaPrueba(),
    filaPrueba({ programa: '001 - Pruebá' }),
    filaPrueba({ jurisdiccion_codigo: '102' }),
    filaPrueba({ jurisdiccion_codigo: null, partida_principal: null, programa: null }),
    filaPrueba({ programa: '001 - ' + 'a'.repeat(400) }),
    filaPrueba({ programa: '001 - ' + 'a'.repeat(400) + 'b' }),
  ];
  const comprobar = (entrada) => {
    const { vistas: [{ entidades }] } = armarGastos(entrada, meta);
    return Object.fromEntries(Object.entries(entidades).map(([categoria, fichas]) => {
      const slugs = fichas.map(({ slug }) => slug);
      assert.equal(slugs.length, new Set(slugs).size, categoria);
      assert.ok(slugs.every((slug) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 255), categoria);
      return [categoria, slugs.sort()];
    }));
  };
  const slugs = comprobar(filas);
  assert.equal(slugs.programas.length, 6);
  assert.equal(slugs.jurisdicciones.length, 3);
  assert.equal(slugs.partidas.length, 2);
  assert.deepEqual(comprobar([...filas].reverse()), slugs);
  for (const vista of armarGastos(gastos, meta).vistas) {
    for (const fichas of Object.values(vista.entidades)) {
      assert.equal(new Set(fichas.map(({ slug }) => slug)).size, fichas.length);
    }
  }
});
