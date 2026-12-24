// Exención de montos en el chequeo de privacidad (issue #45) + contrato Gastos/metadata.
// Datos INVENTADOS: cuerpos de CUIT en cero, URLs example.org.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAMPOS_MONETARIOS, escanearPrivacidad } from '../src/lib/privacidad.ts';
import { aislarCache } from './cache-aislada.mjs';

const opt = { camposMonetarios: CAMPOS_MONETARIOS };
const cuit = (p) => `${p}000000001`;
const tipos = (t, o) => escanearPrivacidad(t, o).map((h) => h.tipo);

// ---------- unitarios del escáner ----------
test('default conservador: sin opt-in, un monto con forma de CUIT se bloquea', () => {
  assert.deepEqual(tipos(`{"montoCentavos":${cuit('20')}}`), ['cuit']);
});

test('opt-in: todos los prefijos 20/23/24/27 exentos en cada campo monetario, raíz objeto', () => {
  for (const k of CAMPOS_MONETARIOS) {
    for (const p of ['20', '23', '24', '27']) {
      assert.deepEqual(tipos(`{"${k}":${cuit(p)}}`, opt), [], `${k} ${p}`);
      assert.deepEqual(tipos(`{"${k}":-${cuit(p)}}`, opt), [], `${k} -${p}`);
    }
  }
});

test('opt-in: elementos objeto de un arreglo raíz, y cada miembro por separado', () => {
  assert.deepEqual(tipos(`[{"montoCentavos":${cuit('20')}},{"pagadoCentavos":${cuit('27')}}]`, opt), []);
  assert.deepEqual(tipos(`[{"montoCentavos":1},{"x":${cuit('23')}}]`, opt), ['cuit']);
});

test('opt-in: código e id numéricos y otras claves no monetarias siguen bloqueados', () => {
  for (const k of ['codigo', 'id', 'jurisdiccion_codigo', 'ejercicio', 'montoCentavosX', 'MontoCentavos', 'paresComparados']) {
    assert.deepEqual(tipos(`{"${k}":${cuit('20')}}`, opt), ['cuit'], k);
  }
});

test('opt-in: repetidos, anidados, strings, decimales, inseguros y arreglos no se eximen', () => {
  const c = cuit('20');
  assert.deepEqual(tipos(`{"montoCentavos":1,"codigo":${c},"montoCentavos":2}`, opt), ['cuit']);
  assert.deepEqual(tipos(`{"codigo":${c},"montoCentavos":${c}}`, opt), ['cuit']);
  assert.deepEqual(tipos(`{"d":{"montoCentavos":${c}}}`, opt), ['cuit']);
  assert.deepEqual(tipos(`[[{"montoCentavos":${c}}]]`, opt), ['cuit']);
  assert.deepEqual(tipos(`{"montoCentavos":[${c}]}`, opt), ['cuit']);
  assert.deepEqual(tipos(`{"montoCentavos":"${c}"}`, opt), ['cuit']);
  assert.deepEqual(tipos(`{"montoCentavos":${c}.0}`, opt), ['cuit']);
  assert.deepEqual(tipos(`{"montoCentavos":${c}e0}`, opt), ['cuit']);
  assert.deepEqual(tipos(`[{"a":1},{"b":{"x":1,"pagadoCentavos":${c}}}]`, opt), ['cuit']);
});

test('opt-in: las claves nunca se eximen y un CUIT en una clave sigue bloqueado', () => {
  assert.deepEqual(tipos(`{"${cuit('20')}":1}`, opt), ['cuit']);
  assert.deepEqual(tipos(`{"nombre":${cuit('20')}}`, opt), ['campo', 'cuit']);
  assert.deepEqual(tipos('{"nombre":1}', opt), ['campo']);
});

test('opt-in: miembros ocultos por claves duplicadas se ven', () => {
  const c = cuit('24');
  assert.deepEqual(tipos(`{"formula":"${c}","formula":"ok","montoCentavos":${c}}`, opt), ['cuit']);
  assert.deepEqual(tipos(`{"montoCentavos":${c},"montoCentavos":"${c}"}`, opt), ['cuit']);
});

test('opt-in: strings con corchetes y llaves no desordenan la pila', () => {
  assert.deepEqual(tipos(`{"a":"]}[{,","montoCentavos":${cuit('20')}}`, opt), []);
  assert.deepEqual(tipos(`{"a":"}","b":{"c":1},"codigo":${cuit('20')}}`, opt), ['cuit']);
});

