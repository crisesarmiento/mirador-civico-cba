// Contratos de datos (Astro paso 3, issue #38).
//
// Cada caso hace un `astro build` real en un clon temporal con lo mínimo de
// site/ (src sin data, astro.config, package, node_modules enlazado). No toca
// site/src/data/ ni escribe datos en el repo.
//
// TODOS los datos son DE PRUEBA / INVENTADOS: cuerpos de CUIT en cero (solo se
// prueban prefijo y largo), URLs example.org, textos neutros. Nada es real.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aislarCache } from './cache-aislada.mjs';

const SITE = join(dirname(fileURLToPath(import.meta.url)), '..');
let root;
let n = 0;

// CUIT INVENTADO (prueba): prefijo + cuerpo todo en cero + último dígito.
const cuitInv = (pref, dig) => `${pref}00000000${dig}`;
const conGuiones = (c) => `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}`;

// Registro válido de prueba. Se deriva con spread.
const base = () => ({
  montoCentavos: 100,
  fecha: '2026-12-09',
  fuente: { archivo: 'prueba-fixture.xlsx', fila: 2, paginaOficial: 'https://example.org/fuente' },
  fechaVerificacion: '2026-12-21',
  esCalculo: false,
});
const fu = (k, v) => ({ ...base(), fuente: { ...base().fuente, [k]: v } });
const sinFu = (k) => { const b = base(); delete b.fuente[k]; return b; };
const sin = (k) => { const b = base(); delete b[k]; return b; };
const con = (k, v) => ({ ...base(), [k]: v });

before(() => { root = mkdtempSync(join(tmpdir(), 'mirador-contratos-')); });
after(() => { if (root) rmSync(root, { recursive: true, force: true }); });

