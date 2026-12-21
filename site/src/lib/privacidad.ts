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

// Tokens JSON: cadena entre comillas (con escapes) + espacio JSON y ":" opcionales (clave), o número.
const TOKEN = /("(?:[^"\\]|\\.)*")([ \t\r\n]*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** `texto` debe ser JSON sintácticamente válido. */
export function escanearPrivacidad(texto: string): Hallazgo[] {
  const out: Hallazgo[] = [];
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
      if (m[2] !== undefined && claveDePersona(valor)) out.push({ tipo: 'campo', linea: lineaEn(m.index) });
      if (contieneCuitPersonaFisica(valor)) out.push({ tipo: 'cuit', linea: lineaEn(m.index) });
    } else {
      const n = Number(tok);
      if (contieneCuitPersonaFisica(tok) || (Number.isInteger(n) && contieneCuitPersonaFisica(n.toFixed(0)))) {
        out.push({ tipo: 'cuit', linea: lineaEn(m.index) });
      }
    }
  }
  return out;
}
