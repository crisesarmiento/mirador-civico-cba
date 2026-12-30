// Marcas PD, E1 y E2 de Gastos (issue #49). Módulo standalone: sin astro:content, importable desde node:test.
// Astro NO evalúa marcas ni umbrales: el export de Python ya decidió cuáles hay. Acá solo se
// valida que cada marca apunte exactamente a una fila (PD) o a un programa completo (E1/E2),
// se asocia con las vistas ya armadas y se prepara lo que muestran los componentes.
import { createHash } from 'node:crypto';
import { URL_REPORTE } from '../../lib/glosario.mjs';

export const NOTA_ANOMALIA = 'Esto es una anomalía en los datos, no una acusación.';
// Nota de PD (docs/criterios-observaciones.md): prefijo + frase propia + sufijo;
// `${PREFIJO} ${NOTA_ANOMALIA} ${SUFIJO}` es el texto literal de los docs.
export const NOTA_PD_PREFIJO =
  'En los archivos oficiales, el pagado acumulado de esta fila supera al devengado acumulado. En general se paga lo que ya se devengó, así que lo esperable es que el pagado sea igual o menor. La diferencia puede venir de cómo la fuente registra o corta los datos, y con estos archivos no la podemos explicar.';
export const NOTA_PD_SUFIJO = 'Fuente: transparencia.cba.gov.ar, ejecuciones presupuestarias.';

export const URL_CRITERIOS = 'https://github.com/crisesarmiento/mirador-civico-cba/blob/main/docs/criterios-observaciones.md';
// Destino de «Avisá en Issues» en site/: la plantilla de reporte (el enlace de web/ no cambia).
export const URL_ISSUES = URL_REPORTE;
export const SIN_ARCHIVO = 'archivo de la corrida no informado';
export const ANCLAS = { PD: 'pagado-mayor-que-devengado', E1: 'e1', E2: 'e2' };
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const fallar = (msg) => { throw new Error(`Marcas de Gastos: ${msg}`); };

// ---------- Claves (mismo contrato que export_site.py / docs/criterios-observaciones.md) ----------

/** Código de finalidad/función: texto antes de « - »; «None - (en blanco)» y «None - None» no tienen código. */
export function codigoDe(valor) {
  if (typeof valor !== 'string') return '';
  if (valor === 'None - (en blanco)' || valor === 'None - None') return '';
  const i = valor.indexOf(' - ');
  return i === -1 ? '' : valor.slice(0, i);
}
const t = (v) => (v === null || v === undefined ? '' : String(v));
/** tipo|ejercicio|jur_codigo|unidad|programa|partida_codigo|finalidad_cod|funcion_cod */
export const claveFila = (f) =>
  [f.tipo, f.ejercicio, f.jurisdiccion_codigo, f.unidad, f.programa, f.partida_principal, codigoDe(f.finalidad), codigoDe(f.funcion)].map(t).join('|');
/** tipo|ejercicio|jur_codigo|programa */
export const clavePrograma = (f) => [f.tipo, f.ejercicio, f.jurisdiccion_codigo, f.programa].map(t).join('|');

const hash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 10);
/**
 * Anclas de un caso. Todas salen de la clave canónica, nunca de la línea del CSV ni de un índice.
 *  - `ancla` (canónica, enlace permanente en la ficha de su programa): `pd-<hash de la clave>`, `e1`, `e2`.
 *  - `local` (única en cualquier ficha): PD igual que la canónica; E1/E2 `e1-<hash>` / `e2-<hash>`,
 *    porque una ficha de jurisdicción o de partida puede reunir varios programas.
 */
export const anclaCaso = (id, clave) => {
  const h = hash(clave);
  return id === 'PD' ? { ancla: `pd-${h}`, local: `pd-${h}` } : { ancla: id.toLowerCase(), local: `${id.toLowerCase()}-${h}` };
};
/** Id que lleva el caso dentro de la ficha que lo muestra: el canónico solo en la ficha de su programa. */
export const idEn = (item, dimension) => (dimension === 'programas' ? item.ancla : item.anchor);
export const anclaFila = (f) => `fila-${f.fuente?.fila}`;

// ---------- Textos ----------