// files: null => sin src/data; {} => vacía; {nombre: texto|objeto}.
function build(files, descargas = {}) {
  const dir = join(root, `caso-${++n}`);
  mkdirSync(dir);
  for (const f of ['astro.config.mjs', 'package.json', 'package-lock.json']) {
    if (existsSync(join(SITE, f))) cpSync(join(SITE, f), join(dir, f));
  }
  aislarCache(dir);
  mkdirSync(join(dir, 'src'));
  for (const e of readdirSync(join(SITE, 'src'))) {
    if (e === 'data') continue; // nunca copiar los datos vivos
    cpSync(join(SITE, 'src', e), join(dir, 'src', e), { recursive: true });
  }
  symlinkSync(join(SITE, 'node_modules'), join(dir, 'node_modules'), 'dir');
  if (files) {
    mkdirSync(join(dir, 'src', 'data'));
    for (const [nombre, v] of Object.entries(files)) {
      writeFileSync(join(dir, 'src', 'data', nombre), typeof v === 'string' ? v : JSON.stringify(v));
    }
  }
  for (const [nombre, texto] of Object.entries(descargas)) {
    const carpeta = join(dir, 'public/gastos/descargas');
    mkdirSync(carpeta, { recursive: true });
    writeFileSync(join(carpeta, nombre), texto);
  }
  const r = spawnSync(process.execPath, [join(SITE, 'node_modules', 'astro', 'bin', 'astro.mjs'), 'build'], {
    cwd: dir, encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', CI: '1', NO_COLOR: '1' },
  });
  return { status: r.status, signal: r.signal, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}`, dir };
}

test('Descargas de Gastos: mismo bloqueo de privacidad en el build y montos decimales acotados', () => {
  const r = build(null, {
    'gastos-ac-2024.csv': 'presupuesto_vigente_pesos,unidad_monto\n-20000000000.01,ARS_nominales\n',
    'gastos-ac-2025.csv': `presupuesto_vigente_pesos,unidad_monto\n${cuitInv(23, 0)},ARS_nominales\n`,
  });
  assert.notEqual(r.status, 0);
  assert.match(r.out, /archivo 2: registro 1: monto sin formato o unidad válidos/);
  assert.doesNotMatch(r.out, /archivo 1:/);
  assert.ok(!r.out.includes(cuitInv(23, 0)));
  const campo = build(null, { 'marcas-ac-2024.csv': 'tipo,numeroDni\nAC,\n' });
  assert.notEqual(campo.status, 0);
  assert.match(campo.out, /campo de persona o CUIT de persona física en el encabezado/);
  for (const [i, prefijo] of [20, 23, 24, 27].entries()) {
    const valor = i % 2 ? conGuiones(cuitInv(prefijo, 0)) : cuitInv(prefijo, 0);
    const texto = build(null, { 'marcas-ac-2024.csv': `tipo,calculo\nAC,"prueba,\n${valor}"\n` });
    assert.notEqual(texto.status, 0);
    assert.match(texto.out, /registro 1: CUIT de persona física/);
    assert.ok(!texto.out.includes(valor));
  }
});

function ok(nombre, files) {
  test(`válido: ${nombre}`, () => {
    const r = build(files);
    assert.equal(r.signal, null, r.out);
    assert.equal(r.status, 0, `debía pasar el build.\n${r.out}`);
    assert.ok(existsSync(join(r.dir, 'dist', 'index.html')), 'falta dist/index.html');
  });
}

// Falla el build con código 1 (no señal/timeout/null) y el diagnóstico trae cada marcador.
function falla(nombre, files, marcadores, { noEco = [] } = {}) {
  test(`falla: ${nombre}`, () => {
    const r = build(files);
    assert.equal(r.signal, null, `no terminó (señal ${r.signal}).\n${r.out}`);
    assert.equal(r.status, 1, `esperaba status 1, vino ${r.status}.\n${r.out}`);
    assert.match(r.out, /Datos inválidos en src\/data/, `falló por otra causa.\n${r.out}`);
    for (const m of marcadores) assert.match(r.out, m, `falta ${m}.\n${r.out}`);
    for (const s of noEco) assert.ok(!r.out.includes(s), `el log repite un valor bloqueado: ${s}`);
  });
}

// El campo del esquema por registro: «registro N: esquema inválido, campo X».
const reg = (i, campo) => new RegExp(`registro ${i}: esquema inválido, campo ${campo.replace('.', '\\.')}\\b`);

// ---------- vacío / ausente / válido ----------
ok('sin carpeta src/data', null);
ok('src/data vacía', {});
ok('objeto válido y arreglo con cálculo true/false y fórmula opcional', {
  'a.json': base(),
  'b.json': [
    { ...base(), esCalculo: true, formula: 'a / b' },
    { ...base(), esCalculo: false },
    { ...base(), esCalculo: false, formula: 'a + b' },
    con('fecha', '2024-02-29'),
    fu('paginaOficial', 'http://example.org/x'),
  ],
});

// Fixture inventado. Aquí se prueba el loader, no la asociación con filas reales.
const marcaPrueba = {
  id: 'PD',
  alcance: 'fila',
  clave: 'AC|2024|001|01|101 - Programa de prueba|02||',
  calculo: 'Pagado $ 0,02 − devengado $ 0,01 = $ 0,01 · corte 31/12/2024',
  corte: '2024-12-31',
  fechaVerificacion: '2026-11-16',
  fuente: { archivo: ['zip-prueba::archivo-prueba.xlsx'], filas: [2], paginaOficial: 'https://example.org/prueba' },
  formula: 'Pagado mayor que devengado en la misma fila.',
};
const marcasPrueba = (marcas = [marcaPrueba]) => ({ indicador: 'marcas-gastos', umbral_e2: 50, marcas });

ok('marcas de Gastos con fuente', { 'gastos-marcas.json': marcasPrueba() });
ok('lista de marcas de Gastos vacía', { 'gastos-marcas.json': marcasPrueba([]) });

const quitar = (obj, campo) => Object.fromEntries(Object.entries(obj).filter(([k]) => k !== campo));
const marcaSin = (campo) => marcasPrueba([quitar(marcaPrueba, campo)]);
const marcaCon = (campos) => marcasPrueba([{ ...marcaPrueba, ...campos }]);
{
  const casos = [
    [quitar(marcasPrueba(), 'umbral_e2'), 'umbral_e2'],
    [{ ...marcasPrueba(), umbral_e2: '50' }, 'umbral_e2'],
    [{ ...marcasPrueba(), umbral_e2: 100 }, 'umbral_e2'],
    [marcaSin('fuente'), 'marcas.0.fuente'],
    [marcaCon({ fuente: quitar(marcaPrueba.fuente, 'archivo') }), 'marcas.0.fuente.archivo'],
    [marcaCon({ fuente: { ...marcaPrueba.fuente, filas: [2, 3] } }), 'marcas.0.fuente.filas'],
    [marcaCon({ fuente: { ...marcaPrueba.fuente, paginaOficial: 'ftp://example.org' } }), 'marcas.0.fuente.paginaOficial'],
    [marcaSin('fechaVerificacion'), 'marcas.0.fechaVerificacion'],
    [marcaCon({ fechaVerificacion: '2024-12-30' }), 'marcas.0.fechaVerificacion'],
    [marcaSin('corte'), 'marcas.0.corte'],
    [marcaCon({ corte: '2025-02-29' }), 'marcas.0.corte'],
    [marcaSin('formula'), 'marcas.0.formula'],
    [marcaCon({ formula: '' }), 'marcas.0.formula'],
    [marcaCon({ alcance: 'programa' }), 'marcas.0.alcance'],
    [marcaCon({ clave: 'AC|2024|001|101' }), 'marcas.0.clave'],
    [marcaCon({ calculo: 'Esto es una anomalía en los datos, no una acusación.' }), 'marcas.0.calculo'],
    [marcaCon({ id: 'E3' }), 'marcas.0.id'],
  ];
  falla('marcas: campos requeridos, formatos y nota fuera del cálculo', {
    'gastos-marcas.json': casos.map(([obj]) => obj),
  }, casos.map(([, campo], i) => reg(i + 1, campo)));
}

test('Gastos: detalle de programa con umbral del export, dos corridas y fallback de archivo', () => {
  const { paginaOficial } = marcaPrueba.fuente;
  const comunesGasto = {
    fecha: marcaPrueba.corte, fechaVerificacion: marcaPrueba.fechaVerificacion,
  };
  const e2 = 'Al cierre de 2024, este programa devengó menos del 0,1 % de su presupuesto vigente ($ 0,01 de $ 1.000,00). El criterio marca menos del 40 %.';
  const e1 = 'Al cierre de 2024, este programa devengó $ 0,01 con un presupuesto vigente de $ 0,00.';
  const filas = ['b', 'a', 'c'].map((s, i) => ({
    ...comunesGasto, tipo: 'AC', ejercicio: 2024, unidad_monto: 'centavos', unidad: '01',
    jurisdiccion_codigo: '001', programa: i < 2 ? '101 - Fixture' : '102 - Fixture',
    partida_principal: `0${i + 1}`, finalidad: null, funcion: null,
    presupuestoVigenteCentavos: i < 2 ? 50000 : 0,
    devengadoCentavos: i === 0 ? 0 : 1, compromisoCentavos: null, pagadoCentavos: null,
    esCalculo: false, fuente: { archivo: `zip-prueba::${s}-prueba.xlsx`, fila: i + 2, paginaOficial },
  }));
  const comunMarca = {
    alcance: 'programa', corte: comunesGasto.fecha, fechaVerificacion: comunesGasto.fechaVerificacion,
    formula: 'Regla de prueba.',
  };
  const r = build({
    'gastos.json': filas,
    'gastos-meta.json': {
      ...comunesGasto, indicador: 'acumulados-devengado', paresComparados: 0, paresSinDevengado: 0,
      paresConBaja: 0, paresConBajaAlCentavo: 0, valoresNominales: 'Pesos corrientes, sin ajuste por inflación',
      fuente: { ...filas[0].fuente, archivo: 'fixture.csv' }, esCalculo: true, formula: 'Fórmula de prueba.',
    },
    'gastos-totales.json': [{
      ...comunesGasto, indicador: 'totales-gastos', tipo: 'AC', ejercicio: 2024, unidad_monto: 'centavos',
      presupuestoVigenteCentavos: 100000, devengadoCentavos: 2, compromisoCentavos: null, pagadoCentavos: null,
      fuente: { ...filas[0].fuente, archivo: 'fixture.csv' }, esCalculo: true, formula: 'Suma de prueba.',
    }],
    'gastos-marcas.json': {
      ...marcasPrueba([
        { ...comunMarca, id: 'E2', clave: 'AC|2024|001|101 - Fixture', calculo: e2, filasPrograma: 2,
          fuente: { archivo: ['zip-prueba::a-prueba.xlsx', 'zip-prueba::b-prueba.xlsx'], filas: [2, 3], paginaOficial } },
        { ...comunMarca, id: 'E1', clave: 'AC|2024|001|102 - Fixture', calculo: e1, sin_vigente: true, filasPrograma: 1,
          fuente: { archivo: [], filas: [4], paginaOficial } },
      ]),
      umbral_e2: 40,
    },
  });
  assert.equal(r.status, 0, r.out);
  const dir = join(r.dir, 'dist/gastos/2024/ac/programas');
  const fichas = readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory())
    .map(({ name }) => readFileSync(join(dir, name, 'index.html'), 'utf8'));
  const menor = fichas.find((p) => p.includes(e2));
  const sinVigente = fichas.find((p) => p.includes(e1));
  assert.ok(menor && sinVigente);
  assert.match(menor, /Programa · Devengó menos del 40 % del vigente/);
  assert.match(menor, /a-prueba\.xlsx; b-prueba\.xlsx ·/);
  assert.match(menor, /Programa completo: 2 filas de la jurisdicción 001/);
  assert.match(sinVigente, /Programa · Devengado sin crédito vigente/);
  assert.match(sinVigente, /archivo de la corrida no informado ·/);
});

// ---------- esquema (un build, un registro por caso) ----------
falla('fuente: ausente y subcampos inválidos', {
  'f.json': [
    sin('fuente'),                       // 1
    sinFu('archivo'),                    // 2
    fu('archivo', '  '),                 // 3
    fu('fila', 0),                       // 4
    fu('fila', 1.5),                     // 5
    fu('fila', '2'),                     // 6
    sinFu('paginaOficial'),              // 7
    fu('paginaOficial', 'ftp://example.org/x'), // 8
    fu('paginaOficial', 'no es url'),    // 9
  ],
}, [reg(1, 'fuente'), reg(2, 'fuente.archivo'), reg(3, 'fuente.archivo'), reg(4, 'fuente.fila'),
    reg(5, 'fuente.fila'), reg(6, 'fuente.fila'), reg(7, 'fuente.paginaOficial'),
    reg(8, 'fuente.paginaOficial'), reg(9, 'fuente.paginaOficial')]);

falla('fechaVerificacion: ausente, no ISO e imposible', {
  'v.json': [sin('fechaVerificacion'), con('fechaVerificacion', '21/12/2026'), con('fechaVerificacion', '2026-02-30')],
}, [reg(1, 'fechaVerificacion'), reg(2, 'fechaVerificacion'), reg(3, 'fechaVerificacion')]);

falla('cálculo: sin fórmula, fórmula en blanco, esCalculo ausente o no booleano', {
  'c.json': [
    { ...base(), esCalculo: true },
    { ...base(), esCalculo: true, formula: '   ' },
    sin('esCalculo'),
    con('esCalculo', 'true'),
    { ...base(), formula: '' },
  ],
}, [reg(1, 'formula'), reg(2, 'formula'), reg(3, 'esCalculo'), reg(4, 'esCalculo'), reg(5, 'formula')]);

falla('monto: decimal, texto formateado, entero como texto, inseguro, ausente', {
  'm.json': `[${[
    JSON.stringify(con('montoCentavos', 1234.5)),
    JSON.stringify(con('montoCentavos', '$ 1.234.567,89')),
    JSON.stringify(con('montoCentavos', '123456')),
    JSON.stringify(base()).replace('"montoCentavos":100', '"montoCentavos":9007199254740993'),
    JSON.stringify(sin('montoCentavos')),
  ].join(',')}]`,
}, [1, 2, 3, 4, 5].map((i) => reg(i, 'montoCentavos')));

falla('fecha: calendario vs formato, imposible, timestamp de Date', {
  'd.json': [
    con('fecha', '09/12/2026'),
    con('fecha', '2026-1-5'),
    con('fecha', '2026-13-01'),
    con('fecha', '2026-02-30'),
    con('fecha', '2025-02-29'),
    con('fecha', JSON.parse(JSON.stringify(new Date('2026-12-09T00:00:00Z')))), // 2026-12-09T00:00:00.000Z
    con('fecha', '2026-12-09T03:00:00-03:00'),
    sin('fecha'),
  ],
}, [1, 2, 3, 4, 5, 6, 7, 8].map((i) => reg(i, 'fecha')));

falla('campo ajeno al esquema (contrato estricto)', { 'x.json': con('domicilio', 'DATO-DE-PRUEBA') },
  [/campo\(s\) no permitido\(s\)/]);
falla('JSON roto', { 'r.json': '{"montoCentavos": ' }, [/JSON inválido/]);

// ---------- privacidad: CUIT de persona física (INVENTADOS, cuerpo en cero) ----------
const PRIV = /CUIT de persona física/;
for (const p of ['20', '23', '24', '27']) {
  const c = cuitInv(p, 1);
  falla(`CUIT ${p} sin guiones (en fuente.archivo)`, { 'p.json': fu('archivo', `${c}.xlsx`) }, [PRIV], { noEco: [c] });
  falla(`CUIT ${p} con guiones (en fuente.archivo)`, { 'p.json': fu('archivo', `${conGuiones(c)}.xlsx`) }, [PRIV], { noEco: [conGuiones(c)] });
}
{
  const c = cuitInv('20', 2);
  // En montoCentavos (entero seguro, raíz) es un monto exento; fuera de campos monetarios sigue bloqueado.
  falla('CUIT como número JSON (fuera de campo monetario)', { 'p.json': JSON.stringify(base()).replace('"fila":2', `"fila":${c}`) }, [PRIV], { noEco: [c] });
  falla('CUIT embebido en un texto (fórmula)', { 'p.json': { ...base(), esCalculo: true, formula: `x / ${c} + 1` } }, [PRIV], { noEco: [c] });
  falla('CUIT en segundo registro de un arreglo, en campo anidado de fuente', {
    'p.json': [base(), fu('paginaOficial', `https://example.org/${conGuiones(c)}`)],
  }, [PRIV], { noEco: [c] });
  falla('CUIT repetido en clave duplicada (JSON.parse se queda con la última)', {
    'p.json': JSON.stringify(base()).replace('"esCalculo":false', `"formula":"${c}","formula":"ok","esCalculo":false`),
  }, [PRIV], { noEco: [c] });
}

// ---------- privacidad: campos de persona ----------
const CAMPO = /campo de persona/;
for (const k of ['nombre', 'apellido', 'dni', 'titular']) {
  falla(`campo de persona «${k}»`, { 'p.json': con(k, 'DATO-DE-PRUEBA') }, [CAMPO], { noEco: ['DATO-DE-PRUEBA'] });
}
falla('campo de persona anidado en arreglo', { 'p.json': con('detalle', [{ nombreCompleto: 'DATO-DE-PRUEBA' }]) }, [CAMPO], { noEco: ['DATO-DE-PRUEBA'] });

// ---------- CUIT jurídico (30/33/34): aceptado (INVENTADOS) ----------
for (const p of ['30', '33', '34']) {
  const c = cuitInv(p, 1);
  ok(`CUIT jurídico ${p}, ambas formas, en fuente.archivo y fórmula`, {
    'j.json': [
      fu('archivo', `${c}.xlsx`),
      fu('archivo', `${conGuiones(c)}.xlsx`),
      { ...base(), esCalculo: true, formula: `x / ${c}` },
    ],
  });
}
