import { mkdir, readdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const types = {
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
  pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  json: 'application/json; charset=utf-8',
};
async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? files(join(directory, entry.name)) : join(directory, entry.name)))).flat();
}
const root = join(cwd, 'public');
const assets = Object.fromEntries(await Promise.all((await files(root)).sort().map(async file => [
  '/' + relative(root, file), { mime: types[file.split('.').at(-1)] ?? 'application/octet-stream', data: (await readFile(file)).toString('base64') },
])));
const examples = JSON.parse(await readFile(join(root, 'samples/manifest.json'), 'utf8'));
const dist = join(cwd, 'dist');
await mkdir(join(dist, 'server'), { recursive: true });
await mkdir(join(dist, '.openai'), { recursive: true });
await copyFile(join(cwd, '.openai/hosting.json'), join(dist, '.openai/hosting.json'));
await build({
  absWorkingDir: cwd, entryPoints: ['src/worker.mjs'], outfile: 'dist/server/index.js',
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true,
  plugins: [{
    name: 'embedded-site-assets',
    setup(context) {
      context.onResolve({ filter: /^tarnfield:assets$/ }, args => ({ path: args.path, namespace: 'embedded-assets' }));
      context.onLoad({ filter: /.*/, namespace: 'embedded-assets' }, () => ({
        contents: 'export const assets = ' + JSON.stringify(assets) + '; export const examples = ' + JSON.stringify(examples) + ';',
        loader: 'js',
      }));
    },
  }],
});
console.log('Built Tarnfield Workbench.');
