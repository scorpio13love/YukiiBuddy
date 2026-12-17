from pathlib import Path
import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    a, b = [browser.new_context().new_page() for _ in range(2)]
    for page in (a,b):
        page.on("pageerror", lambda e: print("Browser error:", e))
        page.add_init_script('''{
          const realFetch = window.fetch;
          window.eventsSeen = "";
          window.fetch = async (...args) => {
            const response = await realFetch(...args);
            if (response.url.includes("/events?") && response.headers.get("content-type")?.includes("text/event-stream")) {
              const stream = response.clone().body.pipeThrough(new TextDecoderStream());
              (async () => { for await (const chunk of stream) window.eventsSeen += chunk; })().catch(()=>{});
            }
            return response;
          };
        }''')
        page.goto(sys.argv[1])
        expect(page.locator("#prompt")).to_be_visible()
    prompt = a.locator("#prompt")
    def entry(name):
        a.locator('.picker-title').filter(has_text=name).first.click()
    def plus():
        a.locator('[data-action="attach"]').click()
    prompt.click()
    a.keyboard.insert_text("@")
    entry("历史对话")
    entry("星桥记录")
    expect(prompt.locator(".inline-reference")).to_have_count(1)
    prompt.locator('button[aria-label^="移除"]').click()
    expect(prompt.locator(".inline-reference")).to_have_count(0)
    plus()
    entry("历史对话")
    entry("星桥记录")
    plus()
    entry("我的作品")
    entry("设计初稿")
    expect(prompt.locator(".inline-reference")).to_have_count(2)
    root=Path(sys.argv[2])
    for name,path,count in [('选择本地文件',root/'memo.md',3),('选择文件夹',root/'资料集',4)]:
        plus()
        entry('文件或文件夹')
        with a.expect_file_chooser() as fc:
            entry(name)
        if count==4:
            a.once('dialog', lambda d: d.accept())
        fc.value.set_files(str(path))
        expect(prompt.locator('.inline-reference')).to_have_count(count)
    prompt.locator('.inline-reference button').first.click()
    expect(a.locator('#modal')).to_contain_text('HX-813')
    a.locator('#modal [data-action="dismiss"]').click()
    plus()
    entry('技能与技能包')
    entry('编号核验')
    expect(prompt.locator('.inline-reference')).to_have_count(5)
    # A second origin only knows about normal rich text. No Yukii scripts or API.
    other = a.context.new_page()
    other.route('https://editor.invalid/**',lambda route:route.fulfill(
        content_type='text/html',body='<meta charset="utf-8"><div contenteditable="true" id="notes"></div>'))
    other.goto('https://editor.invalid/')
    notes=other.locator('#notes')
    a.bring_to_front()
    prompt.focus()
    a.keyboard.press('ControlOrMeta+End')
    a.keyboard.insert_text(' 合并材料。')
    a.keyboard.press('ControlOrMeta+a')
    a.keyboard.press('ControlOrMeta+x')
    expect(prompt.locator('.inline-reference')).to_have_count(0)
    other.bring_to_front()
    notes.focus()
    other.keyboard.press('ControlOrMeta+v')
    expect(notes.locator('a')).to_have_count(5)
    assert all(secret not in notes.inner_html() for secret in ['TX-521','HX-813','WK-946','FD-664','SKILL-382','PRIVATE_RUNTIME_PROMPT'])
    other.keyboard.press('ControlOrMeta+a')
    other.keyboard.press('ControlOrMeta+c')
    a.bring_to_front()
    prompt.focus()
    a.keyboard.press('ControlOrMeta+v')
    expect(prompt.locator('.inline-reference')).to_have_count(5)
    expect(prompt).to_contain_text('合并材料。')
    expect(prompt).not_to_contain_text('function prompt')
    # Exercise the HTML drop path separately, without a private MIME type.
    a.keyboard.press('ControlOrMeta+a')
    a.keyboard.press('Backspace')
    expect(prompt.locator('.inline-reference')).to_have_count(0)
    prompt.evaluate('''(el,[plain,html])=>{
        const data=new DataTransfer(),box=el.getBoundingClientRect();
        data.setData('text/html',html);data.setData('text/plain',plain);
        el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true,
            clientX:box.x+4,clientY:box.y+4}));
    }''',[notes.inner_text(),notes.inner_html()])
    expect(prompt.locator('.inline-reference')).to_have_count(5)
    expect(prompt).to_contain_text('合并材料。')
    expect(prompt).not_to_contain_text('function prompt')
    print('Clipboard round trip and HTML drop restored five references')
    a.reload()
    expect(prompt.locator('.inline-reference')).to_have_count(5)
    prompt.click()
    a.keyboard.press("ControlOrMeta+End")
    a.keyboard.insert_text(" 请按对话、作品、文件、文件夹顺序列出这四份引用里的全部验证编号（文件夹有两份），最后另列技能中指定的核验编号。只输出编号。务必调用 attachment_read 分别读取四个附件，长附件按 nextOffset 读到末尾，不要使用工作区工具。")
    a.locator('#composer .send').click()
    for page in (a,b):
        expect(page.locator('.user-bubble .sent-skill')).to_have_count(5)
        for value in ['HX-813','WK-946','TX-521','FD-307','FD-664','SKILL-382']:
            expect(page.locator('.reply-text').last).to_contain_text(value,timeout=90000)
        expect(page.get_by_text('展开阅读',exact=True)).to_be_visible(timeout=15000)
    assert a.locator('.user-bubble').inner_text()==b.locator('.user-bubble').inner_text()
    assert a.locator('.reply-text').last.inner_text()==b.locator('.reply-text').last.inner_text()
    for page in (a,b):
        assert page.evaluate('eventsSeen.includes("message.user") && eventsSeen.includes("message.delta")')
    # A stale revision must degrade to text, even if the visible name matches.
    b.locator('#prompt').focus()
    b.locator('#prompt').evaluate('''el=>{
        const data=new DataTransfer(),label='【文件 · memo.md】';
        data.setData('text/plain',label);
        const href='yukiibuddy://ref/v1/'+encodeURIComponent(JSON.stringify(['attachment','0'.repeat(64)]));
        data.setData('text/html','<a href="'+href+'">'+label+'</a>');
        el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    }''')
    expect(b.locator('#prompt')).to_contain_text('memo.md')
    expect(b.locator('#prompt .inline-reference')).to_have_count(0)
    # Drag the sent attachment from the second client's actual rendered bubble.
    chip=b.locator('.user-bubble button.sent-skill').first
    chip.drag_to(b.locator('#prompt'))
    expect(b.locator('#prompt .inline-reference')).to_have_count(1)
    b.reload()
    b.locator('.user-bubble button.sent-skill').last.click()
    expect(b.locator('#modal')).to_contain_text('FD-664')
    expect(b.locator('#modal')).not_to_contain_text('SKIPPED')
    print('Both browsers replayed 5 inline references and the same answer')
    b.keyboard.press("Escape")
    b.locator('.edit-message').click()
    expect(b.locator('#prompt .inline-reference')).to_have_count(1)
    a.locator('.edit-message').click()
    expect(prompt.locator('.inline-reference')).to_have_count(5)
    a.keyboard.insert_text(" 修改要求：第一行先输出 EDIT_OK，再列出上述全部编号。")
    a.locator('#composer .send').click()
    for page in (a,b):
        expect(page.locator('.user-bubble')).to_have_count(2)
        expect(page.locator('.user-bubble').first).not_to_contain_text("EDIT_OK")
        expect(page.locator('.user-bubble').last.locator('.sent-skill')).to_have_count(5)
        for code in ['EDIT_OK','TX-521','SKILL-382']:
            expect(page.locator('.assistant-message').last).to_contain_text(code,timeout=90000)
        expect(page.locator('.run-completed')).to_have_count(2)
    b.reload()
    expect(b.locator('.run-completed')).to_have_count(2)
    expect(b.locator('#prompt .inline-reference')).to_have_count(1)
    assert a.locator('.reply-text').last.inner_text()==b.locator('.reply-text').last.inner_text()
    print("Edit as new turn, draft protection and dual replay passed")
    browser.close()
