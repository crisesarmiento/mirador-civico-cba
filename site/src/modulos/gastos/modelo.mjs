// Modelo de Gastos (issue #47). Módulo standalone: sin astro:content, importable desde node:test.
// Las filas ya vienen validadas por el esquema de la colección `datos`; acá se agrupan,
// se resuelven nombres con las dimensiones y se arman vistas por tipo/ejercicio.
import { createHash } from 'node:crypto';

export const SIN_DATO = 'Sin dato';
const NOMBRES_TIPO = { AC: 'Administración Central (AC)', EMAEE: 'Entes descentralizados (EMAEE)' };
const MONTOS = ['presupuestoVigenteCentavos', 'compromisoCentavos', 'devengadoCentavos', 'pagadoCentavos'];

// ---------- Formato ----------

const conMiles = (n) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** Centavos (entero o BigInt) a "$ 1.234,56". Negativo: "-$ 1,00". null/no entero: "Sin dato". */
export function formatoMonto(centavos) {
  let v;
  if (typeof centavos === 'bigint') v = centavos;
  else if (typeof centavos === 'number' && Number.isSafeInteger(centavos)) v = BigInt(centavos);
  else return SIN_DATO;
  const neg = v < 0n;
  const a = neg ? -v : v;
  const cent = a % 100n;
  return `${neg ? '-' : ''}$ ${conMiles(a / 100n)},${cent < 10n ? '0' : ''}${cent}`;
}

/** "2026-06-30" a "30/06/2026", sólo con texto (sin Date). Inválida: "Sin dato". */
export function formatoFecha(iso) {
  const m = typeof iso === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!m) return SIN_DATO;
  const [anio, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const bisiesto = anio % 4 === 0 && (anio % 100 !== 0 || anio % 400 === 0);
  const maximo = [31, bisiesto ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mes - 1];
  if (!maximo || dia < 1 || dia > maximo) return SIN_DATO;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/** devengado / vigente como "12,3 %" (1 decimal, truncado hacia cero, BigInt). Nulo o vigente 0: "—". */
export function formatoPorcentaje(devengado, vigente) {
  const aBig = (x) => (typeof x === 'bigint' ? x : typeof x === 'number' && Number.isSafeInteger(x) ? BigInt(x) : null);
  const d = aBig(devengado);
  const v = aBig(vigente);
  if (d === null || v === null || v === 0n) return '—';
  const decimas = (d * 1000n) / v; // BigInt trunca hacia cero
  const neg = decimas < 0n;
  const a = neg ? -decimas : decimas;
  return `${neg ? '-' : ''}${conMiles(a / 10n)},${a % 10n} %`;
}

/** Texto de una dimensión tal cual viene (incluye "None - None" y "None - (en blanco)"). Vacío/nulo: "Sin dato". */
export function formatoDimension(valor) {
  if (typeof valor !== 'string' || valor.trim() === '') return SIN_DATO;
  return valor;
}

// ---------- CSV mínimo (RFC 4180: comillas, comillas dobles escapadas, saltos dentro de comillas) ----------

/** Devuelve filas de arreglos de texto. Sin dependencias. */
export function parsearCsv(texto) {
  const filas = [];
  let fila = [];
  let campo = '';
  let comillas = false;
  const s = texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (comillas) {
      if (c === '"') {
        if (s[i + 1] === '"') { campo += '"'; i++; } else comillas = false;
      } else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === ',') { fila.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      fila.push(campo); campo = '';
      filas.push(fila); fila = [];
    } else campo += c;
  }
  if (comillas) throw new Error('CSV inválido: comillas sin cerrar.');
  if (campo !== '' || fila.length > 0) { fila.push(campo); filas.push(fila); }
  return filas;
}

/** CSV con encabezado a objetos. */
export function csvAObjetos(texto) {
  const [enc, ...resto] = parsearCsv(texto);
  if (!enc) return [];
  return resto.map((f) => {
    if (f.length !== enc.length) throw new Error('CSV inválido: fila con cantidad de columnas distinta del encabezado.');
    return Object.fromEntries(enc.map((k, i) => [k, f[i]]));
  });
}

// ---------- Slugs ----------

const LARGO_PREFIJO = 80; // prefijo + "-" + hash de 12 queda muy por debajo de 255

