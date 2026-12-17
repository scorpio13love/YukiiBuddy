const { readFileSync, writeFileSync, renameSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const endpoints = new Map([
  ['deepseek', 'https://api.deepseek.com'],
  ['openai', 'https://api.openai.com/v1'],
  ['anthropic', 'https://api.anthropic.com/v1'],
]);

// Only the main process holds the full keyring. The renderer gets metadata.
// Probe with a synthetic target only. No user content or local files.
async function probe(config, fetcher, nativeImage) {
  const { randomInt } = require('node:crypto');
  const cell = randomInt(16);
  const pixels = Buffer.alloc(256 * 256 * 4, 255);
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const offset = (y * 256 + x) * 4;
    if ((x % 64 - 32) ** 2 + (y % 64 - 32) ** 2 < 400)
      pixels.writeUInt32LE((y >> 6) * 4 + (x >> 6) === cell ? 0xffed2323 : 0xffdddddd, offset);
  }
  const data = nativeImage.createFromBitmap(pixels, {width:256,height:256}).toPNG().toString('base64');
  const claude = config.provider === 'anthropic';
  const schema = { type:'object', properties:{cell:{type:'integer'}}, required:['cell'], additionalProperties:false };
  const name = 'locate';
  const text = 'Use locate to report the red dot in the 4x4 grid. Cells numbered 0 to 15 in row-major order, starting top left.';
  const image = claude ? {type:'image',source:{type:'base64',media_type:'image/png',data}}
    : {type:'image_url',image_url:{url:'data:image/png;base64,' + data}};
  const response = await fetcher(config.baseUrl + (claude ? '/messages' : '/chat/completions'), {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(30000),
    headers:{'content-type':'application/json', ...(claude ?
      {'x-api-key':config.apiKey,'anthropic-version':'2023-06-01'} : {authorization:'Bearer '+config.apiKey})},
    body:JSON.stringify({model:config.model, messages:[{role:'user',content:[{type:'text',text},image]}],
      ...(claude ? {max_tokens:512,tools:[{name,input_schema:schema}]} :
        {...(config.provider === 'deepseek' ? {max_tokens:512,thinking:{type:'disabled'}} : {max_completion_tokens:512}),tools:[{type:'function',function:{name,parameters:schema}}]})})
  });
  if (!response.ok) return false;
  const reply = await response.json();
  if (claude) return reply.content.some(c => c.type === 'tool_use' && c.name === name && c.input?.cell === cell);
  const call = reply.choices[0].message.tool_calls[0].function;
  return call.name === name && JSON.parse(call.arguments).cell === cell;
}

