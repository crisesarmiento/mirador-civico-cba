// Adaptador Astro de Gastos: lee la colección `datos` (ya validada) y las dimensiones, y arma las vistas.
import { getCollection } from 'astro:content';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { contieneCuitPersonaFisica } from '../../lib/privacidad';
import { armarGastos, csvAObjetos } from './modelo.mjs';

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
  const filas = entradas.filter((d) => 'tipo' in d && 'ejercicio' in d) as Fila[];
  const meta = entradas.find((d) => d.indicador === 'acumulados-devengado');
  // Sin filas o sin metadatos el modelo no publica vistas; tampoco se leen dimensiones.
  if (filas.length === 0 || !meta) return armarGastos([], undefined);

  const jurisdicciones = await leerDimension('dim_jurisdiccion.csv');
  const partidas = await leerDimension('dim_partida.csv');
  // Los nombres de las dimensiones también pasan el chequeo de CUIT de persona física.
  for (const d of [...jurisdicciones, ...partidas]) {
    if (contieneCuitPersonaFisica(String(d.nombre))) throw new Error('Gastos: nombre de dimensión con CUIT de persona física.');
  }
  return armarGastos(filas, meta, { jurisdicciones, partidas });
}

let memo: ReturnType<typeof cargar> | undefined;
/** { nominales, vistas }; se calcula una vez por build. */
export function obtenerGastos() {
  memo ??= cargar();
  return memo;
}
