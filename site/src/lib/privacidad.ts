// Chequeo de privacidad (guía Astro, paso 3). Sólo detecta; nunca devuelve ni imprime
// valores ni nombres de clave. Se corre sobre el texto crudo de un JSON ya validado
// sintácticamente, así también ve miembros que JSON.parse descartaría (claves repetidas).

// Única lista de palabras de campo de persona.
const PALABRAS = ['nombre', 'nombres', 'apellido', 'apellidos', 'dni', 'persona', 'personas', 'titular', 'titulares'];
const SUFIJOS = ['completo', 'fisica', 'humana', 'juridica', 'legal', 'pila'];
const PEGADA = new RegExp(`^(?:nro|num|numero|id)?(?:${PALABRAS.join('|')})(?:${SUFIJOS.join('|')}|\\d+)?$`);

function claveDePersona(clave: string): boolean {
  const base = clave.normalize('NFD').replace(/[̀-ͯ]/g, '');
  const partes = base
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z\d]+/)
    .filter(Boolean);
  return partes.some((p) => PALABRAS.includes(p)) || PEGADA.test(base.toLowerCase().replace(/[^a-z\d]/g, ''));
}

// CUIT/CUIL de persona física: prefijos 20/23/24/27, con o sin separadores.
const CUIT = /(?<!\d)(?:20|23|24|27)[-\s.]?\d{8}[-\s.]?\d(?!\d)/;
export const contieneCuitPersonaFisica = (s: string): boolean => CUIT.test(s);

export interface Hallazgo {
  tipo: 'campo' | 'cuit';
  linea: number;
}

// Única lista de campos monetarios exentos del chequeo de CUIT numérico (sólo con opt-in).
// Legacy: montoCentavos. Gastos: los cuatro montos en centavos.
export const CAMPOS_MONETARIOS: readonly string[] = [
  'montoCentavos',
  'presupuestoVigenteCentavos',
  'compromisoCentavos',
  'devengadoCentavos',
  'pagadoCentavos',
];

export interface OpcionesEscaneo {
  /** Claves exactas de la raíz del registro cuyo valor entero seguro no se evalúa como CUIT. Por defecto: ninguna. */
  camposMonetarios?: readonly string[];
}

// Tokens JSON: cadena entre comillas (con escapes) + espacio JSON y ":" opcionales (clave), número o delimitador.
const TOKEN = /("(?:[^"\\]|\\.)*")([ \t\r\n]*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[[\]{},]/g;
const ENTERO = /^-?\d+$/;

interface Marco {
  obj: boolean;
  clave: string | null;
}

/** `texto` debe ser JSON sintácticamente válido. */
export function escanearPrivacidad(texto: string, opciones: OpcionesEscaneo = {}): Hallazgo[] {
  const out: Hallazgo[] = [];
  const monetarios = new Set(opciones.camposMonetarios ?? []);
  const pila: Marco[] = [];
  // Registro raíz: objeto en la raíz, o elemento objeto de un arreglo en la raíz.
  const enRaizDeRegistro = (): boolean =>
    (pila.length === 1 && pila[0].obj) || (pila.length === 2 && !pila[0].obj && pila[1].obj);
  // Línea sólo se calcula en hallazgos, avanzando de forma incremental (lineal en total).
  let pos = 0;
  let linea = 1;
  const lineaEn = (i: number): number => {
    for (let k = pos; k < i; k++) if (texto.charCodeAt(k) === 10) linea++;
    pos = i;
    return linea;
  };
  for (const m of texto.matchAll(TOKEN)) {
    const tok = m[1] ?? m[0];
    if (m[1] !== undefined) {
      const valor = JSON.parse(tok) as string;
      if (m[2] !== undefined) {
        const top = pila[pila.length - 1];
        if (top?.obj) top.clave = valor;
        if (claveDePersona(valor)) out.push({ tipo: 'campo', linea: lineaEn(m.index) });
      }
      if (contieneCuitPersonaFisica(valor)) out.push({ tipo: 'cuit', linea: lineaEn(m.index) });
    } else if (tok === '{' || tok === '[') {
      pila.push({ obj: tok === '{', clave: null });
    } else if (tok === '}' || tok === ']') {
      pila.pop();
    } else if (tok === ',') {
      const top = pila[pila.length - 1];
      if (top) top.clave = null;
    } else {
      const n = Number(tok);
      const top = pila[pila.length - 1];
      if (
        top?.obj && top.clave !== null && monetarios.has(top.clave) && enRaizDeRegistro() &&
        ENTERO.test(tok) && Number.isSafeInteger(n)
      ) {
        continue; // monto entero seguro en un campo monetario exacto de la raíz del registro
      }
      if (contieneCuitPersonaFisica(tok) || (Number.isInteger(n) && contieneCuitPersonaFisica(n.toFixed(0)))) {
        out.push({ tipo: 'cuit', linea: lineaEn(m.index) });
      }
    }
  }
  return out;
}
