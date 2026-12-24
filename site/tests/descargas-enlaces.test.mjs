import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { test } from 'node:test';
import { claveFila, clavePrograma, NOTA_ANOMALIA } from '../src/modulos/gastos/marcas.mjs';
import { slugPrograma } from '../src/modulos/gastos/modelo.mjs';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const base = (process.env.BASE_PATH || '/').replace(/\/+$/, '');
const leer = (f) => readFileSync(f, 'utf8');
const datos = (f) => JSON.parse(leer(new URL(`../src/data/${f}.json`, import.meta.url)));
const rutas = readdirSync(dist, { recursive: true }).filter((p) => p.endsWith('.html'));
const origen = 'https://mirador.example';
const enlaces = (html) => [...html.matchAll(/<a\s[^>]*>/g)].map(([a]) => ({
  href: a.match(/\bhref="([^"]+)"/)?.[1],
  descarga: /\sdownload(?:\s|=|>)/.test(a),
}));

test('Build estático: enlaces internos, descargas directas, anclas únicas y Gastos sin JS', () => {
  const pags = new Map(rutas.map((ruta) => {
    const html = leer(join(dist, ruta));
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(ids.length, new Set(ids).size, `ID repetido en ${ruta}`);
    if (ruta.startsWith('gastos/')) assert.doesNotMatch(html, /<script(?:\s|>)/i, ruta);
    return [ruta, { ids: new Set(ids), enlaces: enlaces(html) }];
  }));
  const descargas = new Set();
  for (const [ruta, pag] of pags) {
    const desde = `${origen}${base}/${ruta.replace(/index\.html$/, '')}`;
    for (const { href, descarga } of pag.enlaces) {
      if (!href) continue;
      const url = new URL(href, desde);
      if (url.origin !== origen) continue;
      assert.ok(url.pathname.startsWith(`${base}/`), `${ruta}: base incorrecta: ${href}`);
      const rel = decodeURIComponent(url.pathname.slice(base.length + 1));
      if (rel.endsWith('.csv')) {
        assert.ok(descarga && href === `${base}/${rel}`, `${ruta}: descarga CSV no directa: ${href}`);
        assert.ok(existsSync(join(dist, rel)), `${ruta}: CSV ausente: ${href}`);
        descargas.add(rel);
      } else {
        const destino = pags.get(rel.endsWith('.html') ? rel : `${rel}index.html`);
        assert.ok(destino, `${ruta}: ruta rota: ${href}`);
        if (url.hash) assert.ok(destino.ids.has(decodeURIComponent(url.hash.slice(1))), `${ruta}: ancla rota: ${href}`);
      }
    }
  }
  assert.deepEqual([...descargas].sort(), readdirSync(join(dist, 'gastos/descargas'))
    .map((f) => `gastos/descargas/${f}`).sort());
  assert.equal(descargas.size, 14);
  assert.ok(pags.get('index.html').enlaces.some(({ href }) => href === `${base}/empresas-publicas/epec/`));
  assert.ok(pags.get('gastos/index.html').enlaces.some(({ href }) => href === `${base}/gastos/indicadores/acumulados-devengado/`));
});

test('Gastos: cada marca exportada tiene un enlace al caso, con procedencia y nota', () => {
  const { marcas } = datos('gastos-marcas');
  const filas = datos('gastos');
  const porFila = new Map(filas.map((f) => [claveFila(f), f]));
  const porPrograma = new Map(filas.map((f) => [clavePrograma(f), f]));
  const vistas = new Map();
  const casos = new Set();
  for (const marca of marcas) {
    const f = (marca.id === 'PD' ? porFila : porPrograma).get(marca.clave);
    assert.ok(f);
    const ruta = `gastos/${f.ejercicio}/${f.tipo.toLowerCase()}/`;
    const programa = `${ruta}programas/${slugPrograma(f.jurisdiccion_codigo, f.programa)}/`;
    if (!vistas.has(ruta)) vistas.set(ruta, enlaces(leer(join(dist, ruta, 'index.html'))));
    const prefijo = `${base}/${programa}#`;
    const id = marca.id === 'PD'
      ? `pd-${createHash('sha256').update(marca.clave).digest('hex').slice(0, 10)}`
      : marca.id.toLowerCase();
    assert.ok(vistas.get(ruta).some(({ href }) => href === prefijo + id), prefijo + id);
    const ficha = leer(join(dist, programa, 'index.html'));
    const detalle = ficha.match(new RegExp(`<details[^>]* id="${id}"[^>]*>[\\s\\S]*?</details>`))?.[0];
    assert.ok(detalle, prefijo + id);
    assert.match(detalle, /^<details[^>]* open(?:=|[ >])/);
    for (const texto of [marca.calculo, NOTA_ANOMALIA, marca.fuente.paginaOficial, marca.fechaVerificacion]) {
      assert.ok(detalle.includes(texto), prefijo + id);
    }
    casos.add(prefijo + id);
  }
  assert.equal(casos.size, marcas.length);
});
