import { readdirSync, existsSync, copyFileSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = dirname(fileURLToPath(import.meta.url));
const root = resolve(folder, '..');
const project = process.argv.slice(2).find(v => v !== '--force');
const overwrite = process.argv.includes('--force');
if (!project) {
  console.error('Usage: node scripts/install.mjs <threejs-project-directory> [--force]');
  process.exit(2);
}
const target = resolve(project);
if (!existsSync(target) || !statSync(target).isDirectory()) {
  console.error(`Project directory does not exist: ${target}`);
  process.exit(2);
}
const runtime = join(root, 'runtime');
const files = readdirSync(runtime).filter(name => name.endsWith('.js'));
const destination = join(target, 'src', 'visual', 'gamehub-hand-ink-toon');
const conflicts = files.filter(file => existsSync(join(destination, file)));
if (conflicts.length && !overwrite) {
  console.error(`Refusing to overwrite existing skill modules: ${conflicts.join(', ')}. Use --force to replace.`);
  process.exit(3);
}
mkdirSync(destination, { recursive: true });
for (const file of files) copyFileSync(join(runtime, file), join(destination, file));
console.log(`Installed ${files.length} GameHub Hand Ink Toon modules into: ${destination}`);
console.log('Three.js dependency: npm install three@0.187.0 (if missing).');
console.log("Import: import { HandInkPipeline } from './src/visual/gamehub-hand-ink-toon/HandInkPipeline.js';");
console.log('This script never edits package.json, existing game logic or source assets.');
