import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { armarGastos } from '../src/modulos/gastos/modelo.mjs';
import { asociarMarcas, claveFila as claveFilaModelo, clavePrograma as claveProgramaModelo } from '../src/modulos/gastos/marcas.mjs';

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), 'utf8');
const json = (ruta) => JSON.parse(leer(ruta));
const gastos = json('../src/data/gastos.json');
const { marcas, umbral_e2 } = json('../src/data/gastos-marcas.json');
const web = json('../../web/data/marcas.json');
const gastosWeb = json('../../web/data/gastos.json');
const filasWebPorPrograma = new Map();
for (const valores of gastosWeb.filas) {
  const f = Object.fromEntries(gastosWeb.columnas.map((c, i) => [c, valores[i]]));
  const clave = [f.tipo, f.ejercicio, f.jur_codigo, f.programa].join('|');
  filasWebPorPrograma.set(clave, (filasWebPorPrograma.get(clave) ?? 0) + 1);
}
const criterios = leer('../../docs/criterios-observaciones.md');
const clavePrograma = (f) => [f.tipo, f.ejercicio, f.jurisdiccion_codigo, f.programa].join('|');
const codigo = (s) => (!s || s === 'None - (en blanco)' || s === 'None - None' || !s.includes(' - '))
  ? '' : s.slice(0, s.indexOf(' - '));
const claveFila = (f) => [
  f.tipo, f.ejercicio, f.jurisdiccion_codigo, f.unidad, f.programa, f.partida_principal,
  codigo(f.finalidad), codigo(f.funcion),
].join('|');
const porFila = Map.groupBy(gastos, claveFila);
const porPrograma = Map.groupBy(gastos, clavePrograma);
const referencia = (m) => m.alcance === 'fila' ? porFila.get(m.clave) : porPrograma.get(m.clave);
const orden = (a, b) => `${a.id}|${a.clave}`.localeCompare(`${b.id}|${b.clave}`, 'es-AR');
const textoPlano = (s) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

test('Marcas: paridad de clave, cálculo y conteos por corte con lo publicado en web/', () => {
  assert.equal(umbral_e2, web.umbral_e2);
  assert.ok(criterios.includes(`**\`umbral_e2\` = ${umbral_e2} %**`));
  const publicadas = marcas.map(({ id, alcance, clave, calculo, sin_vigente }) => ({
    id, alcance, clave, calculo, ...(sin_vigente ? { sin_vigente } : {}),
  }));
  assert.deepEqual(publicadas.sort(orden), [...web.marcas].sort(orden));

  for (const [vista, corte, esperado] of [
    ['AC|2024', '2024-12-31', [0, 51, 136, 17]],
    ['AC|2025', '2025-12-31', [0, 39, 107, 32]],
    ['AC|2026', '2026-06-30', [0, 0, 0, 22]],
    ['EMAEE|2024', '2024-12-31', [0, 4, 19, 0]],
    ['EMAEE|2025', '2025-12-31', [0, 5, 11, 2]],
    ['EMAEE|2026', '2026-06-30', [0, 0, 0, 0]],
  ]) {
    const mv = marcas.filter((m) => m.clave.startsWith(`${vista}|`));
    const e2 = mv.filter((m) => m.id === 'E2');
    assert.ok(mv.every((m) => m.corte === corte), vista);
    assert.equal(e2.reduce((n, m) => n + (filasWebPorPrograma.get(m.clave) ?? 0), 0), esperado[2], vista);
    assert.deepEqual([
      mv.filter((m) => m.id === 'E1').length, e2.length,
      e2.reduce((n, m) => n + referencia(m).length, 0), mv.filter((m) => m.id === 'PD').length,
    ], esperado, vista);
  }
});

test('Marcas: una asociación por clave, con fuente y filas del cálculo completas', () => {
  assert.equal(new Set(marcas.map((m) => `${m.id}|${m.clave}`)).size, marcas.length);
  for (const m of marcas) {
    const filas = referencia(m);
    assert.ok(filas?.length, m.clave);
    assert.equal(filas.length, m.alcance === 'fila' ? 1 : m.filasPrograma, m.clave);
    assert.deepEqual(m.fuente.filas, filas.map((f) => f.fuente.fila).sort((a, b) => a - b));
    assert.deepEqual(m.fuente.archivo, [...new Set(filas.map((f) => f.fuente.archivo))].sort());
    for (const f of filas) {
      assert.equal(f.fecha, m.corte);
      assert.equal(f.fechaVerificacion, m.fechaVerificacion);
      assert.equal(f.fuente.paginaOficial, m.fuente.paginaOficial);
    }
    assert.doesNotMatch(m.calculo, /Esto es una anomalía en los datos, no una acusación\./);
  }
});

