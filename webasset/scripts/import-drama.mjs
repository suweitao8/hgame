import { parseArgs } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importDramaPackage } from '../lib/drama-server.mjs';

const WEBASSET_ROOT = fileURLToPath(new URL('..', import.meta.url));

const { values } = parseArgs({
  options: {
    source: { type: 'string', short: 's' },
    slug: { type: 'string' },
    ratio: { type: 'string', default: '16:9' },
    root: { type: 'string' },
  },
});

if (!values.source) {
  console.error('用法: node webasset/scripts/import-drama.mjs --source <dir> [--slug <slug>] [--ratio 9:16|16:9]');
  process.exit(1);
}

const dramaRoot = values.root
  ? path.resolve(values.root)
  : path.join(WEBASSET_ROOT, 'data', 'drama');

const result = await importDramaPackage({
  sourceDir: values.source,
  dramaRoot,
  slug: values.slug || '',
  aspectRatio: values.ratio || '16:9',
});

console.log(JSON.stringify({
  ok: true,
  slug: result.slug,
  name: result.project.name,
  aspectRatio: result.project.aspectRatio,
  resolution: result.project.resolution,
  counts: result.counts,
  projectDir: result.projectDir,
}, null, 2));
