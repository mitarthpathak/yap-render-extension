/**
 * Rewrites the bare `three` / `three/addons/` specifiers in the vendored Three.js
 * addons to relative paths.
 *
 * MV3's default extension-page CSP (`script-src 'self'`) blocks both inline and
 * external `<script type="importmap">`, so a bare `three` specifier can never be
 * resolved on an extension page — every import has to be a real relative URL.
 * Three.js ships its addons with `from 'three'`; run this after dropping a fresh
 * copy into src/vendor/ (or after `sync-core.mjs`, which calls it).
 *
 *   node scripts/fix-vendor-imports.mjs
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const vendor = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'vendor');
const threeModule = join(vendor, 'three.module.js');
const addons = join(vendor, 'addons');
let changed = 0;

function toRelative(fromFile, toFile) {
  let spec = relative(dirname(fromFile), toFile).replace(/\\/g, '/');
  if (!spec.startsWith('.')) spec = './' + spec;
  return spec;
}

/** Rewrite only real import/export statement lines — never JSDoc (`* @three_import …`). */
function rewriteLine(line, threeSpec, addonsSpec) {
  if (/^\s*\*/.test(line)) return line;
  return line
    .replace(/(\bfrom\s+['"])three\/addons\//g, `$1${addonsSpec}`)
    .replace(/(\bfrom\s+['"])three(['"])/g, `$1${threeSpec}$2`);
}

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) { walk(full); continue; }
    if (!name.endsWith('.js')) continue;
    const src = readFileSync(full, 'utf8');
    const threeSpec = toRelative(full, threeModule);
    const addonsSpec = toRelative(full, addons) + '/';
    const next = src.split('\n').map((line) => rewriteLine(line, threeSpec, addonsSpec)).join('\n');
    if (next !== src) { writeFileSync(full, next); changed += 1; console.log(`fixed ${relative(vendor, full)}`); }
  }
}

walk(addons);
console.log(changed ? `patched ${changed} file(s)` : 'nothing to patch');
