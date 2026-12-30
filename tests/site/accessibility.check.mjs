// Chequeos de navegador sobre site/dist (paso 6, docs/guia-astro.md §9): axe WCAG 2.1 AA, U5, U6, U7,
// 360 px sin overflow y lectura con JS apagado. Solo toca localhost: cualquier otra petición es un fallo.
import { createServer } from 'node:http';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import AxeBuilder from '@axe-core/playwright';
import { esRedireccion } from '../../site/scripts/check-budget.mjs';


const dist = resolve(process.env.SITE_DIST || fileURLToPath(new URL('../../site/dist/', import.meta.url)));
const reportPath = process.env.SITE_A11Y_REPORT || join(tmpdir(), 'mirador-civico-cba', 'site-a11y-report.json');
const executablePath = process.env.CHROMIUM_PATH || '/usr/bin/chromium';
const baseParts = (process.env.BASE_PATH || '').split('/').filter(Boolean);
const base = baseParts.length ? `/${baseParts.join('/')}/` : '/';
const NOTA = 'Esto es una anomalía en los datos, no una acusación.';
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const MOBILE = { width: 360, height: 800 };
const DESKTOP = { width: 1280, height: 800 };

const report = { base, dist, muestra: [], redirecciones: [], paginas: {}, fallos: [] };
const fail = (pagina, chequeo, detalle) => report.fallos.push({ pagina, chequeo, detalle });

// ---------- Muestra dinámica a partir de site/dist ----------
async function walk(dir, out = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (e.name.endsWith('.html')) out.push(p);
  }
  return out;
}
const route = (file) => {
  const rel = file.slice(dist.length).split(sep).join('/').replace(/(^|\/)index\.html$/, '$1');
  return `${base}${rel.replace(/^\//, '')}`;
};

