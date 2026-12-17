// Playwright transport substitute. Exercise the Android JS adapter against the
// temporary HTTPS relay while the Java client is tested separately on the JVM.
(() => {
  const request = window.fetch.bind(window);
  const pending = new Map();
  window.AndroidRelay = {
    cancel(id) {
      pending.get(id)?.abort();
    },
    async request(id, path, binding, body) {
      const abort = new AbortController();
      pending.set(id, abort);
      try {
        const headers = binding ? { 'x-buddy-binding': binding } : {};
        if (body) headers['content-type'] = 'application/json';
        if (path === '/pair') {
          const form = JSON.parse(body);
          if (form.code.startsWith('https://')) form.code = new URL(form.code).hash.slice(1, 21);
          body = JSON.stringify(form);
        }
        const response = await request(path, {
          headers, method: body ? 'POST' : 'GET', body: body || undefined, signal: abort.signal,
        });
        receiveYukii(id, response.status, '');
        for await (const bytes of response.body) {
          for (let i = 0; i < bytes.length; i += 4096)
            receiveYukii(id, 0, btoa(String.fromCharCode(...bytes.subarray(i, i + 4096))));
        }
        receiveYukii(id, 0, '');
      } catch {
        receiveYukii(id, -1, '');
      } finally {
        pending.delete(id);
      }
    },
  };
})();
