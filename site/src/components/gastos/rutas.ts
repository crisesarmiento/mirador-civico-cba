// Armado de rutas de Gastos. Todas cuelgan de BASE_URL, con barra final.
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
