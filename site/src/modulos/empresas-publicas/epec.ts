import { z } from 'astro/zod';
import { escanearPrivacidad } from '../../lib/privacidad';
import texto from './epec.json?raw';

const noVacio = z.string().trim().min(1);
const id = z.string().regex(/^[a-z][a-z0-9-]*$/);
// Incluye al colocador que publica la presentación institucional citada por #40.
const dominiosDeFuente = /^(?:www\.(?:epec\.com\.ar|bst\.com\.ar|catastrocordoba\.gob\.ar|argentina\.gob\.ar|boletinoficial\.gob\.ar)|(?:gld\.)?legislaturacba\.gob\.ar|(?:ersep|boletinoficial)\.cba\.gov\.ar)$/;
const fuenteBase = {
  documento: noVacio,
  url: z.url({ protocol: /^https?$/, hostname: dominiosDeFuente }),
  referencia: noVacio.optional(),
};
const fuente = z.discriminatedUnion('tipo', [
  z.strictObject({ ...fuenteBase, tipo: z.literal('documento') }),
  z.strictObject({ ...fuenteBase, tipo: z.literal('pdf-pagina'), pagina: noVacio }),
]);
const trazabilidad = {
  citas: z.array(id).min(1),
  fechaVerificacion: z.iso.date(),
  estado: z.enum(['verificado', 'inferencia', 'condicional', 'no publicado', 'no verificado', 'dato no conciliado']),
};
const entradaBase = { id, valor: noVacio, ...trazabilidad };
const entrada = z.discriminatedUnion('esCalculo', [
  z.strictObject({ ...entradaBase, esCalculo: z.literal(false) }),
  z.strictObject({ ...entradaBase, esCalculo: z.literal(true), formula: noVacio }),
]);
const fila = z.strictObject({
  id,
  rotulo: noVacio,
  valores: z.tuple([noVacio, noVacio, noVacio]),
  ...trazabilidad,
  esCalculo: z.literal(true),
  formula: noVacio,
});
const grupo = z.discriminatedUnion('tipo', [
  z.strictObject({
    tipo: z.enum(['lista', 'cronologia', 'texto']),
    titulo: noVacio.optional(),
    entradas: z.array(entrada).min(1),
  }),
  z.strictObject({
    tipo: z.literal('tabla'),
    titulo: noVacio,
    unidad: noVacio,
    columnas: z.tuple([noVacio, noVacio, noVacio]),
    filas: z.array(fila).min(1),
  }),
]);
const esquema = z.strictObject({
  fuentes: z.record(id, fuente),
  bloques: z.array(z.strictObject({ id, titulo: noVacio, grupos: z.array(grupo).min(1) })).length(7),
});

function cargarFicha() {
  let json: unknown;
  try {
    json = JSON.parse(texto);
  } catch {
    throw new Error('Ficha EPEC: JSON inválido.');
  }
  // Se revisa el texto crudo, incluso si alguna clave está repetida.
  const hallazgos = escanearPrivacidad(texto);
  if (hallazgos.length > 0) {
    throw new Error(`Ficha EPEC: chequeo de privacidad rechazado (${hallazgos.length} hallazgos).`);
  }
  const resultado = esquema.safeParse(json);
  if (!resultado.success) {
    const campos = resultado.error.issues.map(({ path }) => path.join('.')).join(', ');
    throw new Error(`Ficha EPEC: esquema inválido (${campos}).`);
  }
  const { fuentes, bloques } = resultado.data;
  const ids = new Set<string>();
  const registrarId = (clave: string) => {
    if (ids.has(clave)) throw new Error('Ficha EPEC: identificador repetido.');
    ids.add(clave);
  };
  function resolverCitas<T extends { id: string; citas: string[] }>(registro: T) {
    const { citas, ...dato } = registro;
    registrarId(dato.id);
    return {
      ...dato,
      fuentes: citas.map((cita) => {
        if (!Object.hasOwn(fuentes, cita)) throw new Error('Ficha EPEC: cita sin fuente.');
        return fuentes[cita];
      }),
    };
  }
  return {
    bloques: bloques.map((bloque) => {
      registrarId(bloque.id);
      return {
        ...bloque,
        grupos: bloque.grupos.map((grupo) => grupo.tipo === 'tabla'
          ? { ...grupo, filas: grupo.filas.map(resolverCitas) }
          : { ...grupo, entradas: grupo.entradas.map(resolverCitas) }),
      };
    }),
  };
}

export const epec = cargarFicha();
