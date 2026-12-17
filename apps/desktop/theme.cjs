const {readFileSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');

module.exports = function desktopTheme(data, nativeTheme) {
  const path = join(data, 'appearance.txt');
  const valid = value => ['system', 'light', 'dark'].includes(value);
  try {
    const saved = readFileSync(path, 'utf8');
    if (valid(saved)) nativeTheme.themeSource = saved;
  } catch {
    // New profiles follow the operating system.
  }
  return value => {
    if (value === undefined) return nativeTheme.themeSource;
    if (!valid(value)) return false;
    writeFileSync(path, value, {mode: 0o600});
    nativeTheme.themeSource = value;
    return value;
  };
};
