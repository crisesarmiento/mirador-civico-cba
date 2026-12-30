// Armado de rutas de Gastos. Todas cuelgan de BASE_URL, con barra final.
import { enlaceGlosario } from '../../lib/glosario.mjs';

const raiz = import.meta.env.BASE_URL.replace(/\/+$/, '');

export const DIMENSIONES = {
  jurisdicciones: { titulo: 'Jurisdicciones', singular: 'Jurisdicción' },
  programas: { titulo: 'Programas', singular: 'Programa' },
  partidas: { titulo: 'Partidas', singular: 'Partida' },
} as const;

export type Dimension = keyof typeof DIMENSIONES;
export const DIMENSION_CLAVES = Object.keys(DIMENSIONES) as Dimension[];

export const rutaInicio = () => `${raiz}/`;
export const rutaGastos = () => `${raiz}/gastos/`;
export const rutaEjercicio = (e: number | string) => `${raiz}/gastos/${e}/`;
export const rutaTipo = (e: number | string, tipo: string) => `${raiz}/gastos/${e}/${tipo.toLowerCase()}/`;
export const rutaLista = (e: number | string, tipo: string, d: string) =>
  `${raiz}/gastos/${e}/${tipo.toLowerCase()}/${d}/`;
export const rutaFicha = (e: number | string, tipo: string, d: string, slug: string) =>
  `${raiz}/gastos/${e}/${tipo.toLowerCase()}/${d}/${slug}/`;

export const rutaLimites = () => `${raiz}/gastos/limites/`;
/** Enlace al indicador del glosario: /glosario/#<id>, con BASE_URL. */
export const rutaGlosario = (id: string): string => enlaceGlosario(import.meta.env.BASE_URL, id);

export const rutaEpec = () => `${raiz}/empresas-publicas/epec/`;

// Descargas CSV (generadas por export_site.py, fuera del peso de las páginas) e indicador.
export const rutaDescargas = (nombre: string) => `${raiz}/gastos/descargas/${nombre}`;
const sufijo = (v: { tipo: string; ejercicio: number | string }) => `${v.tipo.toLowerCase()}-${v.ejercicio}`;
export const rutaCsvGastos = (v: { tipo: string; ejercicio: number | string }) => rutaDescargas(`gastos-${sufijo(v)}.csv`);
export const rutaCsvMarcas = (v: { tipo: string; ejercicio: number | string }) => rutaDescargas(`marcas-${sufijo(v)}.csv`);
export const rutaCsvTotales = () => rutaDescargas('totales.csv');
export const rutaCsvAcumulados = () => rutaDescargas('acumulados-devengado.csv');
export const rutaIndicador = () => `${raiz}/gastos/indicadores/acumulados-devengado/`;

/** Enlace permanente de un caso: ficha de su programa + ancla determinista (#e1, #e2, #pd-<hash>). */
export const rutaMarca = (item: any): string => {
  const [tipo, ejercicio] = String(item.marca.clave).split('|');
  return `${rutaFicha(ejercicio, tipo, 'programas', item.programa.slug)}#${item.ancla}`;
};

// Cantidad: acepta lista de filas o un número ya contado.
export const contar = (x: unknown): number => (Array.isArray(x) ? x.length : Number(x) || 0);

// «Pesos corrientes, sin ajuste por inflación» (valor crudo de metadata) -> frase visible.
export const rotuloNominales = (n: string): string => {
  const t = n.trim().replace(/\.+$/, '');
  return `Valores nominales en ${t.charAt(0).toLowerCase()}${t.slice(1)}`;
};

// Jurisdicción de un programa: nombre oficial ya resuelto si existe; si no, el código de su primera fila.
export const jurisdiccionDe = (vista: any, entidad: any): string => {
  const codigo = entidad.filas?.[0]?.jurisdiccion_codigo;
  if (codigo === null || codigo === undefined || String(codigo).trim() === '') return 'Sin dato';
  const c = String(codigo);
  const hallada = vista.entidades.jurisdicciones.find((j: any) => j.nombre === c || String(j.nombre).startsWith(`${c} · `));
  return hallada ? hallada.nombre : c;
};

/** Entero con puntos de miles: 16202 -> «16.202». */
export const conMiles = (n: number): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
