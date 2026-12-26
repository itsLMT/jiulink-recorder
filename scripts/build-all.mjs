/**
 * 一次构建渲染进程（主界面 + 悬浮控制条）与主进程。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run([path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build']);
run([path.join(root, 'scripts', 'build-main.mjs')]);
