/** Lightweight preflight: JSON validity + JS syntax for every source file. */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === 'node_modules') continue;
      walk(full);
    } else if (name.endsWith('.js') || name.endsWith('.mjs')) {
      try {
        execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
      } catch (error) {
        failures += 1;
        console.error(`SYNTAX  ${full.replace(root, '.')}`);
        console.error(String(error.stderr || error.message).split('\n').slice(0, 4).join('\n'));
      }
    }
  }
}

// manifest + any JSON
JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
console.log('manifest.json  OK');

walk(join(root, 'src'));
walk(join(root, 'scripts'));

if (failures) {
  console.error(`\n${failures} file(s) failed syntax check`);
  process.exit(1);
}
console.log('all JS files parsed OK');