test('Marcas: el modelo asocia códigos, nunca usa la línea CSV para desempatar', () => {
  const f = {
    tipo: 'AC', ejercicio: 2025, fecha: '2025-12-31', fechaVerificacion: '2026-11-16',
    jurisdiccion_codigo: '099', unidad: null, programa: '001 - Fixture', partida_principal: '01',
    finalidad: '00001 - Fixture', funcion: 'None - (en blanco)',
    presupuestoVigenteCentavos: 3, compromisoCentavos: null, devengadoCentavos: 1, pagadoCentavos: 2,
    fuente: { archivo: 'zip-fixture::fixture.xlsx', fila: 2, paginaOficial: 'https://example.org/fuente' },
  };
  const hermana = { ...f, finalidad: '00002 - Fixture', funcion: 'None - None', fuente: { ...f.fuente, fila: 3 } };
  assert.equal(claveFilaModelo(f), 'AC|2025|099||001 - Fixture|01|00001|');
  assert.equal(claveFilaModelo(hermana), 'AC|2025|099||001 - Fixture|01|00002|');
  assert.equal(claveProgramaModelo(f), 'AC|2025|099|001 - Fixture');
  const asociar = (fs, marcas) => {
    const meta = { valoresNominales: 'Pesos corrientes, sin ajuste por inflación' };
    return asociarMarcas(armarGastos(fs, meta, [f]).vistas, { indicador: 'marcas-gastos', umbral_e2, marcas });
  };
  const pd = {
    id: 'PD', alcance: 'fila', clave: claveFilaModelo(f), corte: f.fecha, fechaVerificacion: f.fechaVerificacion,
    fuente: { archivo: [f.fuente.archivo], filas: [2], paginaOficial: f.fuente.paginaOficial },
    formula: 'Comparación de prueba.', calculo: 'Cálculo de prueba.',
  };
  const [{ marcas: asociadas }] = asociar([f, hermana], [pd]);
  assert.equal(asociadas.pd.length, 1);
  assert.equal(asociadas.porFila[2].pd.marca, pd);
  assert.ok(!asociadas.porFila[3]);
  assert.throws(() => asociar([f, { ...hermana, finalidad: '00001 - Otro texto de prueba' }], [pd]), /clave/);
  assert.throws(() => asociar([f, hermana], [{ ...pd, clave: claveFilaModelo(hermana) }]), /fila/);
});

const html = (ruta) => leer(`../dist/gastos/${ruta}index.html`);
test('Gastos: Pagado parcial en EMAEE y nombres de jurisdicción y partida en la tarjeta', () => {
  for (const [ejercicio, n] of [[2024, 23], [2025, 25], [2026, 26]]) {
    assert.equal(gastos.filter((f) => f.ejercicio === ejercicio && f.tipo === 'EMAEE' && f.pagadoCentavos === null).length, n);
    const pagina = html(`${ejercicio}/emaee/`);
    const parcial = pagina.match(/<p\b[^>]*data-monto-parcial="pagadoCentavos"[^>]*>[\s\S]*?<\/p>/)?.[0];
    assert.ok(parcial);
    assert.match(textoPlano(parcial), new RegExp(`Pagado es una suma parcial: ${n} filas quedaron sin dato`));
  }
  const ficha = html('2024/ac/jurisdicciones/101/');
  const tarjeta = ficha.match(/<li class="fila"[^>]*>[\s\S]+?<\/li>/)?.[0];
  assert.ok(tarjeta);
  assert.match(tarjeta, /<dd>101 · Dependencia Inmediata Del Poder Ejecutivo<\/dd>/);
  assert.match(ficha, /<dd>01 · Personal<\/dd>/);
});

test('Marcas: cada caso publicado tiene detalle HTML en su ficha de programa, sin JS', () => {
  const nota = 'Esto es una anomalía en los datos, no una acusación.';
  const notaPD = criterios.match(/^> (En los archivos oficiales,.*)$/m)?.[1];
  assert.ok(notaPD);
  const anclas = { PD: 'pagado-mayor-que-devengado', E1: 'e1', E2: 'e2' };
  const criterioUrl = 'https://github.com/crisesarmiento/mirador-civico-cba/blob/main/docs/criterios-observaciones.md';
  const home = html('');
  assert.equal(home.split(nota).length, 2);
  assert.match(home, /<p\b[^>]*>Esto es una anomalía en los datos, no una acusación\.<\/p>/);
  for (const [vista, ms] of Map.groupBy(marcas, (m) => m.clave.split('|', 2).join('|'))) {
    const [tipo, ejercicio] = vista.toLowerCase().split('|');
    const ruta = `${ejercicio}/${tipo}/programas/`;
    const directorio = new URL(`../dist/gastos/${ruta}`, import.meta.url);
    const porLinea = new Map();
    for (const ficha of readdirSync(directorio, { withFileTypes: true }).filter((x) => x.isDirectory())) {
      const pagina = html(`${ruta}${ficha.name}/`);
      for (const [, linea] of pagina.matchAll(/data-fuente-fila="(\d+)"/g)) porLinea.set(Number(linea), pagina);
    }
    for (const m of ms) {
      const pagina = porLinea.get(m.fuente.filas[0]);
      assert.ok(pagina, m.clave);
      assert.doesNotMatch(pagina, /<script\b/);
      assert.ok(pagina.includes(m.calculo), m.clave);
      const chip = m.id === 'PD' ? 'Fila · Pagado mayor que devengado'
        : m.id === 'E2' ? `Programa · Devengó menos del ${umbral_e2} % del vigente`
        : m.sin_vigente ? 'Programa · Devengado sin crédito vigente' : 'Programa · Devengado mayor que el vigente';
      const detalles = [...pagina.matchAll(/<details\b[\s\S]*?<\/details>/g)].map((m) => m[0]);
      const conCalculo = detalles.filter((d) => d.includes(m.calculo) && d.includes(chip));
      assert.ok(conCalculo.length, `${m.clave}: cálculo y chip`);
      for (const d of conCalculo) {
        assert.equal(d.split(nota).length, 2, m.clave);
        assert.ok(d.includes(`${criterioUrl}#${anclas[m.id]}`));
        assert.ok(textoPlano(d).includes('¿Algo no coincide? Avisá en Issues'));
        if (m.id === 'PD') assert.ok(textoPlano(d).includes(notaPD));
        for (const archivo of m.fuente.archivo) assert.ok(d.includes(archivo.split('::').at(-1)));
        if (m.alcance === 'programa') {
          assert.match(d, new RegExp(`Programa completo: ${m.filasPrograma} filas? de la jurisdicción`));
          assert.ok(d.includes('Los montos de este cálculo no cambian con los filtros de Unidad ni de Partida.'));
        }
      }
    }
  }
});
