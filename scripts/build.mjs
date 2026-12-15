// Loading the repo root as an unpacked extension would make the browser scan node_modules.
import { cpSync, rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'dist', 'extension');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const item of ['manifest.json', 'src', 'icons']) {
  cpSync(join(ROOT, item), join(OUT, item), { recursive: true });
}
console.log(`extension built in ${OUT}`);
