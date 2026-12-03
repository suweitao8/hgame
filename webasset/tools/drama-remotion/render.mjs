import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { openBrowser, renderMedia, selectComposition } from '@remotion/renderer';

const [input, publicDir, outputLocation, outDir] = process.argv.slice(2);
const inputProps = JSON.parse(await readFile(input, 'utf8'));
const serveUrl = await bundle({
  entryPoint: fileURLToPath(new URL('./composition.jsx', import.meta.url)),
  publicDir,
  outDir,
});
const browser = await openBrowser('chrome');
try {
  const composition = await selectComposition({ serveUrl, id: 'Storyboard', inputProps, puppeteerInstance: browser });
  await renderMedia({
    serveUrl, composition, inputProps, outputLocation, codec: 'h264', muted: true,
    crf: 19, x264Preset: 'veryfast', concurrency: Number(process.env.REMOTION_CONCURRENCY) || 2, isProduction: false,
    puppeteerInstance: browser,
  });
} finally {
  await browser.close({ silent: true });
}
