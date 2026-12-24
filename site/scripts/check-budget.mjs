#!/usr/bin/env node
// Chequeo estático de presupuesto (docs/guia-astro.md §9, issue #53). Sin dependencias.
import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const LIMITE_HTML_CSS = 102400;
export const LIMITE_JS = 30720;
export const gzipBytes = (contenido) => gzipSync(contenido, { level: 6 }).length;
const normalizarBase = (base) => '/' + (base || '/').replace(/^\/+|\/+$/g, '');
const ORIGEN = 'https://dist.invalid';
const FUENTES_EXT = /\.(?:woff2?|ttf|otf)$/i;
const FUENTES_HOSTS = /(?:^|\.)(?:fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net|fonts\.bunny\.net|use\.fontawesome\.com|kit\.fontawesome\.com|fast\.fonts\.net|fonts\.adobe\.com|fonts\.cdnfonts\.com)\.?$/i;
const JS_MIME = /^(?:application\/(?:x-)?(?:java|ecma)script|text\/(?:(?:x-)?(?:java|ecma)script|javascript1\.[0-5]|jscript|livescript))$/;
const esData = (url) => /^data:/i.test(url.trim());

function esEjecutable({ type, language }) {
  const tipo = (type ?? (language ? `text/${language}` : '')).trim().toLowerCase();
  return !tipo || tipo === 'module' || JS_MIME.test(tipo.split(';', 1)[0].trim());
}

const ENTIDADES = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', colon: ':', sol: '/', comma: ',', Tab: '\t', NewLine: '\n' };
function decodificarAtributo(valor) {
  return valor.replace(/&(?:#(x[\da-f]+|\d+);?|([a-z]+);)/gi, (original, numero, nombre) => {
    if (!numero) return Object.hasOwn(ENTIDADES, nombre) ? ENTIDADES[nombre] : original;
    const cp = /^x/i.test(numero) ? parseInt(numero.slice(1), 16) : Number(numero);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\ufffd';
  });
}

// Tokenizador acotado al HTML emitido por Astro: respeta comillas, comentarios
// y elementos de texto crudo sin interpretar su contenido como otras etiquetas.
function* etiquetas(html) {
  const tags = /<!--[\s\S]*?(?:-->|$)|<\/?([a-z][^\s/>]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'<>])*)>/dgi;
  for (let m; (m = tags.exec(html)); ) {
    if (!m[1] || m[0].startsWith('</')) continue;
    const nombre = m[1].toLowerCase();
    const atributos = Object.create(null);
    const valores = [];
    for (const a of m[2].matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+)))?/dg)) {
      const clave = a[1].toLowerCase();
      const i = a.indices.findIndex((rango, j) => j > 1 && rango !== undefined);
      const valor = i < 0 ? '' : decodificarAtributo(a[i]);
      atributos[clave] ??= valor;
      if (i >= 0) {
        const desde = m.indices[2][0];
        const [inicio, fin] = a.indices[i];
        valores.push({ clave, valor, original: a[i], inicio: desde + inicio, fin: desde + fin, comilla: i === 2 ? '"' : i === 3 ? "'" : '' });
      }
    }
    const inicio = tags.lastIndex;
    let fin = inicio;
    if (/^(?:script|style|textarea|title|xmp|iframe|noembed|noframes)$/.test(nombre)) {
      const cierre = new RegExp(`</${nombre}\\s*>`, 'gi');
      cierre.lastIndex = inicio;
      const encontrado = cierre.exec(html);
      fin = encontrado?.index ?? html.length;
      tags.lastIndex = encontrado ? cierre.lastIndex : html.length;
    }
    yield { nombre, atributos, valores, inicio, fin };
  }
}

const esMetaRefresh = ({ nombre, atributos }) =>
  nombre === 'meta' && atributos['http-equiv']?.trim().toLowerCase() === 'refresh';

export function esRedireccion(html) {
  for (const etiqueta of etiquetas(html)) if (esMetaRefresh(etiqueta)) return true;
  return false;
}

function urlRecurso(url, referente = ORIGEN) {
  const texto = url.trim().replace(/[\t\n\r]/g, '');
  const externa = /^[a-z][a-z\d+.-]*:|^[/\\]{2}/i.test(texto);
  try {
    const parsed = new URL(texto, referente);
    const ruta = /%2f|%5c/i.test(parsed.pathname) ? '' : decodeURIComponent(parsed.pathname);
    return { externa, ruta, host: parsed.hostname };
  } catch {
    return { externa, ruta: '', host: '' };
  }
}