async function pickSample() {
  const files = (await walk(dist)).sort();
  const pages = [];
  for (const f of files) {
    const html = await readFile(f, 'utf8');
    const url = route(f);
    if (esRedireccion(html)) { report.redirecciones.push(url); continue; }
    pages.push({ url, html, rel: url.slice(base.length) });
  }
  const by = (re) => pages.filter((p) => re.test(p.rel));
  const sample = [];
  const add = (kind, p) => {
    if (!p) { fail('(muestra)', 'muestra', `No hay página para «${kind}» en site/dist`); return; }
    sample.push({ kind, url: p.url });
  };
  add('home', pages.find((p) => p.rel === ''));
  add('gastos-indice', pages.find((p) => p.rel === 'gastos/'));
  const ejercicios = by(/^gastos\/\d{4}\/$/).sort((a, b) => b.rel.localeCompare(a.rel));
  const reciente = ejercicios[0];
  add('ejercicio', reciente);
  const anio = reciente?.rel.split('/')[1];
  const tipos = by(new RegExp(`^gastos/${anio}/[a-z0-9-]+/$`)).sort((a, b) => a.rel.localeCompare(b.rel));
  const tipo = tipos[0];
  add('tipo', tipo);
  const lista = by(new RegExp(`^${tipo?.rel}jurisdicciones/$`))[0];
  add('vista', lista);
  const fichaJur = by(new RegExp(`^${tipo?.rel}jurisdicciones/[^/]+/$`))[0];
  add('ficha-jurisdiccion', fichaJur);
  const progs = by(new RegExp(`^gastos/\\d{4}/[a-z0-9-]+/programas/[^/]+/$`));
  const conMarca = progs.filter((p) => /class="mk /.test(p.html) && p.html.includes(NOTA))
    .sort((a, b) => b.rel.localeCompare(a.rel))[0];
  const sinMarca = progs.filter((p) => !/class="mk /.test(p.html) && !p.html.includes(NOTA) && /class="sin-marcas"/.test(p.html))
    .sort((a, b) => b.rel.localeCompare(a.rel))[0];
  add('programa-con-marca-anomalia', conMarca);
  add('programa-sin-marca', sinMarca);
  add('indicador-acumulados', pages.find((p) => p.rel === 'gastos/indicadores/acumulados-devengado/'));
  add('epec', pages.find((p) => p.rel === 'empresas-publicas/epec/'));
  for (const [kind, rel] of [
    ['metodologia', 'metodologia/'],
    ['limites-gastos', 'gastos/limites/'],
    ['limites-epec', 'empresas-publicas/limites/'],
    ['glosario', 'glosario/'],
    ['reportar-errores', 'reportar-errores/'],
    ['correcciones', 'correcciones/'],
  ]) add(kind, pages.find((p) => p.rel === rel));
  return sample;
}

// ---------- Servidor estático ----------
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.csv': 'text/csv', '.svg': 'image/svg+xml', '.txt': 'text/plain' };
function startServer() {
  const server = createServer(async (req, res) => {
    try {
      let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (!path.startsWith(base)) throw Object.assign(new Error('fuera de base'), { code: 'ENOENT' });
      path = path.slice(base.length);
      let file = normalize(join(dist, path));
      if (file !== dist && !file.startsWith(dist + sep)) throw Object.assign(new Error('x'), { code: 'ENOENT' });
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404); res.end('no encontrado');
    }
  });
  return new Promise((ok, ko) => {
    server.once('error', ko);
    server.listen(0, '127.0.0.1', () => ok({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

// ---------- Chequeos dentro de la página ----------
function inPageStructure() {
  const out = [];
  const h1s = [...document.querySelectorAll('h1')];
  if (h1s.length !== 1) out.push(`h1: hay ${h1s.length}, debe haber exactamente 1`);
  else if (!h1s[0].textContent.trim()) out.push('h1 vacío');
  for (const [nombre, sel] of [['banner (header)', 'header, [role=banner]'], ['main', 'main, [role=main]'], ['contentinfo (footer)', 'footer, [role=contentinfo]']]) {
    const n = document.querySelectorAll(sel).length;
    if (n !== 1) out.push(`landmark ${nombre}: hay ${n}, debe haber 1`);
  }
  if (document.querySelectorAll('nav, [role=navigation]').length < 1) out.push('landmark navigation (nav): no hay ninguno');
  const skip = [...document.querySelectorAll('a[href^="#"]')].find((a) => /^ir al contenido$/i.test(a.textContent.trim()));
  if (!skip) out.push('falta el enlace «Ir al contenido»');
  else {
    const id = decodeURIComponent(skip.getAttribute('href').slice(1));
    const target = id && document.getElementById(id);
    if (!target) out.push(`«Ir al contenido» apunta a #${id}, que no existe`);
    else if (!target.closest('main, [role=main]')) out.push(`#${id} no es <main> ni está dentro de <main>`);
  }
  return out;
}

function inPageSizes() {
  const srOnly = (el) => {
    if (el.closest('.sr-only, .visually-hidden')) return true;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width <= 1 && r.height <= 1 && (cs.overflow === 'hidden' || cs.clip !== 'auto' || cs.clipPath !== 'none');
  };
  const visible = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: false });
  const desc = (el) => {
    const t = (el.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 50);
    return `<${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}> «${t}»`;
  };
  const u5 = [];
  let u5Revisados = 0;
  let u5Prosa = 0;
  const targets = document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=option], [role=combobox], [role=textbox], [role=slider], [role=searchbox], [tabindex]:not([tabindex="-1"])');
  for (const el of targets) {
    if (!visible(el) || srOnly(el)) continue;
    if (el.matches('main[tabindex]')) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (el.tagName === 'A') {
      const bloque = el.closest('p, li, td, th, dd, dt, figcaption, caption, blockquote');
      const cs = getComputedStyle(el);
      if (bloque && cs.display === 'inline') {
        const resto = bloque.textContent.replace(el.textContent, '').replace(/[\s/·|•:;,.()-]+/g, '');
        if (resto.length > 0) { u5Prosa++; continue; }
      }
    }
    u5Revisados++;
    if (r.width < 43.99 || r.height < 43.99) u5.push(`${desc(el)} mide ${r.width.toFixed(1)}×${r.height.toFixed(1)} px`);
  }
  const u6 = [];
  let u6Nodos = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || !n.textContent.trim() || seen.has(el)) continue;
    if (el.closest('script, style, noscript, template')) continue;
    if (!visible(el) || srOnly(el)) continue;
    seen.add(el);
    u6Nodos++;
    const px = parseFloat(getComputedStyle(el).fontSize);
    if (px < 14 - 0.01) u6.push(`${desc(el)} usa ${px} px`);
  }
  const body = parseFloat(getComputedStyle(document.body).fontSize);
  if (body !== 16) u6.push(`body usa ${body} px, debe ser exactamente 16`);
  const w = window.innerWidth;
  const overflow = [];
  if (document.documentElement.scrollWidth > w) overflow.push(`documentElement.scrollWidth ${document.documentElement.scrollWidth} > ${w}`);
  if (document.body.scrollWidth > w) overflow.push(`body.scrollWidth ${document.body.scrollWidth} > ${w}`);
  if (overflow.length) {
    for (const el of document.body.querySelectorAll('*')) {
      const r = el.getBoundingClientRect();
      if (r.right > w + 0.5 && visible(el) && !srOnly(el) && overflow.length < 12) overflow.push(`${desc(el)} termina en ${r.right.toFixed(1)} px`);
    }
  }
  return { u5, u5Revisados, u5Prosa, u6, u6Nodos, overflow };
}

// Contenido central con JS apagado, específico por tipo de página.
function inPageContent(kind) {
  const errs = [];
  const vis = (el) => el && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const txt = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  const h1 = document.querySelector('h1');
  if (!vis(h1) || !txt(h1)) errs.push('h1 no visible o vacío');
  const main = document.querySelector('main');
  if (!vis(main)) errs.push('main no visible');
  const all = (s) => [...document.querySelectorAll(s)].filter(vis);
  const peso = /^-?\$ ?-?\d{1,3}(\.\d{3})*,\d{2}$|^[+-−]?\d{1,3}(\.\d{3})*,\d %$|^Sin dato$/;
  const montos = (scope, n) => {
    const dts = all(`${scope} dl.montos dt`).map(txt);
    for (const rot of ['Presupuesto vigente', 'Compromiso', 'Devengado', 'Pagado']) if (!dts.includes(rot)) errs.push(`falta el total «${rot}»`);
    const dds = all(`${scope} dl.montos dd`).map(txt);
    if (dds.length < n) errs.push(`hay ${dds.length} montos visibles, se esperaban al menos ${n}`);
    for (const d of dds) if (!peso.test(d)) errs.push(`monto con formato inesperado: «${d}»`);
  };
  const filasN = () => {
    const m = txt(document.querySelector('.conteo') || document.body).match(/Filas: (\d+)/);
    return m ? Number(m[1]) : null;
  };
  if (kind === 'home') {
    const links = all('nav[aria-label="Módulos"] a').map((a) => a.getAttribute('href'));
    if (!links.some((h) => /\/gastos\/$/.test(h))) errs.push('home sin enlace a /gastos/');
    if (!links.some((h) => /\/empresas-publicas\/epec\/$/.test(h))) errs.push('home sin enlace a EPEC');
  } else if (kind === 'gastos-indice') {
    const vistas = all('ul.vistas > li');
    if (vistas.length < 2) errs.push(`índice: ${vistas.length} vistas visibles`);
    if (!vistas.every((li) => /Filas: \d+/.test(txt(li)) && /Corte: \d{2}\/\d{2}\/\d{4}/.test(txt(li)))) errs.push('índice: vistas sin «Filas» o «Corte»');
    if (!all('a[href]').some((a) => /\/gastos\/\d{4}\/$/.test(a.getAttribute('href')))) errs.push('índice: sin enlaces a ejercicios');
  } else if (kind === 'ejercicio') {
    const vistas = all('ul.vistas > li');
    if (vistas.length < 1) errs.push('ejercicio: sin vistas visibles');
    if (!vistas.every((li) => /Filas: \d+/.test(txt(li)) && /Corte: \d{2}\/\d{2}\/\d{4}/.test(txt(li)))) errs.push('ejercicio: vistas sin «Filas» o «Corte»');
    if (all('ul.vistas a[href]').length < 1) errs.push('ejercicio: sin enlaces a tipos');
  } else if (kind === 'tipo') {
    montos('article', 4);
    if (filasN() === null) errs.push('tipo: falta «Filas: N»');
    if (!all('section.marcas-resumen li[data-criterio]').length) errs.push('tipo: sin resumen de marcas');
    for (const d of ['jurisdicciones', 'programas', 'partidas']) if (!all('a[href]').some((a) => a.getAttribute('href').endsWith(`/${d}/`))) errs.push(`tipo: sin enlace a ${d}`);
  } else if (kind === 'vista') {
    const items = all('ul.entidades > li');
    const m = txt(document.querySelector('.conteo') || document.body).match(/Elementos: (\d+)/);
    if (!items.length) errs.push('vista: lista vacía');
    if (!m) errs.push('vista: falta «Elementos: N»');
    else if (Number(m[1]) !== items.length) errs.push(`vista: «Elementos: ${m[1]}» pero hay ${items.length} ítems`);
    if (!items.every((li) => li.querySelector('a[href]') && /\d+ filas?/.test(txt(li)))) errs.push('vista: ítems sin enlace o sin cantidad de filas');
  } else if (kind.startsWith('ficha') || kind.startsWith('programa')) {
    const n = filasN();
    const filas = all('ol.filas > li.fila');
    if (n === null) errs.push('ficha: falta «Filas: N»');
    else if (n !== filas.length) errs.push(`ficha: «Filas: ${n}» pero hay ${filas.length} filas visibles`);
    montos('ol.filas > li.fila:first-child', 4);
    if (!all('section.marcas h2').length) errs.push('ficha: sin sección de marcas');
    const marcas = all('.mk');
    if (kind === 'programa-con-marca-anomalia') {
      if (!marcas.length) errs.push('programa con marca: ninguna marca visible');
      const notas = all('.mk p.nota, .mk .anomalia').filter((e) => txt(e).includes('Esto es una anomalía en los datos, no una acusación.'));
      if (!notas.length) errs.push('programa con marca: nota literal de anomalía no visible');
    }
    if (kind === 'programa-sin-marca') {
      if (marcas.length) errs.push(`programa sin marca: hay ${marcas.length} marcas`);
      if (!all('.sin-marcas').length) errs.push('programa sin marca: falta «Sin marcas registradas»');
      if (txt(main).includes('Esto es una anomalía en los datos, no una acusación.')) errs.push('programa sin marca: muestra la nota de anomalía');
    }
  } else if (kind === 'indicador-acumulados') {
    const dds = all('dl.montos dd.num').map(txt);
    if (dds.length < 4 || !dds.every((d) => /^\d{1,3}(\.\d{3})*$/.test(d))) errs.push(`indicador: cifras visibles inesperadas ${JSON.stringify(dds)}`);
  } else if (kind === 'epec') {
    if (all('main table tbody tr').length < 1) errs.push('epec: sin filas de tabla visibles');
    if (!all('main table th').length) errs.push('epec: tabla sin encabezados');
    const definiciones = all('main .tabla-datos thead th.col-num a[href*="/glosario/#"]');
    if (definiciones.length !== 3 || definiciones.some((a) => !txt(a).startsWith('Definición'))) {
      errs.push('epec: no se ven las tres definiciones de las columnas');
    }
    // Cifras: cada celda numérica de la tabla y cada cifra de la cronología deben verse y no estar vacías.
    const celdas = [...document.querySelectorAll('main .tabla-datos td.col-num')];
    if (!celdas.length) errs.push('epec: la tabla no tiene celdas numéricas');
    for (const td of celdas) {
      const n = td.querySelector('.num');
      const esperado = td.getAttribute('data-valor');
      if (!n || !vis(n) || !txt(n)) errs.push(`epec: cifra oculta o vacía en celda «${td.getAttribute('data-label')}»`);
      else if (esperado !== null && txt(n) !== esperado) errs.push(`epec: celda «${txt(n)}» distinta de data-valor «${esperado}»`);
    }
    const cifras = [...document.querySelectorAll('main .entrada .valor .num')];
    if (!cifras.length) errs.push('epec: la cronología no tiene cifras');
    const ocultas = cifras.filter((n) => !vis(n) || !txt(n));
    if (ocultas.length) errs.push(`epec: ${ocultas.length} de ${cifras.length} cifras de la cronología ocultas o vacías`);
  } else {
    const esperado = {
      metodologia: 'Cómo se verifica',
      'limites-gastos': 'Acumulados y cortes',
      'limites-epec': 'Cómo leer los estados',
      glosario: 'Presupuesto vigente',
      'reportar-errores': 'Abrir un reporte en GitHub',
      correcciones: 'Acá se registran, con su fecha, las correcciones',
    }[kind];
    if (!esperado || !all('main p, main a, main h2, main h3, main dt').some((el) => txt(el).includes(esperado))) {
      errs.push(`${kind}: no se ve «${esperado}»`);
    }
  }
  return errs;
}

// ---------- Ejecución ----------
async function main() {
  const sample = await pickSample();
  report.muestra = sample;
  const { server, origin } = await startServer();
  let browser;
  try {
    browser = await chromium.launch({
      executablePath,
      args: ['--no-sandbox', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    });
    for (const { kind, url } of sample) {
      const entry = { kind, url, chequeos: {} };
      report.paginas[url] = entry;
      const ctx = { solicitudesExternas: [], solicitudesFallidas: [] };
      const open = async (viewport, javaScriptEnabled) => {
        const context = await browser.newContext({ viewport, javaScriptEnabled, serviceWorkers: 'block' });
        const page = await context.newPage();
        await page.route('**/*', (route) => {
          const u = route.request().url();
          const propio = (() => { try { return new URL(u).origin === origin; } catch { return false; } })();
          if (propio || u.startsWith('data:') || u.startsWith('about:')) return route.continue();
          ctx.solicitudesExternas.push(u);
          return route.abort();
        });
        page.on('response', (r) => { if (r.status() >= 400 && new URL(r.url()).origin === origin) ctx.solicitudesFallidas.push(`${r.status()} ${r.url()}`); });
        const resp = await page.goto(origin + url, { waitUntil: 'load' });
        if (!resp || resp.status() !== 200) fail(url, 'carga', `estado ${resp?.status()}`);
        return { context, page };
      };
      const record = (chequeo, errores, extra = {}) => {
        entry.chequeos[chequeo] = { ok: errores.length === 0, errores, ...extra };
        for (const e of errores) fail(url, chequeo, e);
      };
      try {
        // 360 px con JS: estructura, tamaños, overflow, axe.
        {
          const { context, page } = await open(MOBILE, true);
          record('U7-estructura', await page.evaluate(inPageStructure));
          await page.keyboard.press('Tab');
          const foco = await page.evaluate(() => document.activeElement?.textContent.trim());
          record('U7-skip-link-primer-foco', /^Ir al contenido$/i.test(foco || '') ? [] : [`el primer Tab enfoca «${foco}»`]);
          const s = await page.evaluate(inPageSizes);
          record('U5-objetivos-44px', s.u5, { revisados: s.u5Revisados, enProsaExcluidos: s.u5Prosa });
          record('U6-texto-14px', s.u6, { nodosRevisados: s.u6Nodos });
          record('overflow-360', s.overflow);
          const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
          record('axe-360', axe.violations.map((v) => `${v.id} (${v.impact}): ${v.help} · ${v.nodes.length} nodos · ${v.nodes.slice(0, 5).map((n) => n.target.join(' ')).join(' | ')}`),
            { violaciones: axe.violations.length, pasadas: axe.passes.length });
          await context.close();
        }
        // Escritorio con JS: axe.
        {
          const { context, page } = await open(DESKTOP, true);
          const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
          record('axe-1280', axe.violations.map((v) => `${v.id} (${v.impact}): ${v.help} · ${v.nodes.length} nodos · ${v.nodes.slice(0, 5).map((n) => n.target.join(' ')).join(' | ')}`),
            { violaciones: axe.violations.length, pasadas: axe.passes.length });
          await context.close();
        }
        // JS apagado a 360 px.
        {
          const { context, page } = await open(MOBILE, false);
          record('sin-js-contenido', await page.evaluate(inPageContent, kind));
          record('sin-js-estructura', await page.evaluate(inPageStructure));
          await context.close();
        }
        record('red-solo-local', [
          ...ctx.solicitudesExternas.map((u) => `petición externa bloqueada: ${u}`),
          ...ctx.solicitudesFallidas.map((u) => `respuesta de error: ${u}`),
        ]);
      } catch (error) {
        fail(url, 'ejecución', error.message);
        entry.chequeos.ejecucion = { ok: false, errores: [error.message] };
      }
      const malos = Object.entries(entry.chequeos).filter(([, c]) => !c.ok).map(([k]) => k);
      console.log(`${malos.length ? 'FALLO' : 'OK   '} ${kind.padEnd(28)} ${url}${malos.length ? `  [${malos.join(', ')}]` : ''}`);
    }
  } finally {
    await browser?.close();
    server.close();
  }
  report.resumen = { paginas: sample.length, redirecciones: report.redirecciones.length, fallos: report.fallos.length };
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Reporte: ${reportPath}`);
  for (const f of report.fallos) console.error(`FALLO ${f.pagina} · ${f.chequeo}: ${f.detalle}`);
  if (report.fallos.length) process.exitCode = 1;
}

main().catch(async (error) => {
  console.error(error);
  report.fallos.push({ pagina: '(general)', chequeo: 'ejecución', detalle: error.message });
  await mkdir(dirname(reportPath), { recursive: true }).catch(() => {});
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`).catch(() => {});
  process.exitCode = 1;
});
