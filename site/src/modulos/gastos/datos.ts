// Adaptador Astro de Gastos: lee la colección `datos` (ya validada) y las dimensiones, y arma las vistas.
import { getCollection } from 'astro:content';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { contieneCuitPersonaFisica } from '../../lib/privacidad';
import { armarGastos, csvAObjetos } from './modelo.mjs';
import { asociarMarcas } from './marcas.mjs';

type Fila = Record<string, unknown> & { tipo: string; ejercicio: number };

// Se corre desde site/ (npm run build / test); las dimensiones viven en ../data/processed.
async function leerDimension(archivo: string): Promise<Record<string, string>[]> {
  try {
    return csvAObjetos(await readFile(path.resolve(process.cwd(), '../data/processed', archivo), 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; // sandbox sin CSV: el modelo cae al código
    throw new Error(`Gastos: no se pudo leer ${archivo}.`);
  }
}

async function cargar() {
  const entradas = (await getCollection('datos')).map((e) => e.data as Record<string, unknown>);
  const filas = entradas.filter((d) => 'tipo' in d && !('indicador' in d)) as Fila[];
  const meta = entradas.find((d) => d.indicador === 'acumulados-devengado');
  const totales = entradas.filter((d) => d.indicador === 'totales-gastos');
  // Sin filas o sin metadatos el modelo no publica vistas; tampoco se leen dimensiones.
  if (filas.length === 0 || !meta) return { ...armarGastos([], undefined), meta: undefined };
  // Con filas reales las marcas son obligatorias: un archivo ausente o repetido no se pasa por alto.
  // (Sin filas, como en los fixtures vacíos, no hay vistas y tampoco se exigen.)
  const registrosMarcas = entradas.filter((d) => d.indicador === 'marcas-gastos');
  if (registrosMarcas.length !== 1) {
    throw new Error(`Gastos: se esperaba un registro marcas-gastos y hay ${registrosMarcas.length}.`);
  }

  const jurisdicciones = await leerDimension('dim_jurisdiccion.csv');
  const partidas = await leerDimension('dim_partida.csv');
  // Los nombres de las dimensiones también pasan el chequeo de CUIT de persona física.
  for (const d of [...jurisdicciones, ...partidas]) {
    if (contieneCuitPersonaFisica(String(d.nombre))) throw new Error('Gastos: nombre de dimensión con CUIT de persona física.');
  }
  const base = armarGastos(filas, meta, totales, { jurisdicciones, partidas });
  return { nominales: base.nominales, vistas: asociarMarcas(base.vistas, registrosMarcas[0]), meta };
}

let memo: ReturnType<typeof cargar> | undefined;
/** { nominales, vistas, meta }; se carga una vez por build. */
export function obtenerGastos() {
  memo ??= cargar();
  return memo;
}
