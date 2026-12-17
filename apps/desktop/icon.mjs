import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// Keep Finder and the development Dock icon on the same artwork.
export function buildIcon(stage, resources) {
  const set = join(stage, 'YukiiBuddy.iconset');
  mkdirSync(set);
  for (const points of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const size = String(points * scale);
      const name = `icon_${points}x${points}${scale === 2 ? '@2x' : ''}.png`;
      execFileSync('sips', ['-z', size, size, join(import.meta.dirname, 'yukii.png'), '--out', join(set, name)]);
    }
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', join(resources, 'YukiiBuddy.icns')]);
}
