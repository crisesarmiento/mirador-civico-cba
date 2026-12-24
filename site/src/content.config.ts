import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import type { Loader } from 'astro/loaders';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { CAMPOS_MONETARIOS, contieneCuitPersonaFisica, escanearPrivacidad } from './lib/privacidad';
import { validarDescargasGastos } from './lib/descargas-gastos';

// Contrato de la colección `datos` (guía Astro, paso 3).
const urlHttp = z.string().refine((s) => {
  try {
    const p = new URL(s).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
}, 'paginaOficial debe ser una URL http(s)');

// Piezas compartidas por los registros con una única fila de fuente.
const fuenteSchema = z
  .object({
    archivo: z.string().trim().min(1),
    fila: z.number().int().safe().positive(),
    paginaOficial: urlHttp,
  })
  .strict();
const comunes = { fecha: z.iso.date(), fuente: fuenteSchema, fechaVerificacion: z.iso.date() };
const calculo = { esCalculo: z.boolean(), formula: z.string().trim().min(1).optional() };
const exigeFormula = (d: { esCalculo: boolean; formula?: string | undefined }, ctx: z.RefinementCtx) => {
  if (d.esCalculo && d.formula === undefined) {
    ctx.addIssue({ code: 'custom', path: ['formula'], message: 'obligatoria cuando esCalculo es true' });
  }
};

// Legacy: un monto en centavos.
const datoBase = z.object({ montoCentavos: z.number().int().safe(), ...comunes, ...calculo }).strict();
export const datoSchema = datoBase.superRefine(exigeFormula);

// Fila de Gastos (AC / EMAEE): todos los campos obligatorios; dimensiones y montos admiten null.
const centavos = z.number().int().safe().nullable();
const montosGastos = {
  presupuestoVigenteCentavos: centavos,
  compromisoCentavos: centavos,
  devengadoCentavos: centavos,
  pagadoCentavos: centavos,
};
const dimension = z.string().trim().min(1).nullable();
const gastoBase = z
  .object({
    tipo: z.enum(['AC', 'EMAEE']),
    ejercicio: z.number().int().safe().positive(),
    jurisdiccion_codigo: dimension,
    unidad: dimension,
    programa: dimension,
    partida_principal: dimension,
    finalidad: dimension,
    funcion: dimension,
    unidad_monto: z.literal('centavos'),
    ...montosGastos,
    ...comunes,
    ...calculo,
  })
  .strict();
export const gastoSchema = gastoBase.superRefine(exigeFormula);

const totalesSchema = gastoBase.pick({ tipo: true, ejercicio: true, unidad_monto: true }).extend({
  indicador: z.literal('totales-gastos'),
  ...montosGastos,
  ...comunes,
  esCalculo: z.literal(true),
  formula: z.string().trim().min(1),
});

// Metadatos del indicador de acumulados devengados: siempre un cálculo, con fórmula.
const metadataBase = z
  .object({
    indicador: z.literal('acumulados-devengado'),
    paresComparados: z.number().int().safe().nonnegative(),
    paresSinDevengado: z.number().int().safe().nonnegative(),
    paresConBaja: z.number().int().safe().nonnegative(),
    paresConBajaAlCentavo: z.number().int().safe().nonnegative(),
    valoresNominales: z.literal('Pesos corrientes, sin ajuste por inflación'),
    ...comunes,
    esCalculo: z.literal(true),
    formula: z.string().trim().min(1),
  })
  .strict();
// paresComparados incluye los pares sin devengado (null); paresConBaja es en pesos enteros redondeados.
export const metadataSchema = metadataBase.superRefine((d, ctx) => {
  const msg = 'debe cumplir paresConBaja <= paresConBajaAlCentavo <= paresComparados - paresSinDevengado';
  if (d.paresSinDevengado > d.paresComparados) {
    ctx.addIssue({ code: 'custom', path: ['paresSinDevengado'], message: 'no puede superar paresComparados' });
  } else if (d.paresConBaja > d.paresConBajaAlCentavo) {
    ctx.addIssue({ code: 'custom', path: ['paresConBaja'], message: msg });
  } else if (d.paresConBajaAlCentavo > d.paresComparados - d.paresSinDevengado) {
    ctx.addIssue({ code: 'custom', path: ['paresConBajaAlCentavo'], message: msg });
  }
});

// Las marcas citan una o varias filas del CSV procesado sin duplicar montos.
const textoMarca = z.string().trim().min(1);
const claveMarca = (partes: number) => textoMarca.refine(
  (s) => s.split('|').length === partes && /^(AC|EMAEE)\|[1-9]\d*\|/.test(s),
  'clave de Gastos inválida',
);
const camposMarca = {
  calculo: textoMarca.refine(
    (s) => !/Esto es una anomalía en los datos, no una acusación\./i.test(s),
    'la nota de anomalía se agrega en la vista',
  ),
  corte: z.iso.date(),
  fechaVerificacion: z.iso.date(),
  fuente: z.object({
    archivo: z.array(textoMarca),
    filas: z.array(z.number().int().safe().positive()).min(1),
    paginaOficial: urlHttp,
  }).strict(),
  formula: textoMarca,
};
const camposPrograma = {
  ...camposMarca,
  alcance: z.literal('programa'),
  clave: claveMarca(4),
  filasPrograma: z.number().int().safe().positive(),
};
const marcaSchema = z.discriminatedUnion('id', [
  z.object({ ...camposMarca, id: z.literal('PD'), alcance: z.literal('fila'), clave: claveMarca(8) }).strict(),
  z.object({ ...camposPrograma, id: z.literal('E1'), sin_vigente: z.literal(true).optional() }).strict(),
  z.object({ ...camposPrograma, id: z.literal('E2') }).strict(),
]).superRefine((m, ctx) => {
  const cantidad = m.alcance === 'fila' ? 1 : m.filasPrograma;
  if (m.fuente.filas.length !== cantidad || new Set(m.fuente.filas).size !== cantidad) {
    ctx.addIssue({ code: 'custom', path: ['fuente', 'filas'], message: 'debe citar cada fila del cálculo una vez' });
  }
  if (m.fechaVerificacion < m.corte) {
    ctx.addIssue({ code: 'custom', path: ['fechaVerificacion'], message: 'no puede ser anterior al corte' });
  }
});
export const marcasSchema = z.object({
  indicador: z.literal('marcas-gastos'),
  umbral_e2: z.number().gt(0).lt(100),
  marcas: z.array(marcaSchema),
}).strict();

// Claves propias de cada variante, derivadas de los esquemas (no se reescriben a mano).
const propias = (shape: object): string[] =>
  Object.keys(shape).filter((k) => !(k in comunes) && !(k in calculo));
const CLAVES_GASTO = propias(gastoBase.shape);
const CLAVES_META = propias(metadataBase.shape);

// La lista de campos monetarios de privacidad debe coincidir con los montos de los esquemas.
{
  const esperados = [
    ...Object.keys(datoBase.shape).filter((k) => k.endsWith('Centavos')),
    ...Object.keys(gastoBase.shape).filter((k) => k.endsWith('Centavos')),
  ].sort();
  if (JSON.stringify(esperados) !== JSON.stringify([...CAMPOS_MONETARIOS].sort())) {
    throw new Error('CAMPOS_MONETARIOS no coincide con los montos de los esquemas');
  }
}

export const registroSchema = z.union([datoSchema, gastoSchema, metadataSchema, marcasSchema, totalesSchema]);

// Elige la variante por presencia de campos propios (no por valores) para diagnosticar contra una sola.
export function validarRegistro(r: unknown) {
  if (typeof r === 'object' && r !== null && !Array.isArray(r)) {
    const claves = Object.keys(r);
    if (('indicador' in r && r.indicador === 'marcas-gastos') || 'marcas' in r || 'umbral_e2' in r) {
      return marcasSchema.safeParse(r);
    }
    if ('indicador' in r && r.indicador === 'totales-gastos') return totalesSchema.safeParse(r);
    if (claves.some((k) => CLAVES_META.includes(k))) return metadataSchema.safeParse(r);
    if (claves.some((k) => CLAVES_GASTO.includes(k))) return gastoSchema.safeParse(r);
  }
  return datoSchema.safeParse(r);
}

// Diagnóstico seguro: sólo claves del propio esquema y mensajes fijos, nunca valores de entrada.
function resumir(error: z.ZodError): string[] {
  return error.issues.map((i) => {
    const campo = i.path.length ? i.path.join('.') : '(registro)';
    const msg =
      i.code === 'custom' ? i.message
      : i.code === 'invalid_type' ? 'tipo incorrecto o ausente'
      : i.code === 'invalid_format' ? 'formato inválido'
      : i.code === 'too_small' ? 'vacío o fuera de rango'
      : i.code === 'too_big' ? 'fuera de rango'
      : i.code === 'unrecognized_keys' ? `${i.keys.length} campo(s) no permitido(s)`
      : 'valor inválido';
    return `campo ${campo}: ${msg}`;
  });
}

// Lista archivos de src/data/**; rechaza enlaces simbólicos y entradas no regulares antes de leer.
async function listar(dir: string, base: string, out: string[], errores: string[]): Promise<void> {
  const entradas = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (entradas === null) {
    errores.push('no se pudo listar una carpeta de src/data');
    return;
  }
  for (const en of entradas) {
    const abs = path.join(dir, en.name);
    const rel = path.relative(base, abs).split(path.sep).join('/');
    if (en.isDirectory()) await listar(abs, base, out, errores);
    else if (en.isFile()) out.push(rel);
    else errores.push(`entrada ${out.length + errores.length + 1} no es un archivo regular (enlace simbólico u otro tipo)`);
  }
}

const datosLoader: Loader = {
  name: 'datos-json',
  async load({ store, config, generateDigest }) {
    await validarDescargasGastos(fileURLToPath(new URL('./gastos/descargas/', config.publicDir)));
    const base = fileURLToPath(new URL('./data', config.srcDir));
    store.clear();
    let st;
    try {
      st = await lstat(base);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; // sin datos: colección vacía
      throw new Error('Datos inválidos: no se pudo acceder a src/data');
    }
    if (!st.isDirectory()) throw new Error('Datos inválidos: src/data no es una carpeta regular');

    const archivos: string[] = [];
    const errores: string[] = [];
    await listar(base, base, archivos, errores);
    archivos.sort(); // orden estable: el ordinal no depende del contenido del nombre
    let n = 0;
    for (const rel of archivos) {
      n++;
      const ref = `archivo ${n}`; // nunca se imprime la ruta ni el nombre
      if (contieneCuitPersonaFisica(rel)) {
        errores.push(`${ref}: CUIT de persona física en el nombre o la ruta`);
        continue;
      }
      if (!rel.endsWith('.json')) {
        errores.push(`${ref}: no es un archivo .json`);
        continue;
      }
      let texto: string;
      try {
        texto = await readFile(path.join(base, rel), 'utf8');
      } catch {
        errores.push(`${ref}: no se pudo leer`);
        continue;
      }
      let crudo: unknown;
      try {
        crudo = JSON.parse(texto);
      } catch {
        errores.push(`${ref}: archivo JSON inválido`);
        continue;
      }
      // Opt-in: sólo este loader exime enteros seguros en campos monetarios exactos de la raíz del registro.
      const hallazgos = escanearPrivacidad(texto, { camposMonetarios: CAMPOS_MONETARIOS });
      if (hallazgos.length > 0) {
        for (const h of hallazgos) {
          errores.push(`${ref}, línea ${h.linea}: ${h.tipo === 'cuit' ? 'CUIT de persona física (prefijo 20/23/24/27)' : 'campo de persona no permitido'}`);
        }
        continue;
      }
      const lista = Array.isArray(crudo) ? crudo : [crudo];
      lista.forEach((r, i) => {
        const res = validarRegistro(r);
        if (res.success) {
          store.set({ id: `${n}#${i}`, data: res.data, digest: generateDigest(res.data) });
        } else {
          for (const l of resumir(res.error)) errores.push(`${ref}, registro ${i + 1}: esquema inválido, ${l}`);
        }
      });
    }
    if (errores.length > 0) throw new Error(`Datos inválidos en src/data:\n${errores.join('\n')}`);
  },
};

export const collections = {
  datos: defineCollection({ loader: datosLoader, schema: registroSchema }),
};
