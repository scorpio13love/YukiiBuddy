// Apply the origin-local preference before the first stylesheet paints.
try {
  const theme = !window.buddyDesktop?.theme && localStorage.getItem('yukii.theme');
  if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
} catch {
  // With storage disabled, CSS follows the operating system.
}
