import { relative } from 'node:path';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const html = readFileSync('dist/index.html', 'utf8');
if (!html.includes('<head>')) throw Error('Не удалось добавить политику безопасности в HTML.');
writeFileSync(
  'dist/index.html',
  html.replace(
    '<head>',
    `<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'" />`,
  ),
);

// В dist уже есть файлы public и все обработчики с именами, назначенными Vite.
const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name !== 'sw.js')
  .map((entry) => relative('dist', entry.parentPath + '/' + entry.name).replaceAll('\\', '/'))
  .sort();
const worker = readFileSync('scripts/sw.js', 'utf8');
const hash = createHash('sha256').update(worker);
for (const name of files) hash.update(name).update(readFileSync('dist/' + name));
const version = hash.digest('hex').slice(0, 20);
writeFileSync(
  'dist/sw.js',
  'const version = "' + version + '";\nconst files = ' + JSON.stringify(files) + ';\n' + worker,
);
