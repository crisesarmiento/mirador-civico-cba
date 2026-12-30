// Mapa de cada entrada de epec.json con cifras al indicador del glosario (issue #57, §2.2 y §2.4).
// Es la única tabla de asignación: si se agrega una entrada con cifras a epec.json, hay que
// sumarla acá (o a ENTRADAS_SIN_CIFRA); un test falla si una entrada no está en ninguna.
// El nombre de cada indicador es el del glosario y se usa solo como texto accesible del enlace.

export const NOMBRES = {
  'epec-capital-transformacion': 'Capital de la transformación',
  'epec-leasing-alta': 'Alta del leasing (NIIF 16)',
  'epec-leasing-valor-neto': 'Valor neto del derecho de uso',
  'epec-leasing-pagos-capital': 'Pagos de capital de pasivos por arrendamientos',
  'epec-leasing-pasivo': 'Pasivo por arrendamiento',
  'epec-leasing-vencimientos': 'Vencimientos contractuales de arrendamientos',
  'epec-leasing-pagos-sobre-alta': 'Pagos de 2025 sobre el alta del leasing',
  'epec-red-telecomunicaciones': 'Datos de la Red Digital Córdoba',
  'epec-telecom-mas-postes': 'Telecomunicaciones y postes',
  'epec-eecc-rubro': 'Rubro de los estados contables',
  'epec-variacion-real': 'Variación real',
  'epec-aportes-provincia': 'Aportes de la Provincia',
  'epec-cooperativas-participacion': 'Participación de cooperativas eléctricas',
  'epec-subsidiarias': 'Subsidiarias consolidadas',
  'epec-participacion-accionaria': 'Participación accionaria',
  'epec-plazo-contrato': 'Plazo del leasing',
};

/** Entradas de epec.json (data-dato) con cifras -> indicadores que enlazan. */
export const INDICADORES_POR_ENTRADA = {
  acta: ['epec-capital-transformacion', 'epec-participacion-accionaria'],
  contrato: ['epec-plazo-contrato'],
  alta: ['epec-leasing-alta'],
  neto: ['epec-leasing-valor-neto'],
  pagos: ['epec-leasing-pagos-capital'],
  pasivo: ['epec-leasing-pasivo'],
  vencimientos: ['epec-leasing-vencimientos'],
  'pregunta-leasing': ['epec-leasing-pagos-sobre-alta'],
  red: ['epec-red-telecomunicaciones'],
  'cruce-telecom': ['epec-telecom-mas-postes'],
  'proyecto-cooperativas': ['epec-participacion-accionaria'],
  subsidiarias: ['epec-subsidiarias'],
  'cooperativas-electricas': ['epec-cooperativas-participacion'],
  aportes: ['epec-aportes-provincia'],
};

/** Tabla de estados contables: indicador por columna (misma posición que `columnas`). */
export const INDICADORES_POR_COLUMNA = ['epec-eecc-rubro', 'epec-eecc-rubro', 'epec-variacion-real'];

/** Entradas sin cifras según la regla 2.2 (fechas, normas, estados sin montos, límites). */
export const ENTRADAS_SIN_CIFRA = [
  'habilitacion-nacional', 'habilitacion-provincial', 'instrumentacion', 'inscripcion',
  'firma-leasing', 'fecha-auditoria', 'fecha-presentacion', 'objeto',
  'fiscalizacion', 'descentralizada', 'tribunal', 'regulacion',
  'ley-acceso-verificada', 'ley-acceso-inferencia',
  'acuerdos', 'comunicado', 'marco-personales', 'supuesto-transferencia',
  'informe-auditoria',
  'informe-parcial', 'eecc-retenidos', 'robots', 'acceso-prohibido', 'acceso-no-autorizado',
  'faltantes-transformacion', 'faltantes-leasing', 'faltantes-proveedores', 'faltantes-memoria',
  'temas-acceso', 'unidad', 'privacidad',
];

/** Indicadores de una entrada: lista de {id, nombre}. Vacía si la entrada no tiene cifras. */
export function indicadoresDeEntrada(id) {
  return (Object.hasOwn(INDICADORES_POR_ENTRADA, id) ? INDICADORES_POR_ENTRADA[id] : [])
    .map((i) => ({ id: i, nombre: NOMBRES[i] }));
}

export function indicadorDeColumna(posicion) {
  const i = INDICADORES_POR_COLUMNA[posicion];
  return i ? { id: i, nombre: NOMBRES[i] } : undefined;
}

// Rótulos de fila de la tabla con un monto o porcentaje propio, p. ej. «(incl. $ 105.310 M derecho de uso)».
// Son datos asociados al rubro: el rótulo suma un enlace a `epec-eecc-rubro` fuera del texto original.
const CIFRA_EN_ROTULO = /\$ \d|\d %/;
export function indicadorDeRotulo(rotulo) {
  return CIFRA_EN_ROTULO.test(rotulo) ? { id: 'epec-eecc-rubro', nombre: NOMBRES['epec-eecc-rubro'] } : undefined;
}
