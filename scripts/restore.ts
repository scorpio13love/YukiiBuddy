import '../packages/host/src/private-logs.cjs';
import { restoreBackup } from '../packages/host/src/storage.ts';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { once } from 'node:events';
const [archive, destination] = process.argv.slice(2);
if (!archive || !destination || !process.stdin.isTTY) {
  console.error('请在本机终端运行 node scripts/restore.ts <备份文件> <新目录>');
  process.exitCode = 1;
} else {
  const input = createInterface({
    input: process.stdin,
    output: new Writable({
      write(_data, _encoding, done) {
        done();
      },
    }),
    terminal: true,
    historySize: 0,
  });
  process.stderr.write('备份密码（不回显）');
  const [password] = await once(input, 'line');
  input.close();
  console.error('');
  try {
    await restoreBackup(archive, destination, password);
    console.log('已恢复到新目录。请使用新目录中的 host.sqlite 启动工作台，并重新检查授权。');
  } catch {
    console.error('恢复失败，请检查密码、备份完整性、可用空间及目标目录是否已存在。');
    process.exitCode = 1;
  }
}
