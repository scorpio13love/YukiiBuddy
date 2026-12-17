import { importSkill } from '../packages/capabilities/src/skill-import.ts';
const [, , root, version] = process.argv;
if (!root) throw Error('Usage: pnpm skill:import <directory> [version]');
const result = importSkill(root, undefined, version);
console.log('Installed', result.id, result.version, result.files?.length, 'files');
