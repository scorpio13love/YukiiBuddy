import { spawnSync } from 'node:child_process';

const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (!['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG', 'DEVELOPER_DIR', 'DEEPSEEK_API_KEY'].includes(key)) {
    delete env[key];
  }
}
const { status } = spawnSync('python3', ['scripts/verify-mac-control.py', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env,
});
process.exitCode = status ?? 1;
