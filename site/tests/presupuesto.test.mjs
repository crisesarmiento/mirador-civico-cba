import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { esRedireccion, gzipBytes, revisarDist as revisarBuild } from '../scripts/check-budget.mjs';

const SCRIPT = new URL('../scripts/check-budget.mjs', import.meta.url);
// Los fixtures con rutas de raíz no heredan el BASE_PATH del build que prueba npm test.
const revisarDist = (dist, opciones = { base: '/' }) => revisarBuild(dist, opciones);
const pagina = (cabeza = '', cuerpo = '<h1>x</h1>') =>
  `<!doctype html><html><head>${cabeza}</head><body>${cuerpo}</body></html>`;
const codigos = (reporte) => reporte.fallas.map((f) => f.codigo);

function fixture(t, archivos) {
  const root = mkdtempSync(join(tmpdir(), 'astro-presupuesto-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); });
  for (const [ruta, contenido] of Object.entries(archivos)) {
    const archivo = join(root, ruta);
    mkdirSync(dirname(archivo), { recursive: true });
    writeFileSync(archivo, contenido);
  }
  return root;
}

// Texto reproducible, con suficiente entropía para que los datos superen el tope gzip.
function ruido(bytes) {
  let semilla = 12345;
  const datos = Buffer.alloc(bytes);
  for (let i = 0; i < bytes; i++) {
    semilla ^= semilla << 13;
    semilla ^= semilla >>> 17;
    semilla ^= semilla << 5;
    datos[i] = semilla;
  }
  return datos.toString('base64');
}

test('mide HTML sin los cuerpos style y cada bloque CSS separado, dedup por archivo', (t) => {
  const links = '<link rel=stylesheet href=/a.css><link href="/css/../%61.css?v=1#x" rel="alternate Stylesheet">';
  const css = '.ficha{color:black}';
  const inline = ['.ficha{padding:1px}', '.ficha{margin:1px}'];
  const d = fixture(t, {
    'index.html': pagina(links + inline.map((s) => `<style>${s}</style>`).join('')),
    'a.css': css,
  });
  const r = revisarDist(d);
  assert.equal(r.ok, true);
  assert.equal(r.maxHtmlCss, gzipBytes(pagina(links + '<style></style>'.repeat(2))) + gzipBytes(css) + inline.reduce((a, b) => a + gzipBytes(b), 0));
  assert.equal(r.rutaMaxHtmlCss, 'index.html');
});

test('tolera exactamente 102400 B de HTML+CSS y 30720 B de JS; falla con 1 B más', (t) => {
  const tags = '<link rel=stylesheet href=/a.css><script src=/a.js></script>';
  const html = pagina(tags);
  const ruidoGrande = ruido(105000);
  const presupuestoCss = 102400 - gzipBytes(html);
  const contenido = (n) => `/*${ruidoGrande.slice(0, n)}*/`;
  // Acota la búsqueda a prefijos cercanos al tamaño objetivo. No depende de
  // tamaños de zlib precalculados ni del azar del sistema.
  const encontrar = (objetivo) => {
    let menor = 0;
    let mayor = ruidoGrande.length;
    while (mayor - menor > 1) {
      const mitad = (mayor + menor) >> 1;
      if (gzipBytes(contenido(mitad)) < objetivo) menor = mitad;
      else mayor = mitad;
    }
    for (let n = mayor - 12; n <= mayor + 12; n++) {
      const archivo = contenido(n);
      if (gzipBytes(archivo) === objetivo) return archivo;
    }
    assert.fail(`no se encontró un fixture de ${objetivo} B gzip`);
  };
  const d = fixture(t, {
    'justo/index.html': html,
    'justo/a.css': encontrar(presupuestoCss),
    'justo/a.js': encontrar(30720),
    'excede/index.html': html,
    'excede/a.css': encontrar(presupuestoCss + 1),
    'excede/a.js': encontrar(30721),
  });
  const justo = revisarDist(join(d, 'justo'));
  assert.equal(justo.ok, true);
  assert.equal(justo.maxHtmlCss, 102400);
  assert.equal(justo.maxJs, 30720);
  assert.equal(justo.paginasConJs, 1);
  assert.equal(justo.advertencias[0].codigo, 'js-presente');
  const excede = revisarDist(join(d, 'excede'));
  assert.deepEqual(codigos(excede), ['presupuesto-html-css', 'presupuesto-js']);
  assert.equal(excede.maxHtmlCss, 102401);
  assert.equal(excede.maxJs, 30721);
});

test('mide cada script ejecutable inline por separado, lo mantiene en HTML y omite JSON-LD del JS', (t) => {
  const inline = [
    ['type="text/javascript; charset=utf-8"', 'console.log(1)'],
    ['type="text/javascript1.5"', ' console.log(1) '],
    ['type="module"', 'console.log(1)'],
    ['', '/* comentario JS */'],
  ];
  const texto = [
    ...inline.map(([attr, cuerpo]) => `<script ${attr}>${cuerpo}</script>`),
    '<script type="application/ld+json">{"a":1}</script>',
    '<script type="importmap">{"imports":{}}</script>',
    '<script type=" ">  </script>',
    '<script language=vbscript>No se ejecuta</script>',
    '<script src=a.js type="application/x-ecmascript; charset=utf-8">no se ejecuta</script>',
    '<script src=a.js?v=1></script>',
    '<script src=datos.json type=application/json></script>',
  ].join('');
  const archivoJs = 'console.log(2)';
  const html = pagina(texto);
  const r = revisarDist(fixture(t, { 'index.html': html, 'a.js': archivoJs, 'datos.json': ruido(50000) }));
  assert.equal(r.ok, true);
  assert.equal(r.maxHtmlCss, gzipBytes(html));
  assert.equal(r.maxJs, inline.reduce((s, [, cuerpo]) => s + gzipBytes(cuerpo), gzipBytes(archivoJs)));
  assert.equal(r.paginasConJs, 1);
  assert.equal(r.rutaMaxJs, 'index.html');
  assert.equal(r.advertencias.length, 1);
});

test('quita los payloads data: grandes de atributos, CSS inline y enlazado, y omite descargas CSV', (t) => {
  const datos = ruido(140000);
  const img = `data:image/png;base64,${datos}`;
  const css = (data) => `.uno{background:url("${data}")}.dos{background:url(${data})}`;
  const encabezado = (data, js) => `<link rel=stylesheet href=a.css><style>${css(data)}</style><script src="${js}"></script>`;
  const cuerpo = (data, inline) =>
    `<img src="${data}" srcset="${data} 1x, /foto.png 2x"><i style="background:url('${inline}')"></i><a download href=d.csv>csv</a>`;
  const minimo = 'data:image/png;base64,';
  const d = fixture(t, {
    'index.html': pagina(encabezado(img, `data:text/javascript;base64,${datos}`), cuerpo(img, img)),
    'a.css': css(img),
    'd.csv': datos,
  });
  const r = revisarDist(d);
  assert.equal(r.ok, true);
  assert.equal(r.maxJs, 0);
  assert.equal(r.paginasConJs, 0);
  assert.deepEqual(r.advertencias, []);
  const html = pagina('<link rel=stylesheet href=a.css><style></style><script src="data:text/javascript;base64,"></script>', cuerpo(minimo, minimo));
  assert.equal(r.maxHtmlCss, gzipBytes(html) + 2 * gzipBytes(css(minimo)));
});

test('informa todo stylesheet y script local faltante, incluso con MIME no ejecutable', (t) => {
  const d = fixture(t, {
    'index.html': pagina('<link rel=stylesheet><link rel=stylesheet href=no.css><script src=no.js></script><script src=no.json type=application/ld+json></script>'),
  });
  const r = revisarDist(d);
  assert.deepEqual(codigos(r), Array(4).fill('archivo-faltante'));
  assert.ok(r.fallas.some(({ detalle }) => detalle === 'script no.json'));
});

test('valida otros link locales, admite rutas a páginas e ignora URLs externas no-font y data:', (t) => {
  const html = pagina(
    '<link rel=icon href="/mirador/ico%20no.png?v=1">'
    + '<link rel=preload as=image href=icono.png><link rel=modulepreload href=modulo.js>'
    + '<link rel=alternate type=text/csv href=d.csv><link rel=icon href="data:image/png;base64,">'
    + '<link rel=canonical href=/mirador><link rel=alternate href=/mirador/otra>'
    + '<link rel=alternate href=/mirador/otra/><link rel=alternate href=/mirador/otra/index.html>'
    + '<link rel=canonical href=https://externo.test/no-existe/>',
  );
  const grande = ruido(140000);
  const r = revisarDist(fixture(t, {
    'index.html': html.replace('data:image/png;base64,', `data:image/png;base64,${grande}`),
    'otra/index.html': pagina(),
    'ico no.png': grande,
    'icono.png': grande,
    'modulo.js': grande,
    'd.csv': grande,
  }), { base: '/mirador/' });
  assert.equal(r.ok, true);
  assert.equal(r.maxHtmlCss, gzipBytes(html));
  assert.equal(r.maxJs, 0);
});

test('falla si icon, preload, modulepreload o canonical local no resuelve un archivo', (t) => {
  const r = revisarDist(fixture(t, {
    'index.html': pagina('<link rel=icon href=/falta.svg><link rel=preload as=image href=/falta.png?x=1>'
      + '<link rel=modulepreload href=/falta.js><link rel=canonical href=/sin-index/>'),
    'sin-index/archivo.txt': 'un directorio sin index no es una página',
  }));
  assert.deepEqual(codigos(r), Array(4).fill('archivo-faltante'));
  assert.deepEqual(r.fallas.map((f) => f.detalle), [
    'link /falta.svg', 'link /falta.png?x=1', 'link /falta.js', 'link /sin-index/',
  ]);
});

test('falla ante script http, https o protocol-relative y stylesheet externo', (t) => {
  const r = revisarDist(fixture(t, { 'index.html': pagina(
    '<link rel=stylesheet href=https://cdn.test/a.css><script src=http://cdn.test/a.js></script>'
    + '<script src=" https://cdn.test/b.js "></script><script src=//cdn.test/c.js type=application/json></script>',
  ) }));
  assert.deepEqual(codigos(r), ['stylesheet-externo', 'script-externo', 'script-externo', 'script-externo']);
});

test('detecta fuentes en cualquier href/src, CSS y preload aun con data:', async (t) => {
  const casos = [
    ['<img src="/%66%2ewoff?x=1">', ''],
    ['<source src="/f.woff2">', ''],
    ['<object href="/f.ttf">', ''],
    ['<a href="/f.otf#x">fuente</a>', ''],
    ['<link rel=preload as=font href="/f">', ''],
    ['<link rel=preload as=font href="data:font/woff2;base64,1234">', ''],
    ['<link rel=preconnect href="//fonts.gstatic.com">', ''],
    ['<img src="https://fonts.googleapis.com/css2?family=X">', ''],
    ['<style>@font-face{font-family:x;src:local(x),url(/sin-extension)}</style>', ''],
    ['<link rel=stylesheet href=a.css>', '@media screen{@font-face{src:url("sin-extension")}}'],
    ['<i style="background:url(/f.woff2)"></i>', ''],
    ['<style>@import "//fonts.bunny.net/css"</style>', ''],
  ];
  for (const [html, css] of casos) {
    await t.test(html, (s) => {
      const r = revisarDist(fixture(s, { 'index.html': pagina(html), 'a.css': css }));
      assert.ok(codigos(r).includes('fuente-descargada'));
      assert.ok(!JSON.stringify(r).includes('1234'), 'no escribir el payload data: en el reporte');
    });
  }
});

test('omite fuentes local() y data: en CSS, y no llama fuente a un @import remoto genérico', (t) => {
  const r = revisarDist(fixture(t, { 'index.html': pagina(
    '<style>@import "https://cdn.test/styles.css";'
    + '/* @font-face{src:url("/f.woff")} */'
    + '@font-face{src:local(x),url(data:font/woff2;base64,AAAA)}</style>',
  ) }));
  assert.deepEqual(codigos(r), ['stylesheet-externo']);
});

test('CSS importado local se cuenta una sola vez, corta ciclos y revisa fuentes', (t) => {
  const html = pagina('<link rel=stylesheet href=/css/a.css><link rel=stylesheet href="/b%20c.css">');
  const a = '@import url("../b%20c.css?v=1");';
  const b = '@import "/css/a.css"; @font-face{src:url(fuente)}';
  const r = revisarDist(fixture(t, { 'index.html': html, 'css/a.css': a, 'b c.css': b }));
  assert.deepEqual(codigos(r), ['fuente-descargada']);
  assert.equal(r.maxHtmlCss, gzipBytes(html) + gzipBytes(a) + gzipBytes(b));
});

test('resuelve raíz, BASE_PATH, rutas relativas, query, hash y URLs encoded', (t) => {
  const contenido = {
    'index.html': pagina('<link rel=stylesheet href="/mirador/./a%20b.css?x=1&amp;y=2"><script src="/mirador/%C3%B1.js#x"></script>'),
    'sub/index.html': pagina('<link rel=stylesheet href="../a%20b.css"><script src=../%C3%B1.js></script>'),
    'a b.css': 'a{}',
    'ñ.js': 'console.log(1)',
  };
  const d = fixture(t, contenido);
  assert.equal(revisarDist(d, { base: '/mirador/' }).ok, true);
  assert.deepEqual(codigos(revisarDist(d, { base: '/' })), ['archivo-faltante', 'archivo-faltante']);
  writeFileSync(join(d, 'index.html'), contenido['index.html'].replaceAll('/mirador/', '/'));
  assert.equal(revisarDist(d, { base: '/' }).ok, true);
  assert.deepEqual(codigos(revisarDist(d, { base: '/mirador/' })), ['archivo-faltante', 'archivo-faltante']);
});

test('no lee archivos ni recorre directorios fuera de dist, tampoco vía symlink', (t) => {
  const d = fixture(t, {
    'dist/index.html': pagina('<script src="/base/../outside.js"></script><script src="/base/%2foutside.js"></script>'
      + '<script src="/base/enlace.js"></script><link rel=stylesheet href="/base/enlace-dir/outside.css">'),
    'outside.js': 'console.log(1)',
    'otro/index.html': '<h1>fuera de dist</h1>',
    'otro/outside.css': 'a{}',
  });
  symlinkSync(join(d, 'outside.js'), join(d, 'dist/enlace.js'));
  symlinkSync(join(d, 'otro'), join(d, 'dist/enlace-dir'));
  const r = revisarDist(join(d, 'dist'), { base: '/base' });
  assert.deepEqual(codigos(r), Array(4).fill('archivo-faltante'));
  assert.equal(r.paginas, 1);
  assert.equal(r.maxJs, 0);
});

test('el tokenizador ignora comentarios y texto crudo, respeta > citado y detecta meta refresh', (t) => {
  const falso = '<!-- <script src=no.js></script><meta http-equiv=refresh> -->'
    + '<script type=application/json>{"literal":"<script src=no.js><meta http-equiv=refresh>"}</script>'
    + '<style>p::before{content:"<link rel=stylesheet href=no.css><meta http-equiv=refresh>"}</style>'
    + '<textarea><meta http-equiv=refresh></textarea>';
  const meta = '<META content="0;url=/x?y=1>0" HTTP-EQUIV=" Refr&#101;sh ">';
  assert.equal(esRedireccion(falso), false);
  assert.equal(esRedireccion(falso + meta), true);
  const r = revisarDist(fixture(t, {
    'index.html': pagina(falso + '<link title="x > y" rel="stylesheet" href="/a.css">'),
    'a.css': 'a{}',
    'viejo/index.html': pagina(meta),
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.redirecciones, ['viejo/index.html']);
});

function ejecutarCli(t, archivos) {
  const d = fixture(t, archivos);
  const destino = join(d, 'site/scripts/check-budget.mjs');
  mkdirSync(dirname(destino), { recursive: true });
  copyFileSync(SCRIPT, destino);
  const reporte = join(d, 'reportes/astro/presupuesto.json');
  const resultado = spawnSync(process.execPath, ['site/scripts/check-budget.mjs'], {
    cwd: d, env: { ...process.env, BASE_PATH: '/', BUDGET_REPORT: reporte }, encoding: 'utf8',
  });
  assert.ifError(resultado.error);
  assert.equal(resultado.stderr, '');
  assert.doesNotMatch(resultado.stdout, /^BUDGET_REPORT \{|^ *"detalle":/m);
  const json = JSON.parse(readFileSync(reporte, 'utf8'));
  const ejemplo = resultado.stdout.replace(reporte, '<BUDGET_REPORT>').trim();
  t.diagnostic(`exit ${resultado.status}\n${ejemplo}`);
  return { ...resultado, json };
}

test('CLI aislado: escribe JSON real y reporta máximos, empate JS y exit 0', (t) => {
  const ex = ejecutarCli(t, {
    'site/dist/index.html': pagina(),
    'site/dist/pesada/index.html': pagina(`<style>/*${ruido(1000)}*/</style>`),
  });
  assert.equal(ex.status, 0);
  assert.equal(ex.json.ok, true);
  assert.equal(ex.json.rutaMaxHtmlCss, 'pesada/index.html');
  assert.equal(ex.json.rutaMaxJs, null);
  assert.match(ex.stdout, /Máximo HTML\+CSS: .*\(pesada\/index.html\)/);
  assert.match(ex.stdout, /Máximo JS: .*empate: 2 páginas en 0 B/);
  assert.match(ex.stdout, /Páginas con JS > 0 B: 0/);
});

test('CLI aislado: escribe JSON real ante faltante, muestra la ruta JS y sale 1', (t) => {
  const ex = ejecutarCli(t, {
    'site/dist/index.html': pagina('<script src=falta.js></script>'),
    'site/dist/otra/index.html': pagina('<script>console.log(1)</script>'),
  });
  assert.equal(ex.status, 1);
  assert.equal(ex.json.ok, false);
  assert.equal(ex.json.paginasConJs, 1);
  assert.equal(ex.json.rutaMaxJs, 'otra/index.html');
  assert.deepEqual(codigos(ex.json), ['archivo-faltante']);
  assert.match(ex.stdout, /Máximo JS: .*\(otra\/index.html\).+Páginas con JS > 0 B: 1/);
  assert.match(ex.stdout, /FALLA archivo-faltante index.html: script falta.js/);
});

test('CLI aislado: escribe JSON incluso si no existe dist', (t) => {
  const ex = ejecutarCli(t, {});
  assert.equal(ex.status, 1);
  assert.equal(ex.json.ok, false);
  assert.deepEqual(codigos(ex.json), ['error-dist']);
});
