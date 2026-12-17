// Only packaged assets can access the Android transport. Return ordinary Fetch
// responses so the phone workspace keeps one implementation of SSE and retry.
(() => {
  const pair = document.querySelector('#pair');
  pair.querySelector('p').textContent = '从电脑配对页的二维码复制完整链接。请只使用自己电脑生成的链接。';
  pair.elements.name.value = 'Android';
  pair.elements.code.placeholder = '粘贴 HTTPS 配对链接';
  pair.elements.code.type = 'password';
  const pending = new Map();
  let sequence = 0;
  window.receiveYukii = (id, status, chunk) => pending.get(id)?.receive(status, chunk);
  window.fetch = (path, options = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const {signal} = options;
    let stream;
    function close() {
      pending.delete(id);
      signal?.removeEventListener('abort', cancel);
    }
    function cancel() {
      if (pending.has(id)) AndroidRelay.cancel(id);
      close();
      const error = new DOMException('Cancelled', 'AbortError');
      if (stream) stream.error(error);
      else reject(error);
    }
    if (signal?.aborted) return cancel();
    signal?.addEventListener('abort', cancel, {once:true});
    pending.set(id, {receive(status, chunk) {
      if (status < 0) {
        close();
        const error = new TypeError('Network unavailable');
        if (stream) stream.error(error);
        else reject(error);
      } else if (status > 0) {
        const body = new ReadableStream({
          start(controller) { stream = controller; },
          cancel() { if (pending.has(id)) AndroidRelay.cancel(id); close(); }
        });
        resolve(new Response(body, {status}));
      } else if (chunk) {
        stream.enqueue(Uint8Array.from(atob(chunk), c => c.charCodeAt(0)));
      } else {
        close();
        stream.close();
      }
    }});
    try {
      AndroidRelay.request(id, path, options.headers?.['x-buddy-binding'] ?? '', options.body ?? '');
    } catch {
      cancel();
    }
  });
})();