function slugBase(texto) {
  return String(texto)
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
const hash = (clave) => createHash('sha256').update(clave).digest('hex').slice(0, 12);

// Slug con prefijo amigable acotado y sufijo estable de la identidad exacta: no depende de las demás entidades.
function slugConSufijo(amigable, clave) {
  const prefijo = slugBase(amigable).slice(0, LARGO_PREFIJO).replace(/-+$/, '');
  return prefijo ? `${prefijo}-${hash(clave)}` : hash(clave);
}
// Un código ya en minúsculas y alfanumérico es su propio slug; cualquier otro lleva sufijo.
const slugDeCodigo = (codigo) => (codigo === null ? 'sin-dato' : /^[a-z0-9]{1,80}$/.test(codigo) ? codigo : slugConSufijo(codigo, codigo));

export function slugPrograma(jurisdiccion, programa) {
  const codigo = /^([0-9]{3})(?:\s+-\s+|$)/.exec(programa ?? '')?.[1];
  if (jurisdiccion && codigo) return `${slugDeCodigo(jurisdiccion)}-${codigo}`;
  return `slug-${hash(JSON.stringify([jurisdiccion, programa])).slice(0, 8)}`;
}

// ---------- Armado ----------

const fuenteDe = (f) => ({ archivo: f.fuente.archivo, paginaOficial: f.fuente.paginaOficial, fechaVerificacion: f.fechaVerificacion });
const claveFuente = (x) => JSON.stringify([x.archivo, x.paginaOficial, x.fechaVerificacion]);
function fuentesUnicas(filas) {
  const m = new Map();
  for (const f of filas) { const x = fuenteDe(f); m.set(claveFuente(x), x); }
  return [...m.values()].sort((a, b) => (claveFuente(a) < claveFuente(b) ? -1 : 1));
}

function indexar(lista, campos) {
  const m = new Map();
  for (const d of lista) {
    const k = JSON.stringify(campos.map((c) => String(d[c])));
    if (m.has(k)) throw new Error('Gastos: dimensión con clave repetida.');
    m.set(k, d);
  }
  return m;
}

// identidad(fila) -> { clave (texto único), nombre, slug }. Las entidades sin dato van al final.
function entidades(filas, identidad) {
  const grupos = new Map();
  for (const f of filas) {
    const id = identidad(f);
    if (!grupos.has(id.clave)) grupos.set(id.clave, { ...id, filas: [] });
    grupos.get(id.clave).filas.push(f);
  }
  const lista = [...grupos.values()].sort((a, b) =>
    a.vacia - b.vacia || a.clave.localeCompare(b.clave, 'es', { numeric: true }) || (a.clave < b.clave ? -1 : 1));
  if (new Set(lista.map((g) => g.slug)).size !== lista.length) throw new Error('Gastos: colisión de slugs entre entidades.');
  return lista.map((g) => ({ slug: g.slug, nombre: g.nombre, filas: g.filas, fuentes: fuentesUnicas(g.filas) }));
}

/**
 * filas: filas de Gastos validadas (shape original, con fuente.fila).
 * meta: registro gastos-meta. Sin metadatos no se publican vistas (no hay datos "de verdad" sin su aclaración).
 * totalesExportados: registros de totales validados, uno por vista y corte.
 * dimensiones: { jurisdicciones: [{ejercicio,codigo,nombre,tipo}], partidas: [{ejercicio,codigo,nombre,nivel}] },
 * opcional; si falta una entrada o su nombre está vacío, la etiqueta es el código.
 */
export function armarGastos(filas, meta, totalesExportados = [], dimensiones = {}) {
  const nominales = meta?.valoresNominales;
  if (!Array.isArray(filas) || filas.length === 0 || typeof nominales !== 'string' || nominales.trim() === '') {
    return { nominales: '', vistas: [] };
  }
  const jurs = indexar(dimensiones.jurisdicciones ?? [], ['ejercicio', 'tipo', 'codigo']);
  const parts = indexar((dimensiones.partidas ?? []).filter((p) => p.nivel === 'principal'), ['ejercicio', 'codigo']);
  const etiqueta = (codigo, d) => (typeof d?.nombre === 'string' && d.nombre.trim() !== '' ? `${codigo} · ${d.nombre}` : codigo);

  const porVista = new Map();
  for (const f of filas) {
    const k = JSON.stringify([f.tipo, f.ejercicio]);
    if (!porVista.has(k)) porVista.set(k, []);
    porVista.get(k).push(f);
  }
  const totalesPorVista = indexar(totalesExportados, ['tipo', 'ejercicio']);
  if (totalesPorVista.size !== porVista.size) throw new Error('Gastos: los totales exportados no cubren las vistas.');
  const vistas = [...porVista.values()]
    .sort((a, b) => (a[0].tipo < b[0].tipo ? -1 : a[0].tipo > b[0].tipo ? 1 : a[0].ejercicio - b[0].ejercicio))
    .map((fs) => {
      const { tipo, ejercicio } = fs[0];
      const corte = fs[0].fecha;
      if (fs.some((f) => f.fecha !== corte)) throw new Error(`Gastos: ${tipo} ${ejercicio} mezcla cortes distintos.`);
      const total = totalesPorVista.get(JSON.stringify([tipo, String(ejercicio)]));
      if (!total || total.fecha !== corte) throw new Error(`Gastos: falta el total de ${tipo} ${ejercicio} para su corte.`);
      const porCodigo = (codigo, buscar) =>
        codigo === null
          ? { clave: '', vacia: 1, nombre: SIN_DATO, slug: 'sin-dato' }
          : { clave: codigo, vacia: 0, nombre: etiqueta(codigo, buscar(codigo)), slug: slugDeCodigo(codigo) };
      return {
        ejercicio,
        tipo,
        nombre: NOMBRES_TIPO[tipo] ?? tipo,
        corte,
        fuentes: fuentesUnicas(fs),
        filas: fs,
        totales: Object.fromEntries(MONTOS.map((k) => [k, total[k]])),
        entidades: {
          jurisdicciones: entidades(fs, (f) => porCodigo(f.jurisdiccion_codigo, (c) => jurs.get(JSON.stringify([String(ejercicio), tipo, c])))),
          // La agrupación conserva el dato de origen; la URL usa la identidad codificada.
          programas: entidades(fs, (f) => {
            const clave = JSON.stringify([f.jurisdiccion_codigo, f.programa]);
            return {
              clave, vacia: f.programa === null ? 1 : 0, nombre: formatoDimension(f.programa),
              slug: slugPrograma(f.jurisdiccion_codigo, f.programa),
            };
          }),
          partidas: entidades(fs, (f) => porCodigo(f.partida_principal, (c) => parts.get(JSON.stringify([String(ejercicio), c])))),
        },
      };
    });
  return { nominales, vistas };
}
