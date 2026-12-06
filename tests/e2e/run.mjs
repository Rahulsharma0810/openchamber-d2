// End-to-end smoke runner: boots the real UI in happy-dom and checks that a
// project .d2 file renders as an SVG. Kept as a thin wrapper so `npm run
// test:e2e` works on a checkout with dependencies installed.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs');
const result = spawnSync(process.execPath, [vitest, 'run', 'tests/ui-boot.test.ts'], {
  cwd: root,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
