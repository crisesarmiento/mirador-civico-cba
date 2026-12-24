import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Los builds de prueba enlazan node_modules. No compartir el almacén de
// colecciones de Astro ni la caché de Vite: las suites corren en paralelo.
export function aislarCache(dir) {
  const config = join(dir, 'astro.config.mjs');
  renameSync(config, join(dir, 'astro.config.original.mjs'));
  writeFileSync(config, `import config from './astro.config.original.mjs';
export default { ...config, cacheDir: './.cache-astro', vite: { ...config.vite, cacheDir: './.cache-vite' } };
`);
}
