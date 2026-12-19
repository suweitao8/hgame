import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { startStudio } from './server.mjs';
import { launchChromium, resolvePlaywright } from '../lib/playwright-resolve.mjs';

export async function checkStudio(root, origin) {
  const {chromium} = resolvePlaywright(import.meta.url, {cwd:root});
  const browser = await launchChromium(chromium);
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (!['http:','https:'].includes(url.protocol) || url.origin === origin) return route.continue();
      errors.push('Unexpected external request ' + url.origin);
      return route.abort();
    });
    assert.equal((await fetch(origin + '/package.json')).status,404);
    assert.equal((await fetch(origin + '/api/notes',{method:'POST'})).status,403);
    const {assets,entry} = await (await fetch(origin + '/api/assets')).json();
    const game = new URL(entry, origin).href;
    assert.equal((await fetch(game,{method:'HEAD'})).status,200);
    await page.goto(origin);
    await page.locator('#game iframe').waitFor();
    await page.waitForFunction(url => document.querySelector('iframe')?.contentWindow.location.href === url,game);
    await page.locator('a[href="#assets"]').click();
    await page.waitForFunction(total => document.querySelector('#count').textContent === total + ' / ' + total,assets.length);
    assert.equal(await page.locator('#list button').count(),assets.length);
    if (assets.length) {
      await page.locator('#search').fill(assets[0].path);
      await page.locator('#file').waitFor();
      assert.equal(await page.locator('#file').textContent(), assets[0].path + ' ↓');
    }
    await page.goBack();
    await page.locator('#game iframe').waitFor();
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
}

async function main() {
  const args = process.argv.slice(2);
  const root = resolve(args.length && !args[0].startsWith('--') ? args.shift() : '.');
  const {origin,server} = await startStudio(root,0);
  try {
    await checkStudio(root,origin);
    if (!args.includes('--release')) args.push('--skip-webasset');
    const script = fileURLToPath(new URL('../accept.mjs',import.meta.url));
    const child = spawn(process.execPath,[script,root,...args],{
      cwd:root, stdio:'inherit', windowsHide:true,
      env:{...process.env,HGAME_STUDIO_ORIGIN:origin,HGAME_STUDIO_ROOT:root},
    });
    const [code] = await once(child,'exit');
    process.exitCode = code ?? 1;
  } finally { server.close(); }
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) await main();
