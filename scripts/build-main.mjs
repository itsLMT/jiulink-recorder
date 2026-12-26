/**
 * 用 esbuild 把主进程 + preload 打成 CJS（Electron 运行时不需要额外依赖）。
 */
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, '..');

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  sourcemap: false,
  minify: false,
  logLevel: 'info',
  external: ['electron'],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
};

await build({
  ...shared,
  entryPoints: [path.join(root, 'electron', 'main.ts')],
  outfile: path.join(root, 'dist-electron', 'main.cjs'),
});

await build({
  ...shared,
  entryPoints: [path.join(root, 'electron', 'preload.ts')],
  outfile: path.join(root, 'dist-electron', 'preload.cjs'),
});

console.log('jiulu-recorder: main + preload built');
