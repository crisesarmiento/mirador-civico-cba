export const URL_REPORTE = 'https://github.com/crisesarmiento/mirador-civico-cba/issues/new?template=reporte-error.yml';

export const rutaInterna = (base, ruta) => `${base.replace(/\/+$/, '')}${ruta}`;

export const enlaceGlosario = (base, id) => rutaInterna(base, `/glosario/#${id}`);
