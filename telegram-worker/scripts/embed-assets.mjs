// Встраивает собранную статику (public/) прямо в код Worker'а — для деплоя без Workers Static Assets
// (например, из окружения, где загрузка статики через API недоступна). Результат: src/static.generated.ts
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};
const TEXT = new Set(['.html', '.js', '.css', '.svg', '.json', '.txt']);

const files = {};
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else {
      const ext = path.extname(name).toLowerCase();
      const rel = '/' + path.relative(root, p).split(path.sep).join('/');
      const buf = readFileSync(p);
      files[rel] = TEXT.has(ext)
        ? { type: TYPES[ext], text: buf.toString('utf8') }
        : { type: TYPES[ext] ?? 'application/octet-stream', base64: buf.toString('base64') };
    }
  }
})(root);

const out = path.resolve(import.meta.dirname, '../src/static.generated.ts');
writeFileSync(
  out,
  `// Сгенерировано scripts/embed-assets.mjs — не редактировать и не коммитить.\n` +
    `export const STATIC: Record<string, { type: string; text?: string; base64?: string }> = ${JSON.stringify(files)};\n`,
);
console.log(`embedded ${Object.keys(files).length} files → ${out}`);
