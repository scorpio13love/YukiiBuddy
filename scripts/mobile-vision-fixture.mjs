// Loaded only by verify-pairing --mock-vision. Never forward requests to a provider.
import assert from 'node:assert/strict';
if (process.argv[1]?.endsWith('deepseek-main.ts')) {
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.openai.com/v1/chat/completions');
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'fixture-vision');
    const blocks = body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []);
    const images = blocks.filter(b => b.type === 'image_url');
    let text = '{}';
    if (images.length) {
      assert.equal(images.length, 1);
      assert.ok(blocks.some(b => b.text?.includes('input.png')));
      const src = images[0].image_url.url;
      assert.match(src, /^data:image\/jpeg;base64,/);
      const jpeg = Buffer.from(src.split(',')[1], 'base64');
      assert.equal(jpeg.readUInt16BE(0), 0xffd8);
      assert.equal(jpeg.readUInt16BE(jpeg.length-2), 0xffd9);
      assert.ok(jpeg.length > 1000);
      text = 'JPEG_OK';
    }
    const event = {choices:[{index:0,delta:{content:text},finish_reason:'stop'}]};
    return new Response('data: '+JSON.stringify(event)+'\n\ndata: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
  };
}
