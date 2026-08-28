/**
 * Re-copies the files that are shared verbatim with the Next.js app so the
 * extension's copy in src/core/ cannot silently drift.
 *
 *   node scripts/sync-core.mjs [path-to-yap-render-app]
 *
 * Default app path: ../yap-render-main (sibling folder).
 *
 * NOT copied: signEngine.js / pipeline.js / index.js — those are the extension's
 * framework-agnostic port of components/avatar/AvatarPlayer.tsx and are meant to
 * be the shared implementation going forward.
 */
import { cpSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const ext = join(here, '..');
const app = resolve(process.argv[2] || join(ext, '..', 'yap-render-main'));

if (!existsSync(app)) {
  console.error(`app folder not found: ${app}`);
  process.exit(1);
}

const pairs = [
  ['components/avatar/textToGloss.js', 'src/core/textToGloss.js'],
  ['components/avatar/glossDictionary.js', 'src/core/glossDictionary.js'],
  ['components/avatar/animations', 'src/core/animations'],
  ['public/models/ybot.glb', 'src/assets/models/ybot.glb'],
  ['public/models/brunette.glb', 'src/assets/models/brunette.glb'],
];

for (const [from, to] of pairs) {
  const src = join(app, from);
  const dst = join(ext, to);
  if (!existsSync(src)) { console.warn(`skip (missing): ${from}`); continue; }
  cpSync(src, dst, { recursive: true });
  console.log(`synced ${from} -> ${to}`);
}

// The app's animation tables use extensionless imports; browsers need `.js`.
execFileSync(process.execPath, [join(here, 'fix-core-imports.mjs')], { stdio: 'inherit' });
// Vendored Three.js addons ship bare `three` specifiers; MV3 pages can't resolve them.
execFileSync(process.execPath, [join(here, 'fix-vendor-imports.mjs')], { stdio: 'inherit' });
console.log('done');
