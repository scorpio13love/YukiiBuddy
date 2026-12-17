import { readFileSync } from 'node:fs';
for (const name of ['contracts','client','host','models','harness','context','capabilities','catalog','builtin-tools','connectors']) {
 const pkg = JSON.parse(readFileSync(`packages/${name}/package.json`));
 if (pkg.name !== `@yukiibuddy/${name}` || !pkg.private) throw new Error('Invalid workspace package');
}
console.log('Workspace manifest checks passed (not a TypeScript type check).');
