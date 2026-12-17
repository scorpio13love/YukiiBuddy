let toastTimer: number | undefined;
export function toast(text: string) {
  const n = document.querySelector<HTMLElement>('#toast')!;
  if (n) {
    n.textContent = text;
    n.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => n.classList.remove('show'), 4500);
  }
}
export function safe(action: () => unknown) {
  Promise.resolve()
    .then(action)
    .catch((e) => toast(e.message));
}