/** 50 -> «50»; 50.5 -> «50,5». */
export const formatoUmbral = (u) => String(u).replace('.', ',');
export const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
export const mesDeCorte = (corte) => MESES[Number(String(corte).slice(5, 7)) - 1] ?? '';

/** Nombre de la marca sin alcance (leyendas y resúmenes). */
export function nombreCriterio(id, umbral) {
  if (id === 'PD') return 'Pagado mayor que devengado';
  if (id === 'E1') return 'Devengado mayor que el vigente';
  return `Devengó menos del ${formatoUmbral(umbral)} % del vigente`;
}
/** Texto del chip: «Fila · …» o «Programa · …». */
export function etiquetaMarca(marca, umbral) {
  if (marca.id === 'PD') return 'Fila · Pagado mayor que devengado';
  if (marca.id === 'E1') return marca.sin_vigente ? 'Programa · Devengado sin crédito vigente' : 'Programa · Devengado mayor que el vigente';
  return `Programa · ${nombreCriterio('E2', umbral)}`;
}
export function criterioMarca(marca, umbral) {
  if (marca.id === 'PD') return 'En la fila, el pagado acumulado es mayor que el devengado acumulado del mismo corte, comparados al centavo.';
  if (marca.id === 'E1') return 'En el programa, la suma del devengado es mayor que la suma del presupuesto vigente (cortes de cierre).';
  return `En el programa, la suma del devengado es menor que el ${formatoUmbral(umbral)} % de la suma del presupuesto vigente (cortes de cierre).`;
}
/** Nombre del XLSX después de «::»; varios unidos con «; »; sin dato, el texto fijo. */
export function archivosDe(marca) {
  const nombres = (marca.fuente?.archivo ?? []).map((a) => String(a).split('::').pop().trim()).filter(Boolean);
  return nombres.length ? nombres.join('; ') : SIN_ARCHIVO;
}

// ---------- Etiquetas de dimensiones ya leídas (nombre si existe, si no el código) ----------

/** { jur: {codigo: «101 · Nombre»}, part: {codigo: «01 · Nombre»} } desde las entidades de la vista. */
export function etiquetasDe(vista) {
  const mapa = (lista, campo) => {
    const out = {};
    for (const e of lista ?? []) {
      const c = e.filas?.[0]?.[campo];
      if (c !== null && c !== undefined) out[c] = e.nombre;
    }
    return out;
  };
  return { jur: mapa(vista.entidades?.jurisdicciones, 'jurisdiccion_codigo'), part: mapa(vista.entidades?.partidas, 'partida_principal') };
}

// ---------- Asociación ----------

function indexar(vista) {
  const filas = new Map();
  const empujar = (m, k, f) => (m.has(k) ? m.get(k).push(f) : m.set(k, [f]));
  for (const f of vista.filas) { empujar(filas, claveFila(f), f); }
  const fichas = new Map(); // clave de programa -> fichas de programa que la comparten (debe ser exactamente una)
  for (const e of vista.entidades.programas) if (e.filas.length) empujar(fichas, clavePrograma(e.filas[0]), e);
  return { filas, fichas, etiquetas: etiquetasDe(vista) };
}

const mismas = (a, b) => a.length === b.length && new Set(a).size === a.length && b.every((x) => a.includes(x));

/**
 * vistas: salida de armarGastos. registro: registro `marcas-gastos` de la colección (ya con el esquema).
 * Devuelve las vistas con `etiquetas` y `marcas`:
 *   { umbral, cierre, pd: [item], e1: [item], e2: [item], filasE1, filasE2,
 *     porFila: { [líneaCSV]: { pd: item|null, programa: [item] } }, porPrograma: { [clave]: [item] } }
 * Falla (no ignora) si una marca no apunta exactamente a una fila o a un programa completo.
 */