const esFuente = ({ ruta, host }) => FUENTES_EXT.test(ruta) || FUENTES_HOSTS.test(host);
const dentroDe = (dist, archivo) => {
  const rel = relative(dist, archivo);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};
const resolverLocal = (url, dist, base) => {
  const prefijo = base === '/' ? '/' : `${base}/`;
  if (url.ruta === base) return dist;
  if (!url.ruta.startsWith(prefijo) || /[\0\\]/.test(url.ruta)) return null;
  const candidato = resolve(dist, url.ruta.slice(prefijo.length));
  return dentroDe(dist, candidato) ? candidato : null;
};
const urlDist = (ruta, base) => `${ORIGEN}${base === '/' ? '' : base}/${ruta.split('/').map(encodeURIComponent).join('/')}`;

// Conserva el esquema y el encabezado: se quitan solo los bytes de la carga.
const sinCargaData = (url) => url.replace(/^(\s*data:[^,]*,)[\s\S]*$/i, '$1');
const reemplazar = (texto, cambios) => {
  let anterior = 0;
  const partes = [];
  for (const { inicio, fin, nuevo } of cambios) {
    partes.push(texto.slice(anterior, inicio), nuevo);
    anterior = fin;
  }
  return partes.length ? partes.join('') + texto.slice(anterior) : texto;
};

function analizarCss(css) {
  // Los tokens de comentario y de string común evitan detectar URLs ficticias.
  const tokens = /\/\*[\s\S]*?(?:\*\/|$)|(@import\s+)?\burl\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|((?:\\.|[^)\s\\])+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')|@font-face\s*\{|[{}]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/dgi;
  const imports = new Set();
  const fuentes = new Set();
  const cambios = [];
  let nivel = 0;
  let nivelFontFace;
  for (const m of css.matchAll(tokens)) {
    const i = m.indices.findIndex((rango, j) => j >= 2 && rango !== undefined);
    if (i >= 0) {
      const url = m[i].trim();
      if (esData(url)) {
        const [inicio, fin] = m.indices[i];
        cambios.push({ inicio, fin, nuevo: sinCargaData(m[i]) });
      } else if (url) {
        if (nivelFontFace !== undefined || esFuente(urlRecurso(url))) fuentes.add(url);
        if (m[1] || i >= 5) imports.add(url);
      }
    } else if (/^@font-face/i.test(m[0])) {
      nivelFontFace = ++nivel;
    } else if (m[0] === '{') {
      nivel++;
    } else if (m[0] === '}') {
      if (nivel === nivelFontFace) nivelFontFace = undefined;
      nivel--;
    }
  }
  return { texto: reemplazar(css, cambios), imports, fuentes };
}

function buscarRecurso(dist, candidato, cache) {
  if (!candidato) return null;
  if (!cache.has(candidato)) {
    let recurso = null;
    try {
      const archivo = realpathSync(candidato);
      if (dentroDe(dist, archivo) && statSync(archivo).isFile()) {
        recurso = cache.get(archivo) ?? { archivo };
        cache.set(archivo, recurso);
      }
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    }
    cache.set(candidato, recurso);
  }
  return cache.get(candidato);
}

