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
 *   shared/html/*   →  into both index.html files, between the markers
 *                      <!-- @shared name --> and <!-- @end name -->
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

// ── HTML partials ──────────────────────────────────────────────────
// shared/html/<name>.html replaces whatever sits between
//   <!-- @shared <name> -->   and   <!-- @end <name> -->
// in each app's index.html, indented to match the opening marker. This keeps
// markup that must be identical in both apps in one place without a build step.
const PAGES = ['apps/desktop/index.html', 'apps/web/index.html'];
const htmlDir = join(root, 'shared', 'html');
const partials = existsSync(htmlDir) ? readdirSync(htmlDir).filter((n) => n.endsWith('.html')).sort() : [];

for (const page of PAGES) {
  const pagePath = join(root, page);
  const before = readFileSync(pagePath, 'utf8');
  let after = before;
  for (const file of partials) {
    const name = file.replace(/\.html$/, '');
    const marker = new RegExp(`^([ \\t]*)<!-- @shared ${name} -->[\\s\\S]*?<!-- @end ${name} -->`, 'm');
    const m = marker.exec(after);
    if (!m) continue;
    total++;
    const indent = m[1];
    const body = readFileSync(join(htmlDir, file), 'utf8').trimEnd().split('\n')
      .map((line) => (line ? indent + line : line)).join('\n');
    const block = `${indent}<!-- @shared ${name} -->\n${body}\n${indent}<!-- @end ${name} -->`;
    if (block === m[0]) continue;
    after = after.slice(0, m.index) + block + after.slice(m.index + m[0].length);
    if (check) {
      stale++;
      console.error(`out of sync: ${page}  (partial: shared/html/${file})`);
    } else {
      written++;
      console.log(`updated ${page}  ← shared/html/${file}`);
    }
  }
  if (!check && after !== before) writeFileSync(pagePath, after);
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
