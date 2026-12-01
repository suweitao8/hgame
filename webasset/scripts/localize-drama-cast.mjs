import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { applyCastLocalization, planCastLocalization, restoreCastLocalization } from '../lib/drama-cast-localization.mjs';

const { values } = parseArgs({ options: {
  slug: { type: 'string' },
  apply: { type: 'boolean' },
  restore: { type: 'string' },
} });

try {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(values.slug || '') || (values.restore && values.apply)) {
    throw new Error('Usage: localize-drama-cast.mjs --slug <id> [--apply | --restore <backup>]');
  }
  const root = fileURLToPath(new URL('../data/drama/', import.meta.url));
  const projectDir = path.join(root, values.slug);
  if (values.restore) {
    console.log(JSON.stringify({ restoredFiles: restoreCastLocalization(projectDir, values.restore) }, null, 2));
  } else {
    const rulesPath = path.join(projectDir, 'design', 'CAST-LOCALIZATION.json');
    const rules = JSON.parse(fs.readFileSync(rulesPath, 'utf8').replace(/^\uFEFF/u, ''));
    const plan = planCastLocalization(projectDir, rules);
    const backup = values.apply ? applyCastLocalization(plan) : null;
    console.log(JSON.stringify({
      mode: values.apply ? 'apply' : 'preview', backup,
      files: [...plan.files.keys()], speechChanges: plan.speechChanges,
    }, null, 2));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
