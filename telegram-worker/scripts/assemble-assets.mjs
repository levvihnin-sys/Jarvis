// Собирает статику для Worker'а: Mini App — в корень, кабинет заведения — в /cabinet/.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.resolve(import.meta.dirname, '../public');
const app = path.join(root, 'telegram-app/dist');
const cabinet = path.join(root, 'venue-dashboard/dist');

for (const dir of [app, cabinet]) {
  if (!existsSync(dir)) throw new Error(`Нет сборки ${dir} — сначала npm run build в этом пакете`);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
cpSync(app, out, { recursive: true });
cpSync(cabinet, path.join(out, 'cabinet'), { recursive: true });
console.log(`assets → ${out}`);