export function asociarMarcas(vistas, registro) {
  // El shape (tipos, alcance, umbral, fuente) ya lo validó el esquema Zod; acá solo se valida la asociación.
  const umbral = registro.umbral_e2;

  const ctx = new Map(vistas.map((v) => [`${v.tipo}|${v.ejercicio}`, {
    ...indexar(v),
    marcas: { umbral, cierre: String(v.corte).slice(5, 7) === '12', pd: [], e1: [], e2: [], filasE1: 0, filasE2: 0, porFila: {}, porPrograma: {} },
  }]));
  const usadas = new Set();
  const anclas = new Map(); // `${vista}|${ancla local}` -> clave: dos claves distintas con el mismo hash se rechazan

  registro.marcas.forEach((m, i) => {
    const n = `marca ${i + 1}`;
    const esPrograma = m.alcance === 'programa';
    const [tipo, ejercicio] = String(m.clave).split('|');
    const c = ctx.get(`${tipo}|${ejercicio}`);
    if (!c) fallar(`${n}: no hay una vista para su tipo y ejercicio.`);
    const lineas = m.fuente.filas;

    let filas;
    if (!esPrograma) {
      // Clave única estricta: la línea del CSV solo prueba procedencia, no desambigua.
      const cand = c.filas.get(m.clave) ?? [];
      if (cand.length !== 1) fallar(`${n}: su clave debe apuntar a exactamente una fila (${cand.length}).`);
      if (!mismas(lineas, [cand[0].fuente?.fila])) fallar(`${n}: la línea citada no es la de la fila.`);
      filas = cand;
    } else {
      const fichas = c.fichas.get(m.clave) ?? [];
      if (fichas.length !== 1) fallar(`${n}: su clave debe apuntar a exactamente una ficha de programa (${fichas.length}).`);
      filas = fichas[0].filas;
      if (filas.length !== m.filasPrograma) fallar(`${n}: filasPrograma no coincide con las filas del programa.`);
      if (!mismas(lineas, filas.map((f) => f.fuente?.fila))) fallar(`${n}: las líneas citadas no son las del programa completo.`);
    }
    if (filas.some((f) => f.fecha !== m.corte)) fallar(`${n}: el corte no coincide con el de sus filas.`);
    const unica = esPrograma ? `${m.id}|${m.clave}` : `PD|${filas[0].fuente.fila}|${m.clave}`;
    if (usadas.has(unica)) fallar(`${n}: marca repetida.`);
    usadas.add(unica);

    const f0 = filas[0];
    const ficha = c.fichas.get(clavePrograma(f0))?.[0];
    if (!ficha?.slug) fallar(`${n}: no hay una ficha de programa para publicar el caso.`);
    const { ancla, local } = anclaCaso(m.id, m.clave);
    const claveAncla = `${tipo}|${ejercicio}|${local}`;
    if (anclas.has(claveAncla)) fallar(`${n}: el identificador ${local} ya lo usa otro caso (colisión de hash).`);
    anclas.set(claveAncla, m.clave);
    const item = {
      id: m.id,
      marca: m,
      etiqueta: etiquetaMarca(m, umbral),
      ancla, // canónica: se combina con la ruta de la ficha del programa (ver rutaMarca en rutas.ts)
      anchor: local, // id dentro de cualquier otra ficha (jurisdicción, partida)
      programa: {
        slug: ficha.slug,
        nombre: typeof f0.programa === 'string' && f0.programa.trim() ? f0.programa : 'Sin dato',
        jurisdiccion: f0.jurisdiccion_codigo == null ? 'Sin dato' : (c.etiquetas.jur[f0.jurisdiccion_codigo] ?? String(f0.jurisdiccion_codigo)),
        filas: filas.length,
      },
      partida: f0.partida_principal == null ? 'Sin dato' : (c.etiquetas.part[f0.partida_principal] ?? String(f0.partida_principal)),
    };
    const mk = c.marcas;
    if (m.id === 'PD') {
      mk.pd.push(item);
      (mk.porFila[f0.fuente.fila] ??= { pd: null, programa: [] }).pd = item;
    } else {
      mk[m.id === 'E1' ? 'e1' : 'e2'].push(item);
      mk[m.id === 'E1' ? 'filasE1' : 'filasE2'] += filas.length;
      (mk.porPrograma[m.clave] ??= []).push(item);
      for (const f of filas) (mk.porFila[f.fuente.fila] ??= { pd: null, programa: [] }).programa.push(item);
    }
  });

  return vistas.map((v) => {
    const c = ctx.get(`${v.tipo}|${v.ejercicio}`);
    return { ...v, etiquetas: c.etiquetas, marcas: c.marcas };
  });
}
