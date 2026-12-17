// Keep the development helper in sync with the packaged Electron app.
import { copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const base = process.argv[2] || 'native/device-agent/target/release/yukii-automation';
if (process.platform === 'darwin') {
  execFileSync(
    'swiftc',
    [
      '-parse-as-library',
      '-O',
      'native/device-agent/Observe.swift',
      'native/device-agent/OpenApplication.swift',
      'native/device-agent/freefall/Sources/FreefallCore/OpenTarget.swift',
      '-o',
      base + '-observe',
    ],
    { stdio: 'inherit' },
  );
}

if (process.platform === 'darwin') {
  execFileSync(
    'swiftc',
    [
      '-O',
      'native/device-agent/Guide.swift',
      '-Xlinker',
      '-sectcreate',
      '-Xlinker',
      '__TEXT',
      '-Xlinker',
      '__info_plist',
      '-Xlinker',
      'native/device-agent/Guide.plist',
      '-o',
      base + '-guide',
    ],
    { stdio: 'inherit' },
  );
}

if (process.platform === 'darwin') {
  const source = 'native/device-agent/freefall';
  execFileSync('swift', ['build', '--package-path', source, '-c', 'release', '--product', 'YukiiInput'], { stdio: 'inherit' });
  copyFileSync(source + '/.build/release/YukiiInput', base + '-input');
}
