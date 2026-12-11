#!/usr/bin/env node
/**
 * Copies everything in shared/ into both apps.
 *
 *   node scripts/sync-shared.mjs           write the copies
 *   node scripts/sync-shared.mjs --check   exit 1 if any copy is missing or differs (CI)
 *
 * shared/ is the source of truth. The copies are committed so that the web app
 * stays a plain static folder and the desktop app needs no build step.
 *
 *   shared/js/*     →  apps/desktop/src/           and  apps/web/js/
 *   shared/css/*    →  apps/desktop/styles/        and  apps/web/css/
 *   shared/fonts/*  →  apps/desktop/styles/fonts/  and  apps/web/css/fonts/
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');

const TARGETS = {
  js: ['apps/desktop/src', 'apps/web/js'],
  css: ['apps/desktop/styles', 'apps/web/css'],
  // Next to the stylesheets, so tokens.css can use the same relative URL in both apps
  fonts: ['apps/desktop/styles/fonts', 'apps/web/css/fonts'],
};

let stale = 0;
let written = 0;
let total = 0;

for (const [kind, dests] of Object.entries(TARGETS)) {
  const srcDir = join(root, 'shared', kind);
  if (!existsSync(srcDir)) continue;
  for (const name of readdirSync(srcDir).sort()) {
    if (name.startsWith('.')) continue;
    const source = readFileSync(join(srcDir, name));
    for (const dest of dests) {
      total++;
      const target = join(root, dest, name);
      const same = existsSync(target) && readFileSync(target).equals(source);
      if (same) continue;
      const rel = relative(root, target);
      if (check) {
        stale++;
        console.error(`out of sync: ${rel}  (source: shared/${kind}/${name})`);
      } else {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, source);
        written++;
        console.log(`wrote ${rel}`);
      }
    }
  }
}

if (check) {
  if (stale) {
    console.error(`\n${stale} of ${total} copies differ from shared/. Run: node scripts/sync-shared.mjs`);
    process.exit(1);
  }
  console.log(`shared/ is in sync (${total} copies).`);
} else {
  console.log(written ? `${written} of ${total} copies updated.` : `Nothing to do — ${total} copies already match.`);
}
