import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import type { Loader } from 'astro/loaders';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { contieneCuitPersonaFisica, escanearPrivacidad } from './lib/privacidad';

// Contrato de la colección `datos` (guía Astro, paso 3).
const urlHttp = z.string().refine((s) => {
  try {
    const p = new URL(s).protocol;
    return p === 'http:' || p === 'https:';
  } catch {
    return false;
  }
}, 'paginaOficial debe ser una URL http(s)');

export const datoSchema = z
  .object({
    montoCentavos: z.number().int().safe(),
    fecha: z.iso.date(),
    fuente: z
      .object({
        archivo: z.string().trim().min(1),
        fila: z.number().int().safe().positive(),
        paginaOficial: urlHttp,
      })
      .strict(),
    fechaVerificacion: z.iso.date(),
    esCalculo: z.boolean(),
    formula: z.string().trim().min(1).optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.esCalculo && d.formula === undefined) {
      ctx.addIssue({ code: 'custom', path: ['formula'], message: 'obligatoria cuando esCalculo es true' });
    }
  });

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
      const hallazgos = escanearPrivacidad(texto);
      if (hallazgos.length > 0) {
        for (const h of hallazgos) {
          errores.push(`${ref}, línea ${h.linea}: ${h.tipo === 'cuit' ? 'CUIT de persona física (prefijo 20/23/24/27)' : 'campo de persona no permitido'}`);
        }
        continue;
      }
      const lista = Array.isArray(crudo) ? crudo : [crudo];
      lista.forEach((r, i) => {
        const res = datoSchema.safeParse(r);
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
  datos: defineCollection({ loader: datosLoader, schema: datoSchema }),
};