// ---------- build real: contrato Gastos y metadata ----------
const SITE = join(dirname(fileURLToPath(import.meta.url)), '..');
let root;
let n = 0;
before(() => { root = mkdtempSync(join(tmpdir(), 'mirador-gastos-')); });
after(() => { if (root) rmSync(root, { recursive: true, force: true }); });

function build(files) {
  const dir = join(root, `caso-${++n}`);
  mkdirSync(dir);
  for (const f of ['astro.config.mjs', 'package.json', 'package-lock.json']) {
    if (existsSync(join(SITE, f))) cpSync(join(SITE, f), join(dir, f));
  }
  aislarCache(dir);
  mkdirSync(join(dir, 'src'));
  for (const e of readdirSync(join(SITE, 'src'))) {
    if (e === 'data') continue;
    cpSync(join(SITE, 'src', e), join(dir, 'src', e), { recursive: true });
  }
  symlinkSync(join(SITE, 'node_modules'), join(dir, 'node_modules'), 'dir');
  mkdirSync(join(dir, 'src', 'data'));
  for (const [nombre, v] of Object.entries(files)) {
    writeFileSync(join(dir, 'src', 'data', nombre), typeof v === 'string' ? v : JSON.stringify(v));
  }
  const r = spawnSync(process.execPath, [join(SITE, 'node_modules', 'astro', 'bin', 'astro.mjs'), 'build'], {
    cwd: dir, encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', CI: '1', NO_COLOR: '1' },
  });
  return { status: r.status, signal: r.signal, out: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
}
const ok = (nombre, files) => test(`válido: ${nombre}`, () => {
  const r = build(files);
  assert.equal(r.signal, null, r.out);
  assert.equal(r.status, 0, r.out);
});
const falla = (nombre, files, marcadores, noEco = []) => test(`falla: ${nombre}`, () => {
  const r = build(files);
  assert.equal(r.signal, null, r.out);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /Datos inválidos en src\/data/, r.out);
  for (const m of marcadores) assert.match(r.out, m, `falta ${m}.\n${r.out}`);
  for (const s of noEco) assert.ok(!r.out.includes(s), `el log repite ${s}`);
});

const comunes = () => ({
  fecha: '2026-12-09',
  fuente: { archivo: 'prueba-fixture.csv', fila: 2, paginaOficial: 'https://example.org/fuente' },
  fechaVerificacion: '2026-12-21',
});
const gasto = (o = {}) => ({
  tipo: 'AC', ejercicio: 2026, jurisdiccion_codigo: '1', unidad: 'U', programa: 'P', partida_principal: 'X',
  finalidad: 'F', funcion: 'G', unidad_monto: 'centavos',
  presupuestoVigenteCentavos: 100, compromisoCentavos: 50, devengadoCentavos: 40, pagadoCentavos: 30,
  ...comunes(), esCalculo: false, ...o,
});
const meta = (o = {}) => ({
  indicador: 'acumulados-devengado', paresComparados: 10, paresSinDevengado: 2, paresConBaja: 1, paresConBajaAlCentavo: 3,
  valoresNominales: 'Pesos corrientes, sin ajuste por inflación',
  ...comunes(), esCalculo: true, formula: 'a / b', ...o,
});
const sin = (o, k) => { const c = { ...o }; delete c[k]; return c; };
const reg = (i, campo) => new RegExp(`registro ${i}: esquema inválido, campo ${campo}\\b`);
const legacy = () => ({ montoCentavos: 100, ...comunes(), esCalculo: false });

ok('Gastos con nulos, EMAEE, montos con forma de CUIT en campos monetarios, metadata y legacy', {
  'g.json': [
    gasto(),
    gasto({ tipo: 'EMAEE', jurisdiccion_codigo: null, unidad: null, programa: null, partida_principal: null, finalidad: null, funcion: null }),
    gasto({ presupuestoVigenteCentavos: null, compromisoCentavos: null, devengadoCentavos: null, pagadoCentavos: null }),
    gasto({ presupuestoVigenteCentavos: 20000000001, pagadoCentavos: 27000000001, devengadoCentavos: 23000000001, compromisoCentavos: 24000000001 }),
    gasto({ esCalculo: true, formula: 'a - b' }),
  ],
  'm.json': meta(),
  'marcas.json': { indicador: 'marcas-gastos', umbral_e2: 50, marcas: [] },
  'totales.json': ['AC', 'EMAEE'].map((tipo) => ({
    tipo, ejercicio: 2026, indicador: 'totales-gastos', unidad_monto: 'centavos',
    presupuestoVigenteCentavos: tipo === 'AC' ? 20000000201 : 100,
    compromisoCentavos: tipo === 'AC' ? 24000000101 : 50,
    devengadoCentavos: tipo === 'AC' ? 23000000081 : 40,
    pagadoCentavos: tipo === 'AC' ? 27000000061 : 30,
    ...comunes(), esCalculo: true, formula: 'Suma de prueba.',
  })),
  'l.json': [legacy(), { ...legacy(), montoCentavos: 20000000001 }],
});

