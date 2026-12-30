// Carga del texto editorial (issue #57): JSON versionados en src/content/, validados con Zod y con el
// filtro de privacidad. No usa la colección `datos` ni el esquema de content.config.ts. Los campos son
// los que luego editará Decap (D-003). Las cifras no se escriben acá: son marcadores (editorial.mjs).
import { getCollection } from 'astro:content';
import { z } from 'astro/zod';
import { escanearPrivacidad } from './privacidad';
import { unirLista } from './editorial.mjs';
import { epec } from '../modulos/empresas-publicas/epec';
import { obtenerGastos } from '../modulos/gastos/datos';
import { formatoFecha, SIN_DATO } from '../modulos/gastos/modelo.mjs';
import { INDICADORES_POR_COLUMNA, INDICADORES_POR_ENTRADA } from '../modulos/empresas-publicas/indicadores.mjs';

const archivos = import.meta.glob('../content/**/*.json', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const noVacio = z.string().trim().min(1);
const urlHttps = z.url({ protocol: /^https$/ });
const fuenteYFecha = { fuente: noVacio, fecha: z.iso.date() };

const bloque = z.discriminatedUnion('tipo', [
  z.strictObject({ tipo: z.literal('seccion'), titulo: noVacio }),
  z.strictObject({ tipo: z.literal('parrafo'), texto: noVacio }),
  z.strictObject({ tipo: z.literal('nota'), texto: noVacio }),
  z.strictObject({ tipo: z.literal('lista'), items: z.array(noVacio).min(1) }),
]);
export const paginaSchema = z.strictObject({ titulo: noVacio, ...fuenteYFecha, bloques: z.array(bloque).min(1) });
export type Pagina = z.infer<typeof paginaSchema>;

export const ID_GLOSARIO = /^[a-z][a-z0-9-]*$/;
export const glosarioSchema = z.strictObject({
  id: z.string().regex(ID_GLOSARIO),
  // Sin enlaces: el título también es el texto del enlace del índice (no puede haber <a> anidados).
  // No `nombre`: el filtro de privacidad rechaza ese campo.
  titulo: noVacio.refine((t) => !t.includes(']('), 'el título no puede llevar enlaces'),
  modulo: z.enum(['Gastos', 'Empresas públicas']),
  definicion: noVacio,
  formula: noVacio,
  unidad: noVacio,
  fuenteOficial: noVacio,
  urlFuente: urlHttps.optional(),
  // Fuente de la definición cuando difiere de la fuente oficial del dato (las cuatro métricas: glosario de la Legislatura).
  fuenteDefinicion: z.strictObject({ texto: noVacio, url: urlHttps }).optional(),
  dondeSeUsa: noVacio,
  ...fuenteYFecha,
});
export type EntradaGlosario = z.infer<typeof glosarioSchema>;

function leer(ruta: string): { texto: string; json: unknown; archivo: string } {
  const archivo = `site/src/content/${ruta}.json`;
  const texto = archivos[`../content/${ruta}.json`];
  if (texto === undefined) throw new Error(`${archivo}: no existe`);
  return { texto, json: parsear(archivo, texto), archivo };
}

function parsear(archivo: string, texto: string): unknown {
  let json: unknown;
  try {
    json = JSON.parse(texto);
  } catch {
    throw new Error(`${archivo}: JSON inválido`);
  }
  const hallazgos = escanearPrivacidad(texto);
  if (hallazgos.length > 0) throw new Error(`${archivo}: chequeo de privacidad rechazado (${hallazgos.length} hallazgos)`);
  return json;
}

function validar<T>(esquema: z.ZodType<T>, archivo: string, json: unknown): T {
  const r = esquema.safeParse(json);
  if (!r.success) {
    const campos = r.error.issues.map((i) => i.path.join('.') || '(archivo)').join(', ');
    throw new Error(`${archivo}: esquema inválido (${campos})`);
  }
  return r.data;
}

let glosarioMemo: EntradaGlosario[] | undefined;
/** Las entradas del glosario, en orden Gastos y luego Empresas públicas, cada una en su archivo `<id>.json`. */
export function cargarGlosario(): EntradaGlosario[] {
  if (glosarioMemo) return glosarioMemo;
  const rutas = Object.keys(archivos).filter((r) => r.startsWith('../content/glosario/')).sort();
  const vistos = new Set<string>();
  const entradas = rutas.map((r) => {
    const ruta = r.slice('../content/'.length, -'.json'.length);
    const { json, archivo } = leer(ruta);
    const e = validar(glosarioSchema, archivo, json);
    if (ruta !== `glosario/${e.id}`) throw new Error(`${archivo}: el nombre del archivo debe ser el id`);
    if (vistos.has(e.id)) throw new Error(`${archivo}: id repetido`);
    vistos.add(e.id);
    return e;
  });
  const orden = { Gastos: 0, 'Empresas públicas': 1 };
  glosarioMemo = entradas.sort((a, b) => orden[a.modulo] - orden[b.modulo]); // estable: conserva el orden por archivo
  return glosarioMemo;
}

interface ItemEpec { id: string; fuentes: { documento: string; url: string; pagina?: string; referencia?: string }[] }

/** Entradas y filas de epec.json que usan un indicador (derivado de indicadores.mjs; sin duplicar el mapa). */
function itemsDeIndicador(indicador: string): { item: ItemEpec; bloque: { id: string; titulo: string } }[] {
  const porId = new Map<string, { item: ItemEpec; bloque: { id: string; titulo: string } }>();
  const tabla: { item: ItemEpec; bloque: { id: string; titulo: string } }[] = [];
  for (const b of epec.bloques) {
    const bloque = { id: b.id, titulo: b.titulo };
    for (const g of b.grupos) {
      for (const item of (g.tipo === 'tabla' ? g.filas : g.entradas) as ItemEpec[]) {
        porId.set(item.id, { item, bloque });
        if (g.tipo === 'tabla') tabla.push({ item, bloque });
      }
    }
  }
  const salida = Object.entries(INDICADORES_POR_ENTRADA as Record<string, string[]>)
    .filter(([, lista]) => lista.includes(indicador))
    .map(([id]) => {
      const x = porId.get(id);
      if (!x) throw new Error(`indicadores.mjs: la entrada ${id} no existe en epec.json`);
      return x;
    });
  if ((INDICADORES_POR_COLUMNA as string[]).includes(indicador)) salida.push(...tabla);
  return salida;
}

/** Bloques de la ficha de EPEC donde se muestran las entradas de un indicador. */
export function ubicacionesEpec(indicador: string): { id: string; titulo: string }[] {
  return [...new Map(itemsDeIndicador(indicador).map((x) => [x.bloque.id, x.bloque])).values()];
}

/** Fuentes oficiales que cita cada entrada (o fila) del indicador en epec.json, sin repetir. */
export function fuentesEpec(indicador: string) {
  const vistas = new Map<string, ItemEpec['fuentes'][number]>();
  for (const { item } of itemsDeIndicador(indicador)) {
    for (const f of item.fuentes) vistas.set(JSON.stringify([f.url, f.pagina ?? '', f.referencia ?? '', f.documento]), f);
  }
  return [...vistas.values()];
}

function contextoEpec() {
  const entradas = new Map<string, any>();
  const filas = new Map<string, any>();
  for (const b of epec.bloques) {
    for (const g of b.grupos) {
      if (g.tipo === 'tabla') for (const f of g.filas) filas.set(f.id, f);
      else for (const e of g.entradas) entradas.set(e.id, e);
    }
  }
  const buscar = (id: string) => {
    const x = entradas.get(id) ?? filas.get(id);
    if (!x) throw new Error(`id de EPEC inexistente (${id})`);
    return x;
  };
  return {
    valor: (id: string) => {
      const x = buscar(id);
      return typeof x.valor === 'string' ? x.valor : x.valores.join(' · ');
    },
    formula: (id: string) => {
      const x = buscar(id);
      if (typeof x.formula !== 'string') throw new Error(`la entrada ${id} no tiene fórmula`);
      return x.formula;
    },
    formulasFilas: () => [...filas.values()].map((f) => f.formula).join('; '),
  };
}

let valoresMemo: Promise<Record<string, string | number> | null> | undefined;
async function valoresGastos(): Promise<Record<string, string | number> | null> {
  const { vistas, meta } = await obtenerGastos();
  if (!meta || !vistas || vistas.length === 0) return null; // sin datos: las páginas lo avisan, sin ceros inventados
  const registros = (await getCollection('datos')).map((e) => e.data as Record<string, unknown>);
  const marcas = registros.find((d) => d.indicador === 'marcas-gastos');
  const fechas = (xs: string[]) => {
    const lista = [...new Set(xs)].sort().map((f) => formatoFecha(f));
    return lista.includes(SIN_DATO) ? undefined : unirLista(lista);
  };
  const cortes = vistas.map((v: any) => v.corte as string).sort();
  const verificaciones = vistas.flatMap((v: any) => v.fuentes.map((f: any) => f.fechaVerificacion as string));
  const m = meta as Record<string, any>;
  return {
    pares_comparados: m.paresComparados,
    pares_con_baja: m.paresConBaja,
    pares_con_baja_centavo: m.paresConBajaAlCentavo,
    pares_sin_devengado: m.paresSinDevengado,
    umbral_e2: (marcas as any)?.umbral_e2,
    nominales: m.valoresNominales,
    ultimo_corte: cargarFecha(cortes.at(-1)),
    verificacion: fechas(verificaciones) as string,
    ejercicios: unirLista([...new Set(vistas.map((v: any) => String(v.ejercicio)))].sort() as string[]),
  };
}
const cargarFecha = (f: string | undefined) => {
  const t = f === undefined ? SIN_DATO : formatoFecha(f);
  return t === SIN_DATO ? undefined : t;
};

/** Contexto de marcadores para un archivo de contenido. */
export async function contextoEditorial(archivo: string) {
  valoresMemo ??= valoresGastos();
  return {
    archivo,
    base: import.meta.env.BASE_URL,
    valores: (await valoresMemo) as Record<string, string | number> | null,
    epec: contextoEpec(),
    idsGlosario: new Set(cargarGlosario().map((g) => g.id)),
  };
}

/** Una página fija con su contexto de marcadores. `clave` es la ruta dentro de site/src/content/ sin `.json`. */
export async function cargarPagina(clave: string) {
  const { json, archivo } = leer(clave);
  return { pagina: validar(paginaSchema, archivo, json), ctx: await contextoEditorial(archivo) };
}

// ---------- Correcciones (archivo fuera de content/: Decap no lo edita) ----------
const ORIGENES = ['pipeline', 'fuente', 'archivo de datos de EPEC'] as const;
export const correccionSchema = z.strictObject({
  fecha: z.iso.date(),
  modulo: z.enum(['Gastos', 'Empresas públicas']),
  mostrabaAntes: noVacio,
  muestraAhora: noVacio,
  origen: z.enum(ORIGENES),
  pr: z.string().regex(/^https:\/\/github\.com\/crisesarmiento\/mirador-civico-cba\/pull\/[1-9]\d*$/, 'debe ser una PR de este repositorio'),
});
export const correccionesSchema = z.strictObject({ correcciones: z.array(correccionSchema) });
export type Correccion = z.infer<typeof correccionSchema>;

const correccionesCrudo = import.meta.glob('../correcciones.json', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
/** Correcciones públicas, la más reciente primero. */
export function cargarCorrecciones(): Correccion[] {
  const archivo = 'site/src/correcciones.json';
  const texto = correccionesCrudo['../correcciones.json'];
  if (texto === undefined) throw new Error(`${archivo}: no existe`);
  const { correcciones } = validar(correccionesSchema, archivo, parsear(archivo, texto));
  return [...correcciones].sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0));
}
