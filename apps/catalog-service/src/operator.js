const get = (selector) => document.querySelector(selector);
const statusLine = get('output');
async function manage(payload) {
  try {
    const r = await fetch('/manage', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + get('#auth input').value, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!r.ok) {
      if (r.status === 403) get('main').hidden = true;
      throw Error(r.status === 403 ? '管理凭据无效' : '请检查文件格式和版本号，已发布版本不可覆盖。');
    }
    const { items } = await r.json();
    get('section').replaceChildren(...items.map(row));
    get('main').hidden = false;
    statusLine.textContent = '已加载 ' + items.length + ' 个版本';
  } catch (e) {
    statusLine.textContent = e.message;
  }
}
function row({ id, version, title, signed, featured }) {
  const el = document.createElement('article');
  const name = document.createElement('strong');
  name.textContent = title + ' · ' + version + (signed ? ' · 已签名' : ' · 未签名');
  const input = document.createElement('input');
  input.placeholder = '推荐语';
  input.maxLength = 80;
  input.value = featured ?? '';
  const save = document.createElement('button');
  save.textContent = '保存推荐';
  save.onclick = () => manage({ action: 'feature', id, version, caption: input.value });
  const remove = document.createElement('button');
  remove.textContent = '下架';
  remove.onclick = () => {
    if (confirm('确认下架 ' + title + ' ' + version + '？已安装版本会保留。'))
      manage({ action: 'withdraw', id, version });
  };
  el.append(name, input, save, remove);
  return el;
}
get('#auth').onsubmit = (e) => {
  e.preventDefault();
  manage({ action: 'list' });
};
get('#upload').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const [manifest, copy] = await Promise.all(
      [...document.querySelectorAll('#upload input')].map(async (input) =>
        JSON.parse(await input.files[0].text()),
      ),
    );
    await manage({ action: 'publish', manifest, copy });
  } catch {
    statusLine.textContent = '请选择两份有效的 JSON 文件';
  }
};
