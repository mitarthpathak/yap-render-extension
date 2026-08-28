/**
 * The app's animation tables use extensionless relative imports
 * (`import { A } from './Alphabets/A'`). Next.js/webpack resolves those; native
 * browser ES modules do not. This adds the `.js` extension in src/core/animations
 * so the files load unbundled. Run automatically by sync-core.mjs.
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'core', 'animations');
let changed = 0;

function walk(d) {
  for (const name of readdirSync(d)) {
    const full = join(d, name);
    if (statSync(full).isDirectory()) { walk(full); continue; }
    if (!name.endsWith('.js')) continue;
    const src = readFileSync(full, 'utf8');
    const next = src.replace(
      /(from\s+['"])(\.\.?\/[^'"]+?)(['"])/g,
      (m, pre, spec, post) => (/\.(js|json|mjs)$/.test(spec) ? m : `${pre}${spec}.js${post}`),
    );
    if (next !== src) { writeFileSync(full, next); changed += 1; console.log(`fixed ${name}`); }
  }
}

walk(dir);
console.log(changed ? `patched ${changed} file(s)` : 'nothing to patch');
