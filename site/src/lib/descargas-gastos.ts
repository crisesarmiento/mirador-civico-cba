import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parsearCsv } from '../modulos/gastos/modelo.mjs';
import { contieneCuitPersonaFisica, escanearPrivacidad } from './privacidad';

const MONTOS = new Set(['presupuesto_vigente_pesos', 'compromiso_pesos', 'devengado_pesos', 'pagado_pesos']);
const VISTA_MONETARIA = /^(?:gastos-(?:ac|emaee)-\d{4}|totales)\.csv$/;
const DECIMAL = /^-?(?:0|[1-9]\d*)\.\d{2}$/;
const FORMULA = /^(?:[\t\r\n]|[\p{White_Space}\p{Cc}\p{Cf}]*[=+@-])/u;

/** Devuelve un diagnóstico que nunca incluye claves ni valores del archivo. */
export function revisarCsvGastos(texto: string, monetario: boolean): string | undefined {
  const [columnas, ...filas] = parsearCsv(texto);
  if (!columnas?.length || columnas.some((c: string) => !c) || new Set(columnas).size !== columnas.length) {
    return 'encabezado inválido';
  }
  if (columnas.some((c: string) => escanearPrivacidad(JSON.stringify({ [c]: '' })).length)) {
    return 'campo de persona o CUIT de persona física en el encabezado';
  }
  const unidad = columnas.indexOf('unidad_monto');
  for (const [i, fila] of filas.entries()) {
    if (fila.length !== columnas.length) return `registro ${i + 1}: ancho incorrecto`;
    for (const [j, valor] of fila.entries()) {
      if (monetario && MONTOS.has(columnas[j])) {
        // Un decimal canónico con unidad declarada no es texto, ni puede ser un CUIT
        // desnudo/guionado. Su parte entera sí podría coincidir con el patrón por azar.
        if (fila[unidad] !== 'ARS_nominales' || (valor !== '' && !DECIMAL.test(valor))) {
          return `registro ${i + 1}: monto sin formato o unidad válidos`;
        }
      } else if (contieneCuitPersonaFisica(valor)) {
        return `registro ${i + 1}: CUIT de persona física`;
      } else if (FORMULA.test(valor)) {
        return `registro ${i + 1}: texto con inicio de fórmula`;
      }
    }
  }
}

export async function validarDescargasGastos(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((e) => {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; // builds sin datos de Gastos
    throw new Error('Descargas de Gastos: no se pudo listar la carpeta.');
  });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const [i, entry] of entries.entries()) {
    const ref = `Descargas de Gastos: archivo ${i + 1}`;
    if (!entry.isFile() || !entry.name.endsWith('.csv') || contieneCuitPersonaFisica(entry.name)) {
      throw new Error(`${ref}: entrada no permitida.`);
    }
    let error;
    try {
      const texto = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(join(dir, entry.name)));
      error = revisarCsvGastos(texto, VISTA_MONETARIA.test(entry.name));
    } catch {
      throw new Error(`${ref}: no se pudo leer como CSV UTF-8.`);
    }
    if (error) throw new Error(`${ref}: ${error}.`);
  }
}
