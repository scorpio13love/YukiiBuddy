// Executable entry points only. Never stringify a thrown value: even Error.code
// and cause may be supplied by a remote service, a plugin or a filesystem.
const { writeSync } = require('node:fs');
const categories = new Map([
  ['EADDRINUSE', 'PORT_BUSY'],
  ['EACCES', 'ACCESS_DENIED'],
  ['ENOENT', 'FILE_MISSING'],
  ['ENOSPC', 'DISK_FULL'],
  ['ERR_SQLITE_ERROR', 'DATABASE_ERROR'],
  ['ERR_INVALID_ARG_VALUE', 'INVALID_CONFIGURATION'],
]);
process.on('uncaughtException', (error, origin) => {
  let category = origin === 'unhandledRejection' ? 'REJECTED' : 'UNCAUGHT';
  try { category = categories.get(error?.code) ?? category; } catch {}
  try { writeSync(2, 'YukiiBuddy stopped: ' + category + '\n'); }
  finally { process.exit(1); }
});
