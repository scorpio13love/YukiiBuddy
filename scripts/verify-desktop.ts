import {spawnSync} from 'node:child_process';
const {status}=spawnSync('python3',['scripts/verify-desktop.py',...process.argv.slice(2)],{stdio:'inherit'});
process.exitCode=status??1;