function codificarAtributo(valor, comilla) {
  return valor.replace(/&/g, '&amp;').replace(/["'<>\s=]/g, (c) =>
    c === comilla || !comilla ? `&#${c.charCodeAt(0)};` : c,
  );
}

function analizarPagina(html, ruta, dist, base, cache) {
  const fallas = [];
  const falla = (codigo, detalle) => fallas.push({ pagina: ruta, codigo, detalle });
  const fuentes = new Set();
  const htmlCambios = [];
  const cssEnlazados = new Set();
  const jsEnlazados = new Set();
  const paginaUrl = urlDist(ruta, base);
  let css = 0;
  let js = 0;
  let redireccion = false;

  const revisarCss = (analisis, referente) => {
    for (const url of analisis.fuentes) fuentes.add(url);
    for (const url of analisis.imports) cargar(url, referente, 'stylesheet');
  };

  function cargar(texto, referente, tipo, medir = true) {
    if (esData(texto)) return;
    const url = urlRecurso(texto, referente);
    if (url.externa) {
      falla(`${tipo}-externo`, texto);
      return;
    }
    const recurso = texto.trim() && buscarRecurso(dist, resolverLocal(url, dist, base), cache);
    if (!recurso) {
      falla('archivo-faltante', `${tipo} ${texto || '(sin URL)'}`);
      return;
    }
    if (!medir || /\.csv$/i.test(url.ruta)) return;
    if (tipo === 'stylesheet' && !cssEnlazados.has(recurso.archivo)) {
      cssEnlazados.add(recurso.archivo);
      recurso.css ??= analizarCss(readFileSync(recurso.archivo, 'utf8'));
      css += recurso.cssGzip ??= gzipBytes(recurso.css.texto);
      revisarCss(recurso.css, new URL(texto, referente));
    } else if (tipo === 'script' && !jsEnlazados.has(recurso.archivo)) {
      jsEnlazados.add(recurso.archivo);
      js += recurso.jsGzip ??= gzipBytes(readFileSync(recurso.archivo));
    }
  }

  for (const etiqueta of etiquetas(html)) {
    const { nombre, atributos: a, valores, inicio, fin } = etiqueta;
    redireccion ||= esMetaRefresh(etiqueta);
    for (const clave of ['href', 'src']) {
      const url = a[clave]?.trim();
      if (url && !esData(url) && esFuente(urlRecurso(url, paginaUrl))) fuentes.add(url);
    }
    for (const { clave, valor, original, inicio, fin, comilla } of valores) {
      let nuevo = valor;
      if (clave === 'style') {
        const analisis = analizarCss(valor);
        revisarCss(analisis, paginaUrl);
        nuevo = analisis.texto;
      } else if (clave === 'srcset' || clave === 'imagesrcset') {
        nuevo = valor.replace(/(^|[,\s])(data:\S+)/gi, (_, prefijo, url) => {
          const coma = url.indexOf(',');
          if (coma < 0) return prefijo + url;
          const separadores = url.slice(coma + 1).match(/,+$/)?.[0] ?? '';
          return prefijo + url.slice(0, coma + 1) + separadores;
        });
      } else if (esData(valor)) {
        nuevo = sinCargaData(valor);
      }
      if (nuevo !== valor) {
        const crudoSinCarga = sinCargaData(original);
        const reemplazo = decodificarAtributo(crudoSinCarga) === nuevo ? crudoSinCarga : codificarAtributo(nuevo, comilla);
        htmlCambios.push({ inicio, fin, nuevo: reemplazo });
      }
    }
    if (nombre === 'link') {
      const rel = (a.rel ?? '').toLowerCase().split(/\s+/);
      const href = a.href?.trim() ?? '';
      if (rel.includes('preload') && a.as?.trim().toLowerCase() === 'font') {
        fuentes.add(`preload as=font ${esData(href) ? '(data:)' : href}`.trimEnd());
      }
      if (rel.includes('stylesheet')) {
        cargar(href, paginaUrl, 'stylesheet');
      } else if (href && !esData(href)) {
        const url = urlRecurso(href, paginaUrl);
        if (!url.externa) {
          const candidato = resolverLocal(url, dist, base);
          const archivo = candidato && (
            (!url.ruta.endsWith('/') && buscarRecurso(dist, candidato, cache))
            || buscarRecurso(dist, join(candidato, 'index.html'), cache)
          );
          if (!archivo) falla('archivo-faltante', `link ${href}`);
        }
      }
    } else if (nombre === 'style') {
      const analisis = analizarCss(html.slice(inicio, fin));
      revisarCss(analisis, paginaUrl);
      css += gzipBytes(analisis.texto);
      htmlCambios.push({ inicio, fin, nuevo: '' });
    } else if (nombre === 'script') {
      const ejecutar = esEjecutable(a);
      if (a.src !== undefined) cargar(a.src.trim(), paginaUrl, 'script', ejecutar);
      else if (ejecutar) {
        const cuerpo = html.slice(inicio, fin);
        if (cuerpo.trim()) js += gzipBytes(cuerpo);
      }
    }
  }

  for (const fuente of fuentes) falla('fuente-descargada', fuente);
  const htmlCss = gzipBytes(reemplazar(html, htmlCambios)) + css;
  if (htmlCss > LIMITE_HTML_CSS) falla('presupuesto-html-css', `${htmlCss} > ${LIMITE_HTML_CSS}`);
  if (js > LIMITE_JS) falla('presupuesto-js', `${js} > ${LIMITE_JS}`);
  return { ruta, htmlCss, js, redireccion, fallas };
}

function armarReporte(base, paginas, fallas) {
  const advertencias = paginas.filter((p) => p.js > 0)
    .map((p) => ({ pagina: p.ruta, codigo: 'js-presente', detalle: `${p.js} B gzip` }));
  const mayor = (campo) => paginas.reduce((max, p) => !max || p[campo] > max[campo] ? p : max, null);
  const mayorHtmlCss = mayor('htmlCss');
  const mayorJs = mayor('js');
  return {
    ok: fallas.length === 0,
    limites: { htmlCss: LIMITE_HTML_CSS, js: LIMITE_JS },
    base,
    paginas: paginas.length,
    maxHtmlCss: mayorHtmlCss?.htmlCss ?? 0,
    rutaMaxHtmlCss: mayorHtmlCss?.ruta ?? null,
    maxJs: mayorJs?.js ?? 0,
    rutaMaxJs: mayorJs && (mayorJs.js > 0 || paginas.length === 1) ? mayorJs.ruta : null,
    paginasConJs: advertencias.length,
    redirecciones: paginas.filter((p) => p.redireccion).map((p) => p.ruta),
    advertencias,
    fallas,
    detalle: paginas.map(({ ruta, htmlCss, js }) => ({ ruta, htmlCss, js })),
  };
}

export function revisarDist(dist, { base = process.env.BASE_PATH || '/' } = {}) {
  base = normalizarBase(base);
  const paginas = [];
  const fallas = [];
  try {
    dist = realpathSync(dist);
    const rutas = listarHtml(dist).sort();
    if (!rutas.length) fallas.push({ pagina: '', codigo: 'sin-paginas', detalle: `sin HTML en ${dist}` });
    const cache = new Map();
    for (const ruta of rutas) {
      try {
        const archivo = realpathSync(join(dist, ruta));
        if (!dentroDe(dist, archivo)) throw new Error('HTML fuera de dist');
        const pagina = analizarPagina(readFileSync(archivo, 'utf8'), ruta, dist, base, cache);
        paginas.push(pagina);
        fallas.push(...pagina.fallas);
      } catch (error) {
        fallas.push({ pagina: ruta, codigo: 'error-analisis', detalle: error.message });
      }
    }
  } catch (error) {
    fallas.push({ pagina: '', codigo: 'error-dist', detalle: error.message });
  }
  return armarReporte(base, paginas, fallas);
}

function listarHtml(dist) {
  const rutas = [];
  const pendientes = [''];
  for (const dir of pendientes) {
    for (const e of readdirSync(join(dist, dir), { withFileTypes: true })) {
      const ruta = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) pendientes.push(ruta);
      else if (e.isFile() && /\.html$/i.test(e.name)) rutas.push(ruta);
    }
  }
  return rutas;
}