falla('Gastos inválido: campos, tipos y rangos', {
  'g.json': [
    gasto({ tipo: 'XX' }),                          // 1
    sin(gasto(), 'ejercicio'),                      // 2
    sin(gasto(), 'pagadoCentavos'),                 // 3
    gasto({ devengadoCentavos: 1.5 }),              // 4
    gasto({ compromisoCentavos: '10' }),            // 5
    gasto({ unidad_monto: 'pesos' }),               // 6
    sin(gasto(), 'unidad'),                         // 7 (nullable pero obligatorio)
    gasto({ funcion: 5 }),                          // 8
    { ...gasto(), extra: 1 },                       // 9
    gasto({ esCalculo: true }),                     // 10
    sin(gasto(), 'jurisdiccion_codigo'),            // 11
  ],
}, [reg(1, 'tipo'), reg(2, 'ejercicio'), reg(3, 'pagadoCentavos'), reg(4, 'devengadoCentavos'),
    reg(5, 'compromisoCentavos'), reg(6, 'unidad_monto'), reg(7, 'unidad'), reg(8, 'funcion'),
    /registro 9: .*no permitido/, reg(10, 'formula'), reg(11, 'jurisdiccion_codigo')]);

falla('metadata inválida: indicador, contadores, nominales, cálculo y fórmula', {
  'm.json': [
    meta({ indicador: 'otro' }),                    // 1
    meta({ paresComparados: -1 }),                  // 2
    meta({ paresConBaja: 1.5 }),                    // 3
    meta({ valoresNominales: 'Pesos constantes' }), // 4
    meta({ esCalculo: false }),                     // 5
    sin(meta(), 'formula'),                         // 6
    sin(meta(), 'paresComparados'),                 // 7
    sin(meta(), 'paresSinDevengado'),               // 8
    sin(meta(), 'paresConBajaAlCentavo'),           // 9
    meta({ paresSinDevengado: -1 }),                // 10
    meta({ paresConBajaAlCentavo: 1.5 }),           // 11
    meta({ paresConBaja: 4 }),                      // 12 paresConBaja > alCentavo
    meta({ paresConBajaAlCentavo: 9 }),             // 13 > comparados - sinDevengado
    meta({ paresSinDevengado: 11 }),                // 14 > comparados
  ],
}, [reg(1, 'indicador'), reg(2, 'paresComparados'), reg(3, 'paresConBaja'), reg(4, 'valoresNominales'),
    reg(5, 'esCalculo'), reg(6, 'formula'), reg(7, 'paresComparados'), reg(8, 'paresSinDevengado'),
    reg(9, 'paresConBajaAlCentavo'), reg(10, 'paresSinDevengado'), reg(11, 'paresConBajaAlCentavo'),
    reg(12, 'paresConBaja'), reg(13, 'paresConBajaAlCentavo'), reg(14, 'paresSinDevengado')]);

ok('metadata en los bordes de la cadena de desigualdades', {
  'm.json': meta({ paresComparados: 5, paresSinDevengado: 5, paresConBaja: 0, paresConBajaAlCentavo: 0 }),
  'n.json': meta({ paresComparados: 7, paresSinDevengado: 2, paresConBaja: 5, paresConBajaAlCentavo: 5 }),
});

falla('CUIT con forma de persona en campo no monetario de Gastos (código y id)', {
  'g.json': [gasto({ jurisdiccion_codigo: '20000000001' }), { ...gasto(), id: 20000000001 }],
}, [/CUIT de persona física/], ['20000000001']);

falla('monto con forma de CUIT anidado, repetido o como string no se exime', {
  'g.json': `[${JSON.stringify(gasto({ pagadoCentavos: '20000000001' }))}]`,
  'h.json': JSON.stringify(gasto()).replace('"pagadoCentavos":30', '"x":20000000001,"pagadoCentavos":30'),
  'i.json': JSON.stringify(gasto()).replace('"pagadoCentavos":30', '"d":{"pagadoCentavos":20000000001},"pagadoCentavos":30'),
}, [/CUIT de persona física/], ['20000000001']);
