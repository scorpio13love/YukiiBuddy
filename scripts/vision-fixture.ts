// Isolated child entry for verify-computer --vision. No provider traffic.
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
let step = 0;
const actions = [{action:'inspect'}, {action:'click', x:500, y:500}, {action:'inspect'}];
globalThis.fetch = async (_url, init) => {
  const {messages,tools} = JSON.parse(String(init?.body));
  const image = messages.at(-1).content?.[1]?.image_url?.url;
  const action = tools?.[0]?.function?.name === 'computer';
  if (action) {
    // The click itself now supplies the next image, even before another explicit inspect.
    assert.equal(image, step ? 'data:image/jpeg;base64,/9j/fixture'+(step === 1 ? 1 : 3) : undefined);
    await delay(step === 1 ? 1000 : 400);
  }
  const args = action && actions[step++];
  const delta = args ? {tool_calls:[{index:0,id:'check'+step,type:'function',
    function:{name:'computer',arguments:JSON.stringify(args)}}]} : {content:'85491'};
  const frames = [{choices:[{index:0,delta,finish_reason:args?'tool_calls':'stop'}]},
    {usage:{prompt_tokens:12,completion_tokens:3,total_tokens:15}}];
  return new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join('')+'data: [DONE]\n\n',
    {headers:{'content-type':'text/event-stream'}});
};
await import('../apps/agent-runtime/src/deepseek-main.ts');