function imprimir(r) {
  const ruta = (valor) => valor ? ` (${valor})` : '';
  const empate = r.paginas > 1 && r.maxJs === 0 ? ` (empate: ${r.paginas} páginas en 0 B)` : '';
  console.log(`Presupuesto: ${r.paginas} páginas (gzip 6).`);
  console.log(`Máximo HTML+CSS: ${r.maxHtmlCss}/${r.limites.htmlCss} B${ruta(r.rutaMaxHtmlCss)}.`);
  console.log(`Máximo JS: ${r.maxJs}/${r.limites.js} B${ruta(r.rutaMaxJs)}${empate}. Páginas con JS > 0 B: ${r.paginasConJs}.`);
  console.log(`Redirecciones (meta refresh): ${r.redirecciones.length}${r.redirecciones.length ? ' → ' + r.redirecciones.join(', ') : ''}.`);
  if (r.paginasConJs) console.log('ADVERTENCIA: hay páginas con JS.');
  for (const f of r.fallas) console.log(`FALLA ${f.codigo} ${f.pagina || '(dist)'}: ${f.detalle}`);
  console.log(r.ok ? 'OK: presupuesto cumplido.' : `FALLÓ: ${r.fallas.length} problemas.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const dist = fileURLToPath(new URL('../dist/', import.meta.url));
  const reporte = revisarDist(dist);
  imprimir(reporte);
  process.exitCode = reporte.ok ? 0 : 1;
  if (process.env.BUDGET_REPORT) {
    const archivo = resolve(process.env.BUDGET_REPORT);
    try {
      mkdirSync(dirname(archivo), { recursive: true });
      writeFileSync(archivo, `${JSON.stringify(reporte, null, 2)}\n`);
      console.log(`Reporte JSON: ${archivo}`);
    } catch (error) {
      console.error(`No se pudo escribir BUDGET_REPORT: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
