import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ELEMENT_NODE, TEXT_NODE, parse, walkSync } from 'ultrahtml'; // Parser incluido en Astro.
import { INDICADORES_POR_COLUMNA, INDICADORES_POR_ENTRADA } from '../src/modulos/empresas-publicas/indicadores.mjs';

const site = fileURLToPath(new URL('../', import.meta.url));
const dist = join(site, 'dist');
const base = (process.env.BASE_PATH || '/').replace(/\/+$/, '');
const reporte = 'https://github.com/crisesarmiento/mirador-civico-cba/issues/new?template=reporte-error.yml';
const fijas = {
  'metodologia/': 'Metodología',
  'gastos/limites/': 'Límites del dato: Gastos',
  'empresas-publicas/limites/': 'Límites del dato: Empresas públicas',
  'glosario/': 'Glosario',
  'reportar-errores/': 'Cómo reportar errores',
  'correcciones/': 'Correcciones',
};
const pie = ['metodologia/', 'glosario/', 'reportar-errores/', 'correcciones/'];
const rutaGlosario = `${base}/glosario/#`;
const arbol = (ruta) => parse(readFileSync(join(dist, ruta), 'utf8'));
const elementos = (nodo) => {
  const resultado = [];
  walkSync(nodo, (n) => { if (n.type === ELEMENT_NODE) resultado.push(n); });
  return resultado;
};
const texto = (n) => n.type === TEXT_NODE ? n.value : (n.children ?? []).map(texto).join('');
const textoPlano = (n) => texto(n).replace(/&(?:nbsp|#160);/g, ' ').replace(/\s+/g, ' ').trim();
const tiene = (n, attr) => Object.hasOwn(n.attributes ?? {}, attr);
const clase = (n, c) => (n.attributes?.class ?? '').split(/\s+/).includes(c);
const cerca = (n, pred) => n ? (pred(n) ? n : cerca(n.parent, pred)) : undefined;
const hrefs = (n) => elementos(n).filter((e) => e.name === 'a').map((e) => e.attributes.href);
const definiciones = (n) => hrefs(n).filter((h) => h?.startsWith(rutaGlosario)).map((h) => h.slice(rutaGlosario.length));

const metricas = {
  'Presupuesto vigente': 'presupuesto-vigente',
  Compromiso: 'compromiso',
  Devengado: 'devengado',
  Pagado: 'pagado',
  'Ejecución (devengado / vigente)': 'ejecucion-devengado-vigente',
};
const numero = String.raw`[+-−]?\d+(?:\.\d{3})*(?:,\d+)?`;
const cifra = new RegExp(String.raw`\$\s*${numero}|(?<![\p{L}\d])${numero}\s*(?:%|km\b|Gbps\b|GWh\b|localidades\b|servicios\b|clientes\b|cooperativas\b|subsidiarias\b|cánones\b|años\b|millones\b)`, 'u');
const cuenta = new RegExp(String.raw`(?<!\d)${numero}\s+(?:filas?\b|programas?\b|pares\b)`, 'u');
const idMarca = (id) => `marca-${id.toLowerCase()}`;

test('regla de cifras: el cero monetario cuenta; citas, fechas y guiones no', () => {
  for (const t of ['$ 0 corriente', '+14,2 %', '6.836 km', '120 Gbps', '4 años', '38 cooperativas']) assert.match(t, cifra);
  for (const t of ['—', '«-»', 'Nota 35', '31/12/2025', 'Ley 11.015, arts. 33 y 34',
    'Decreto 1285/19', 'p. 126', 'Matrícula 43219-A', 'HTTP 401', '5 MB', 'Partida 20']) assert.doesNotMatch(t, cifra);
});

test('dist: cifras, rótulos, reportes y enlaces internos de cada página', () => {
  const glosario = elementos(arbol('glosario/index.html'));
  const ids = new Set(glosario.map((n) => n.attributes.id).filter(Boolean));
  assert.equal(ids.size, glosario.filter((n) => n.attributes.id).length, 'ancla del glosario repetida');
  assert.equal(glosario.filter((n) => clase(n, 'glosario-entrada')).length, 31);
  for (const id of [...Object.values(metricas), ...Object.values(INDICADORES_POR_ENTRADA).flat(),
    ...INDICADORES_POR_COLUMNA, 'filas', 'elementos-lista', 'acumulados-devengado',
    'marca-pd', 'marca-e1', 'marca-e2', 'corte', 'sin-dato', 'total-vista', 'valores-nominales']) {
    assert.ok(ids.has(id), `falta #${id}`);
  }

  const rutas = readdirSync(dist, { recursive: true }).filter((ruta) => ruta.endsWith('.html'));
  const anclas = new Map();
  const destinos = new Map();
  for (const ruta of rutas) {
    const nodos = elementos(arbol(ruta));
    anclas.set(ruta, new Set(nodos.map((n) => n.attributes.id).filter(Boolean)));
    destinos.set(ruta, []);
    const enlaces = nodos.filter((n) => n.name === 'a');
    for (const a of enlaces) {
      const h = a.attributes.href;
      if (h?.includes('/glosario/#')) {
        assert.ok(h.startsWith(rutaGlosario) && ids.has(h.slice(rutaGlosario.length)), `${ruta}: ${h}`);
      }
      if (h?.startsWith('#') || (h?.startsWith('/') && !h.startsWith('//'))) destinos.get(ruta).push(h);
      if (textoPlano(a) === 'Avisá en Issues' || textoPlano(a) === 'Abrir un reporte en GitHub') {
        assert.equal(h, reporte, `${ruta}: destino de reporte`);
      }
    }
    if (nodos.some((n) => n.name === 'meta' && n.attributes['http-equiv']?.toLowerCase() === 'refresh')) continue;
    const footer = nodos.find((n) => n.name === 'footer');
    assert.ok(footer, ruta);
    assert.deepEqual(hrefs(footer), pie.map((r) => `${base}/${r}`), ruta);
    if (Object.hasOwn(fijas, ruta.replace(/index\.html$/, ''))) {
      const h1s = nodos.filter((n) => n.name === 'h1');
      assert.deepEqual(h1s.map(textoPlano), [fijas[ruta.replace(/index\.html$/, '')]], ruta);
      assert.ok(!nodos.some((n) => n.name === 'script'), `${ruta}: no debe incluir JS`);
      assert.match(textoPlano(footer), /Sitio no oficial\. Datos de fuentes públicas oficiales\./);
      assert.ok(nodos.some((n) => clase(n, 'kicker') && textoPlano(n) === 'Proyecto ciudadano no oficial · Datos públicos de Córdoba'));
    }

    const comprobar = (n, id) => assert.ok(n && definiciones(n).includes(id),
      `${ruta}: falta #${id} para «${n ? textoPlano(n).slice(0, 150) : 'sin bloque'}»`);
    for (const n of nodos) {
      const attr = n.attributes;
      if (tiene(n, 'data-marcador')) {
        const marcador = attr['data-marcador'];
        assert.ok(textoPlano(n), `${ruta}: marcador vacío ${marcador}`);
        if (ruta === 'gastos/limites/index.html') {
          const id = marcador.startsWith('pares_') ? 'acumulados-devengado' : marcador === 'umbral_e2' ? 'marca-e2' : undefined;
          if (id) comprobar(cerca(n, (x) => x.name === 'li' || x.name === 'p'), id);
        }
        if (ruta === 'glosario/index.html') {
          const entrada = cerca(n, (x) => clase(x, 'glosario-entrada'));
          if (entrada) comprobar(entrada, entrada.attributes.id);
          else assert.equal(cerca(n, (x) => x.name === 'a')?.attributes.href, '#marca-e2', marcador);
        }
      }
      if (ruta.startsWith('gastos/') && ruta !== 'gastos/limites/index.html') {
        if (n.name === 'dt') {
          const rotulo = textoPlano(n);
          const id = Object.keys(metricas).find((r) => rotulo.startsWith(r));
          if (id) comprobar(n, metricas[id]);
        }
        if (tiene(n, 'data-filas') || tiene(n, 'data-casos') || tiene(n, 'data-pares') || tiene(n, 'data-nulas')) {
          const criterio = cerca(n, (x) => tiene(x, 'data-criterio'))?.attributes['data-criterio'];
          const declarado = cerca(n, (x) => tiene(x, 'data-indicador'));
          const esperado = tiene(n, 'data-pares') ? 'acumulados-devengado'
            : tiene(n, 'data-nulas') ? 'filas'
            : criterio ? idMarca(criterio)
            : cerca(n, (x) => x.name === 'p' && /^Pagado mayor que devengado:/.test(textoPlano(x))) ? 'marca-pd'
            : cerca(n, (x) => x.name === 'p' && /^Elementos:/.test(textoPlano(x))) ||
              cerca(n, (x) => clase(x, 'cuenta') && /\ben la lista\b/.test(textoPlano(x))) ? 'elementos-lista' : 'filas';
          comprobar(declarado ?? n.parent, esperado);
        }
        if (n.name === 'details' && clase(n, 'mk')) {
          comprobar(n, idMarca(attr['data-id']));
          assert.ok(hrefs(n).includes(reporte), `${ruta}: marca sin canal de reporte`);
        }
        // El patrón no considera años sueltos, fechas, códigos ni el guion de un porcentaje sin dato.
        if (cerca(n, (x) => x.name === 'main') &&
          n.children?.some((h) => h.type === TEXT_NODE && (cifra.test(textoPlano(h)) || cuenta.test(textoPlano(h))))) {
          const bloque = cerca(n, (x) => tiene(x, 'data-indicador') || clase(x, 'mk'));
          assert.ok(bloque && definiciones(bloque).length, `${ruta}: cifra sin enlace «${textoPlano(n)}»`);
        }
      }
      if (tiene(n, 'data-dato')) {
        const id = attr['data-dato'];
        const bloque = cerca(n, (x) => clase(x, 'entrada'));
        const esperados = Object.hasOwn(INDICADORES_POR_ENTRADA, id) ? INDICADORES_POR_ENTRADA[id] : [];
        if (cifra.test(textoPlano(n))) assert.ok(esperados.length, `${ruta}: entrada ${id} con cifra nueva sin asignar`);
        assert.deepEqual(definiciones(bloque), esperados, `${ruta}: ${id}`);
      }
      if (n.name === 'table' && clase(n, 'tabla-datos')) {
        const cols = elementos(n).filter((x) => x.name === 'th' && x.attributes.scope === 'col' && clase(x, 'col-num'));
        assert.deepEqual(cols.map((x) => definiciones(x)), INDICADORES_POR_COLUMNA.map((id) => [id]), ruta);
        for (const fila of elementos(n).filter((x) => tiene(x, 'data-fila'))) {
          const celdas = fila.children.filter((x) => tiene(x, 'data-valor'));
          assert.equal(celdas.length, cols.length, `${ruta}: columnas ${fila.attributes['data-fila']}`);
          for (const [i, celda] of celdas.entries()) comprobar(cols[i], INDICADORES_POR_COLUMNA[i]);
          const rotulo = fila.children.find((x) => x.attributes?.scope === 'row');
          if (rotulo && cifra.test(textoPlano(rotulo))) comprobar(rotulo, 'epec-eecc-rubro');
        }
      }
    }
  }
  for (const ruta of Object.keys(fijas)) assert.ok(anclas.has(`${ruta}index.html`), ruta);
  for (const [ruta, href] of [
    ['gastos/index.html', `${base}/gastos/limites/`],
    ['empresas-publicas/epec/index.html', `${base}/empresas-publicas/limites/`],
    ['reportar-errores/index.html', reporte],
  ]) assert.ok(hrefs(arbol(ruta)).includes(href), `${ruta}: ${href}`);

  for (const [ruta, enlaces] of destinos) {
    for (const h of new Set(enlaces)) {
      const [path, hash] = h.split('#');
      const limpio = path.split('?')[0];
      assert.ok(!limpio || limpio.startsWith(`${base}/`), `${ruta}: ${h} fuera del BASE_PATH`);
      const local = limpio ? decodeURIComponent(limpio.slice(base.length + 1)) : ruta;
      const destino = limpio.endsWith('/') ? `${local}index.html` : local;
      assert.ok(anclas.has(destino) || existsSync(join(dist, destino)), `${ruta}: destino inexistente ${h}`);
      if (hash && anclas.has(destino)) assert.ok(anclas.get(destino).has(decodeURIComponent(hash)), `${ruta}: ancla inexistente ${h}`);
    }
  }
});
