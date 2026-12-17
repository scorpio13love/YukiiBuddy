"""Two isolated Web clients and a synthetic desktop IPC bridge. No OS grants."""
import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome")
    a, b = [browser.new_page() for _ in range(2)]
    errors = []
    for page in (a, b):
        page.on("pageerror", lambda e: errors.append(e.stack))
        page.set_default_timeout(6000)
        page.goto(sys.argv[1])
        expect(page.locator("#connection")).to_have_text("实时同步")
        goal = page.locator(".goal-copy span")
        expect(goal).to_have_text("<b>目标 32</b>")
        expect(goal.locator("b")).to_have_count(0)
        expect(page.locator('[data-action="goal-resume"]')).to_have_text("继续")
        page.locator('[data-action="mode"]').click()
        expect(page.locator("#modal[open]")).to_have_count(0)
    b.locator('[data-select-mode="ask"]').click()
    expect(a.locator('[data-select-mode="ask"]')).to_be_disabled()
    a.locator('[data-select-mode="default"]').click()
    expect(b.locator('[data-action="mode"]')).to_have_text("默认模式")
    a.locator('[data-action="more-chat"]').click()
    a.locator('[data-action="goal-history"]').click()
    rows = a.locator(".goal-history-entry")
    expect(rows).to_have_count(30)
    a.locator("[data-history-more]").click()
    expect(rows).to_have_count(32)
    expect(a.locator("[data-history-more]")).to_be_hidden()
    expect(a.locator("[data-history-refresh]")).to_be_hidden()
    expect(rows.last.locator("p")).to_have_text("<b>目标 1</b>")
    expect(rows.locator("p b")).to_have_count(0)
    assert b.evaluate("""async () => {
      const sid = new URL(location.href).searchParams.get('session');
      return (await fetch('/api/sessions/'+sid+'/goal',{method:'PUT',
        headers:{'content-type':'application/json'},body:JSON.stringify({action:'clear',expectedRevision:32})})).ok
    }""")
    for page in (a, b):
        expect(page.locator(".goal-banner")).to_have_count(0)
    a.locator("[data-history-refresh]").click()
    expect(rows.first.locator("b")).to_have_text("已清除")
    expect(a.locator("[data-history-refresh]")).to_be_hidden()
    expect(rows).to_have_count(30)
    a.keyboard.press("Escape")
    # 人为延迟模式请求。A delayed mode response must not erase newer input.
    a.evaluate("""() => {
      const real = window.fetch;
      window.fetch = async (url, options) => {
        if (String(url).endsWith('/mode') && options?.method === 'PUT') {
          await new Promise(resolve => window.resumeMode = resolve);
        }
        return real(url, options);
      };
    }""")
    prompt = a.locator("#prompt")
    prompt.click()
    a.keyboard.insert_text("/ask")
    a.locator(".send").click()
    a.wait_for_function("typeof window.resumeMode === 'function'")
    prompt.fill("保留新草稿")
    a.evaluate("window.resumeMode()")
    expect(b.locator('[data-action="mode"]')).to_have_text("仅问答 Ask")
    expect(prompt).to_have_text("保留新草稿")
    prompt.fill("")
    # 用另一端更新已选资料。An off-page revision must invalidate the old selection.
    seed = """async () => {
      const sid = new URL(location.href).searchParams.get('session');
      const path = '/api/sessions/'+sid+'/knowledge?scope=session';
      for (let n=0;n<32;n++) {
        const r=await fetch(path,{method:'PUT',headers:{'content-type':'application/json'},
          body: JSON.stringify({source:'资料'+n,kind:'document',text:'样本'+n})});
        if (!r.ok) return false;
      }
      return true;
    }"""
    assert b.evaluate(seed)
    prompt.click()
    a.keyboard.insert_text("测试 @")
    a.locator(".picker-title").filter(has_text="资料库").click()
    dialog = a.locator(".library-picker")
    dialog.get_by_text("下一页",exact=True).click()
    expect(dialog.get_by_text("上一页",exact=True)).to_be_visible()
    search = dialog.locator("input[type=search]")
    search.fill("资料31")
    dialog.get_by_role("checkbox",name="资料31",exact=True).check()
    search.fill("资料20")
    expect(dialog.get_by_role("checkbox",name="资料20",exact=True)).to_be_visible()
    assert b.evaluate("""async () => {
      const sid = new URL(location.href).searchParams.get('session');
      const path = '/api/sessions/'+sid+'/knowledge?scope=session';
      const [item]=await (await fetch(path+'&source='+encodeURIComponent('资料31'))).json();
      return (await fetch(path,{method:'PUT',headers:{'content-type':'application/json'},
        body:JSON.stringify({source:'资料31',kind:'document',text:'新版',expectedRevision:item.revision})})).ok;
    }""")
    expect(dialog.locator(".is-stale")).to_contain_text("已更新")
    expect(dialog.locator(".library-confirm")).to_be_disabled()
    dialog.locator(".library-selected-chip").click()
    dialog.get_by_role("checkbox",name="资料20",exact=True).check()
    dialog.locator(".library-confirm").click()
    expect(prompt).to_be_focused()
    expect(prompt.locator(".inline-reference")).to_contain_text("资料20")
    a.keyboard.insert_text(" 后续")
    expect(prompt).to_contain_text("后续")
    for group in ("skills", "plugins"):
        a.locator(f'[data-action="{group}"]').click()
        expect(a.get_by_label("返回全部分类")).to_be_visible()
        a.get_by_label("关闭选择面板").click()
        expect(prompt).to_contain_text("后续")
    a.locator('[data-action="attach"]').click()
    a.locator(".picker-title").filter(has_text="资料库").click()
    a.locator(".library-close").click()
    expect(prompt).to_be_focused()
    for page in (a,b):
        page.locator('[data-action="page:library"]').click()
        page.get_by_text("记忆建议",exact=True).first.click()
        expect(page.locator("[data-candidate-edit]")).to_be_visible()
    a.locator("[data-candidate-edit]").click()
    a.locator('[name="body"]').fill("保留在编辑器里的草稿")
    b.locator('[data-scope="dismiss"]').click()
    expect(b.locator("#modal")).to_contain_text("暂无待确认建议")
    expect(a.locator("#modal [role=status]")).to_contain_text("已保留当前草稿")
    a.get_by_text("保存建议",exact=True).click()
    expect(a.locator("[data-edit-error]")).to_contain_text("另一端")
    expect(a.locator('[name="body"]')).to_have_value("保留在编辑器里的草稿")
    a.keyboard.press("Escape")
    a.get_by_role('button',name='本地用户菜单').click()
    a.locator('.profile-popup').get_by_text('设置',exact=False).click()
    a.locator('[data-settings="device"]').click()
    expect(a.locator("#modal")).to_contain_text("手机配对请在桌面应用")
    expect(a.locator("[data-control]")).to_have_count(0)
    a.evaluate("""() => {
      window.calls=[];
      const prefs={enabled:true,target:'<b>应用</b>',blocked:[],phones:[],visionModel:'本地测试'};
      const device={id:'fixture',name:'手机',workDefault:true};
      window.buddyDesktop={
        async computer(action,sid,key){
          calls.push([action,key]);
          if(action==='observe')prefs.observe=true;
          return prefs;
        },
        async devices(action,sid,key){
          return {online:true,devices:action==='revoke'&&key===device.id?[]:[device],code:action==='myPhone'?'123456':null};
        }
      };
    }""")
    a.keyboard.press("Escape")
    a.get_by_role('button',name='本地用户菜单').click()
    a.locator('.profile-popup').get_by_text('设置',exact=False).click()
    a.locator('[data-settings="device"]').click()
    expect(a.locator('#control-access')).to_contain_text("<b>应用</b>")
    expect(a.locator('[data-control="phone"]')).to_have_count(0)
    def check_switch(inset):
        offset = a.locator('[data-control="observe"]').evaluate("""el => {
            const track = getComputedStyle(el), knob = getComputedStyle(el, '::before');
            const travel = parseFloat(track.width) - parseFloat(knob.width);
            const shift = knob.transform === 'none' ? 0 : new DOMMatrix(knob.transform).m41;
            const start = track.justifyContent === 'center' ? travel / 2 : parseFloat(track.paddingLeft);
            return [start + shift, travel - start - shift];
        }""")
        assert offset == inset, offset
    check_switch([3, 19])
    a.locator('[data-control="observe"]').click()
    check_switch([19, 3])
    expect(a.locator('[data-control="observe"]')).to_have_attribute("aria-checked","true")
    expect(a.locator('.paired-phone')).to_contain_text('已配对')
    expect(a.locator('.paired-phone button')).to_have_count(1)
    expect(a.locator('.paired-phone button')).to_have_text('解除配对')
    assert a.evaluate("calls.filter(([action])=>action!=='preferences')") == [["observe","<b>应用</b>"]]
    a.once('dialog',lambda dialog:dialog.accept())
    a.locator('[data-pair="revoke"]').click()
    expect(a.locator('.paired-phone')).to_have_count(0)
    a.locator('[data-pair="myPhone"]').click()
    expect(a.locator('[data-pair-code]')).to_have_text('123456')
    a.keyboard.press('Escape')
    expect(a.locator('[data-pair-code]')).to_have_count(0)
    assert not errors, errors
    browser.close()
    print("Dialog sync, history, memory draft and simulated device settings passed")