function providers(file, vault, env, fetcher = fetch, image) {
  let visionId;
  let state = { entries: {}, selected: null };
  let locked = false;
  try {
    if (file) state = JSON.parse(vault.decryptString(readFileSync(file)));
  } catch (e) {
    locked = e.code !== 'ENOENT';
  }
  function save(next) {
    if (!file) { state = next; visionId = undefined; return; }
    if (locked || !vault.isEncryptionAvailable()) throw Error('无法使用系统钥匙串');
    const tmp = file + '.' + randomUUID();
    writeFileSync(tmp, vault.encryptString(JSON.stringify(next)), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, file);
    state = next;
    visionId = undefined;
  }
  function entry(id) {
    if (Object.hasOwn(state.entries, id)) return state.entries[id];
    if (id === 'deepseek' && env.DEEPSEEK_API_KEY) return {
      key: env.DEEPSEEK_API_KEY, models: [env.DEEPSEEK_MODEL || 'deepseek-flash'],
      baseUrl: env.DEEPSEEK_BASE_URL || endpoints.get(id),
    };
  }
  function active() {
    if (locked || state.selected === false) return null;
    const { provider = 'deepseek', model = env.DEEPSEEK_MODEL || 'deepseek-flash' } = state.selected || {};
    const item = entry(provider);
    if (!item?.models.includes(model)) return null;
    return { provider, model, visionId, apiKey: item.key, baseUrl: item.baseUrl || endpoints.get(provider) };
  }
  function view(error) {
    const current = active();
    return {
      error: locked ? '无法解锁模型配置，请检查系统钥匙串。' : error,
      vision: !!visionId,
      selected: current && { provider: current.provider, model: current.model },
      models: Object.fromEntries([...endpoints.keys()].map(id => [id, entry(id)?.models || []])),
    };
  }
  async function manage(action, id, value) {
    if (action === 'list') return view();
    if (!endpoints.has(id) || locked) return view('无法修改配置');
    const item = entry(id), current = active();
    if (action === 'probe') {
      if (!current || current.provider !== id || current.model !== value ||
          (id === 'deepseek' && value !== 'deepseek-flash') ||
          current.baseUrl !== endpoints.get(id)) return view('请先选择官方接口的 DeepSeek Flash、OpenAI 或 Claude 模型');
      const before = state;
      const ok = await probe(current, fetcher, image || require('electron').nativeImage).catch(() => false);
      if (state !== before) return view('模型配置已变更，请重新检测');
      if (!ok) return view('检测未通过，请检查模型权限、网络或更换模型。');
      visionId = randomUUID();
      return view();
    }
    if (action === 'select' && item?.models.includes(value)) {
      save({ ...state, selected: { provider: id, model: value } });
    } else if (action === 'remove') {
      save({ entries: { ...state.entries, [id]: null },
        selected: current?.provider === id ? false : state.selected });
    } else if (action === 'refresh') {
      const key = value?.trim() || item?.key;
      if (!key || key.length > 2048 || /\s/.test(key)) return view('请输入有效的 API Key');
      // Never route a newly entered credential to a legacy custom URL.
      const baseUrl = value?.trim() ? endpoints.get(id) : item.baseUrl || endpoints.get(id);
      const url = new URL(baseUrl.replace(/\/$/, '') + '/models');
      if (url.protocol !== 'https:') return view('模型服务地址必须使用 HTTPS');
      const claude = id === 'anthropic';
      const headers = claude ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { authorization: 'Bearer ' + key };
      const models = new Set(), before = state;
      const signal = AbortSignal.timeout(15000);
      try {
        for (let page = 0; page < 20; page++) {
          const res = await fetcher(url.href, { headers, signal, redirect: 'error' });
          if (!res.ok) return view([401,403].includes(res.status) ? '密钥无效或缺少模型列表权限' : '获取模型失败（' + res.status + '）');
          const body = await res.json();
          for (const { id: name } of body.data) {
            if (typeof name !== 'string' || !/^[\w.:/-]{1,180}$/.test(name)) continue;
            if (id === 'openai' && (!/^(gpt-|o[134](?:-|$)|chatgpt-)/.test(name) ||
              /audio|realtime|transcribe|tts|image|instruct|codex|deep-research|search|computer-use|moderation|embedding|(^|-)pro(-|$)/.test(name))) continue;
            models.add(name);
          }
          if (!claude || !body.has_more) break;
          if (!body.last_id || page === 19) return view('模型列表不完整，请重试');
          url.searchParams.set('after_id', body.last_id);
        }
      } catch { return view('无法获取模型，请检查网络后重试'); }
      if (before !== state) return view('配置已变化，请重新刷新');
      if (!models.size) return view('没有发现可用的对话模型');
      const selected = current && current.provider !== id ? state.selected :
        { provider: id, model: models.has(current?.model) ? current.model : [...models][0] };
      save({ selected, entries: { ...state.entries, [id]: { key, baseUrl, models: [...models] } } });
    } else return view('请选择列表里的模型');
    return view();
  }
  return { active, manage };
}
// Keep temporary keys separate so unlocking the vault never persists them.
function desktopProviders(file, vault, env, fetcher) {
  const saved = () => require('node:fs').existsSync(file);
  // An explicitly configured environment works even while the vault is locked.
  const temporary = providers(null, null, env, fetcher);
  let current = temporary;
  async function manage(action, id, value) {
    let result;
    if (action === 'unlock' || action === 'temporary') {
      const next = action === 'unlock' ? providers(file, vault, env, fetcher) : temporary;
      result = await next.manage('list');
      if (!result.error) current = next;
      else result = {...await current.manage('list'), error: result.error};
    } else {
      const store = current;
      result = await store.manage(action, id, value);
      if (store !== current) return manage('list');
    }
    return {...result, persistent: current !== temporary, saved: saved()};
  }
  return {active: () => current.active(), manage};
}
module.exports = { providers, desktopProviders };
