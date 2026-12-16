/**
 * Builds the Loan Desk into dist/ as plain static files:
 *   index.html (ExcelJS + app inlined), sw.js, manifest.webmanifest, icons.
 *
 * Needs only Node: no npm packages.
 *
 * The page's Content-Security-Policy allows only scripts whose SHA-256 is
 * listed. Those hashes are computed here from the exact bytes written, so an
 * edit to src/app.js can never leave a stale hash (which would blank the app).
 */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = (f) => join(here, 'src', f);
const out = join(here, 'dist');

const sha = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;

/** Core modules in dependency order. Each is plain ESM, unit-tested on its own in Node. */
export const CORE = ['money', 'dates', 'areas', 'model', 'merge', 'integrity', 'excel', 'state'];

const IMPORT = /^import\s*\{([^}]*)\}\s*from\s*'(\.{1,2}\/[^']+)';?[ \t]*$/gm;
const EXPORTED = /^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm;
const ns = (path) => `__${basename(path, '.js')}`;
const rewriteImports = (code) => code.replace(IMPORT, (_, names, path) => `const {${names}} = ${ns(path)};`);

/**
 * One classic script, no module loader: every core module becomes a namespace object
 * (its own scope, so names never collide) and the app parts share one strict scope.
 */
export function bundle() {
  const parts = [];
  for (const name of CORE) {
    const code = readFileSync(src(`core/${name}.js`), 'utf8');
    const names = [...code.matchAll(EXPORTED)].map((m) => m[1]);
    const body = rewriteImports(code).replace(/^export\s+/gm, '');
    parts.push(`const __${name} = (() => {\n${body}\nreturn { ${names.join(', ')} };\n})();`);
  }
  const appFiles = readdirSync(src('app')).filter((f) => f.endsWith('.js')).sort();
  for (const f of appFiles) parts.push(`/* ${f} */\n${rewriteImports(readFileSync(src(`app/${f}`), 'utf8'))}`);
  const out = `(() => {\n'use strict';\n${parts.join('\n')}\n})();\n`;
  const left = /^\s*(import|export)\s/m.exec(out);
  if (left) throw new Error(`unbundled ${left[1]} statement left in the app script`);
  return out;
}

export function build() {
  // ExcelJS 4.4.0 (MIT, vendor/exceljs-LICENSE) is vendored so the build needs no npm install.
  const excel = readFileSync(join(here, 'vendor', 'exceljs-4.4.0.min.js'), 'utf8');
  const app = bundle();
  for (const [name, code] of [['exceljs', excel], ['app', app]]) {
    if (code.includes('</script')) throw new Error(`${name} contains "</script" and cannot be inlined`);
  }
  const shell = readFileSync(src('shell.html'), 'utf8');
  if (!shell.includes('__SCRIPT_HASHES__') || !shell.includes('<!--SCRIPTS-->')) throw new Error('shell.html placeholders missing');

  const html = shell
    .replace('__SCRIPT_HASHES__', `${sha(excel)} ${sha(app)}`)
    .replace('<!--SCRIPTS-->', () => `<script>${excel}</script>\n<script>${app}</script>`);

  const icons = ['icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
  // Inter 4 (SIL OFL 1.1, vendor/fonts/Inter-OFL.txt), self-hosted: the CSP allows no remote fonts.
  const fonts = ['inter-latin-wght-normal.woff2', 'inter-latin-ext-wght-normal.woff2'];
  const files = ['./', 'index.html', 'manifest.webmanifest', ...icons, ...fonts];
  const version = createHash('sha256')
    .update(html)
    .update(readFileSync(src('manifest.webmanifest')))
    .update(fonts.map((f) => readFileSync(join(here, 'vendor', 'fonts', f)).length).join(','))
    .digest('hex')
    .slice(0, 12);
  const sw = readFileSync(src('sw.js'), 'utf8')
    .replace('__VERSION__', version)
    .replace('__FILES__', JSON.stringify(files));

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'index.html'), html);
  writeFileSync(join(out, 'sw.js'), sw);
  copyFileSync(src('manifest.webmanifest'), join(out, 'manifest.webmanifest'));
  for (const i of icons) copyFileSync(join(here, 'icons', i), join(out, i));
  for (const f of fonts) copyFileSync(join(here, 'vendor', 'fonts', f), join(out, f));
  // GitHub Pages: serve files as-is (no Jekyll processing).
  writeFileSync(join(out, '.nojekyll'), '');
  return { dir: out, version, bytes: Buffer.byteLength(html) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = build();
  console.log(`Built ${r.dir} (version ${r.version}, index.html ${(r.bytes / 1024).toFixed(0)} KB)`);
}
