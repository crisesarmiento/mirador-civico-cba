// Texto editorial (issue #57, §1.2): marcadores {nombre} reemplazados en el build, enlaces y negrita mínimos.
// Módulo puro, sin Astro: importable desde node:test. Todo valor insertado se escapa como texto HTML.
import { enlaceGlosario, rutaInterna } from './glosario.mjs';

export const AVISO_SIN_DATOS = 'Sin datos de Gastos publicados.';
export const MARCADORES_GASTOS = [
  'pares_comparados', 'pares_con_baja', 'pares_con_baja_centavo', 'pares_sin_devengado',
  'umbral_e2', 'nominales', 'ultimo_corte', 'verificacion', 'ejercicios',
];

/** El marcador es de Gastos y no hay datos de Gastos en este build. */
export class SinDatosGastos extends Error {}

export const escapar = (s) => String(s)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

export const conMiles = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** Enteros con punto de miles; otros números con coma decimal; el texto queda como viene. */
export function formatearValor(v) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return undefined;
    return Number.isInteger(v) ? conMiles(v) : String(v).replace('.', ',');
  }
  return v;
}

/** Une una lista: «a», «a y b», «a, b y c». */
export const unirLista = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}`);

/**
 * ctx = {
 *   archivo,                // para los mensajes de error
 *   base,                   // BASE_URL
 *   valores,                // { marcador: número | texto } o null si no hay datos de Gastos
 *   epec,                   // { valor(id), formula(id), formulasFilas() } (lanzan si el id no existe)
 *   idsGlosario,            // Set opcional para validar enlaces glosario:<id>
 * }
 */
function valorDe(nombre, ctx) {
  const donde = `${ctx.archivo}: marcador {${nombre}}`;
  let v;
  if (nombre.startsWith('epec:') || nombre.startsWith('epec-formula:')) {
    const [clase, id] = [nombre.slice(0, nombre.indexOf(':')), nombre.slice(nombre.indexOf(':') + 1)];
    try {
      v = clase === 'epec' ? ctx.epec.valor(id) : ctx.epec.formula(id);
    } catch (e) {
      throw new Error(`${donde}: ${e.message}`);
    }
  } else if (nombre === 'epec-formulas-filas') {
    v = ctx.epec.formulasFilas();
  } else if (MARCADORES_GASTOS.includes(nombre)) {
    if (!ctx.valores) throw new SinDatosGastos(`${donde}: sin datos de Gastos`);
    v = formatearValor(ctx.valores[nombre]);
  } else {
    throw new Error(`${donde}: marcador desconocido`);
  }
  v = formatearValor(v);
  if (v === undefined || v === null || String(v).trim() === '') throw new Error(`${donde}: sin valor`);
  return String(v);
}

function destino(dest, ctx) {
  const donde = `${ctx.archivo}: enlace (${dest})`;
  if (dest.startsWith('glosario:')) {
    const id = dest.slice('glosario:'.length);
    if (ctx.idsGlosario && !ctx.idsGlosario.has(id)) throw new Error(`${donde}: indicador del glosario inexistente`);
    return { href: enlaceGlosario(ctx.base, id), externo: false };
  }
  if (/^\/(?!\/)/.test(dest)) return { href: rutaInterna(ctx.base, dest), externo: false };
  if (/^https:\/\/[^\s"<>]+$/.test(dest)) return { href: dest, externo: true };
  throw new Error(`${donde}: destino no permitido`);
}

const TOKEN = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*(.+?)\*\*|`([^`]+)`|\{([^{}]*)\}/g;

function renderizar(texto, ctx, enLink) {
  let out = '';
  if (!enLink) {
    // Se resuelven todos los marcadores antes de armar el HTML: un marcador desconocido o sin valor falla
    // aunque otro anterior no tenga datos de Gastos. La falta de datos se informa recién al final.
    let sinDatos;
    for (const nombre of marcadoresDe(texto)) {
      try {
        valorDe(nombre, ctx);
      } catch (e) {
        if (!(e instanceof SinDatosGastos)) throw e;
        sinDatos ??= e;
      }
    }
    if (sinDatos) throw sinDatos;
  }
  let desde = 0;
  for (const m of texto.matchAll(TOKEN)) {
    out += escapar(texto.slice(desde, m.index));
    desde = m.index + m[0].length;
    if (m[1] !== undefined) {
      if (enLink) throw new Error(`${ctx.archivo}: enlace dentro de un enlace`);
      const { href, externo } = destino(m[2], ctx);
      const rel = externo ? ' rel="noopener noreferrer"' : '';
      out += `<a href="${escapar(href)}"${rel}>${renderizar(m[1], ctx, true)}</a>`;
    } else if (m[3] !== undefined) out += `<strong>${renderizar(m[3], ctx, enLink)}</strong>`;
    else if (m[4] !== undefined) out += `<code>${escapar(m[4])}</code>`;
    else out += `<span data-marcador="${escapar(m[5])}">${escapar(valorDe(m[5], ctx))}</span>`;
  }
  return out + escapar(texto.slice(desde));
}

/** HTML seguro de un texto editorial. Falla con archivo y marcador si algo no se puede resolver. */
export const renderTexto = (texto, ctx) => renderizar(texto, ctx, false);

/** Igual, pero si faltan los datos de Gastos devuelve el aviso en lugar de mostrar cifras vacías. */
export function renderTextoSeguro(texto, ctx) {
  try {
    return renderizar(texto, ctx, false);
  } catch (e) {
    if (e instanceof SinDatosGastos) return escapar(AVISO_SIN_DATOS);
    throw e;
  }
}

/** Marcadores que aparecen en un texto (sin resolver). */
export const marcadoresDe = (texto) => [...texto.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]);
