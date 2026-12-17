import { Monitor, Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';

function apply(value: string | null) {
  const theme = value === 'light' || value === 'dark' ? value : 'system';
  document.documentElement.dataset.theme = theme;
  return theme;
}

export function ThemePicker({ previews = false }: { previews?: boolean }) {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || 'system');
  useEffect(() => {
    const syncTheme = () => setTheme(document.documentElement.dataset.theme || "system");
    window.addEventListener("theme-changed", syncTheme);
    if (window.buddyDesktop?.theme) {
      let current = true;
      void window.buddyDesktop.theme().then(value => {
        if (current && !document.documentElement.dataset.theme) setTheme(apply(value));
      });
      return () => { current = false; window.removeEventListener("theme-changed", syncTheme); };
    }
    function sync(event: StorageEvent) {
      if (event.key === 'yukii.theme' || event.key === null) setTheme(apply(event.newValue));
    }
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener('storage', sync); window.removeEventListener('theme-changed', syncTheme); };
  }, []);
  function choose(value: string) {
    const next = apply(value);
    setTheme(next);
    window.dispatchEvent(new Event("theme-changed"));
    if (window.buddyDesktop?.theme) {
      void window.buddyDesktop.theme(next);
      return;
    }
    try {
      localStorage.setItem('yukii.theme', next);
    } catch {
      // The selection still applies to this page.
    }
  }
  if (previews) return <div className="theme-previews" role="group" aria-label="主题">
    {([['system','跟随系统',Monitor],['light','浅色',Sun],['dark','深色',Moon]] as const).map(([id,label,Icon]) =>
      <button key={id} aria-pressed={theme === id} onClick={() => choose(id)}>
        <span className={'sample sample-' + id} aria-hidden="true"><i/><i/><i/></span>
        <span><Icon size={15}/>{label}</span>
      </button>)}
  </div>;
  const Symbol = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;
  return (
    <label className="theme-picker" title="外观">
      <Symbol aria-hidden="true" />
      <select
        aria-label="外观"
        value={theme}
        onChange={event => choose(event.target.value)}
      >
        <option value="system">跟随系统</option>
        <option value="light">浅色</option>
        <option value="dark">深色</option>
      </select>
    </label>
  );
}
