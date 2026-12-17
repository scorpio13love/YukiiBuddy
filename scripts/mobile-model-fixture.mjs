// Offline pairing fixture. The two answers depend on the actual model and credential.
import assert from 'node:assert/strict';
if (process.argv[1]?.endsWith('deepseek-main.ts')) {
  globalThis.fetch = async (url, init) => {
    const {model} = JSON.parse(init.body);
    const mobile = model === 'mobile-only';
    assert.equal(String(url),mobile?'https://api.openai.com/v1/chat/completions':'https://api.deepseek.com/chat/completions');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+model+'-key');
    const event = {choices:[{index:0,delta:{content:mobile?'391':'589'},finish_reason:'stop'}],
      usage:{prompt_tokens:12,completion_tokens:1,total_tokens:13}};
    return new Response('data: '+JSON.stringify(event)+'\n\ndata: [DONE]\n\n',
      {headers:{'content-type':'text/event-stream'}});
  };
}
