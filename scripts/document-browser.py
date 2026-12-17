from pathlib import Path
import sys
from playwright.sync_api import sync_playwright, expect

root = Path(sys.argv[2])
with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome',headless=True)
    a,b = [browser.new_context().new_page() for _ in range(2)]
    for page in (a,b):
        page.on('pageerror',lambda e: print('browser error',e))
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
        expect(page.locator('#prompt')).to_be_visible()
    b.locator('header [data-action="files"]').first.click()
    b.locator('[data-file-sort]').select_option('size')
    expect(b.locator('[data-file-index]').first).to_contain_text('zz-report')
    b.locator('[data-file-search]').fill('zz-report')
    expect(b.locator('[data-file-index]')).to_have_count(1)
    a.locator('#prompt').click()
    a.keyboard.insert_text('@')
    def pick(label):
        a.locator('.picker-title').filter(has_text=label).first.click()
    pick('资料库')
    a.locator('.library-list').get_by_text('下一页').click()
    expect(a.locator('.library-list')).to_contain_text('上一页')
    a.locator('.library-toolbar input').fill('星河样本')
    a.locator('.library-row').filter(has_text='资料0').click()
    a.locator('.library-toolbar input').fill('资料110')
    expect(a.locator('.library-list')).to_contain_text('资料110')
    a.locator('.library-confirm').click()
    a.locator('[data-action="attach"]').click()
    pick('文件或文件夹')
    with a.expect_file_chooser() as fc:
        pick('选择本地文件')
    fc.value.set_files([str(root / name) for name in ['brief.pdf','notes.docx','summary.xlsx','slides.pptx']])
    expect(a.locator('#prompt .inline-reference')).to_have_count(5,timeout=30000)
    a.keyboard.insert_text(' 列出全部五份引用中的验证编号，每份一个。请用 attachment_read 读取附件，尤其是 notes.docx 必须按 nextOffset 读到末尾。不要使用工作目录。只输出编号。')
    a.locator('#composer .send').click()
    for page in (a,b):
        expect(page.locator('.user-bubble .sent-skill')).to_have_count(5)
        for value in ('LIB-602','PDF-814','DOC-235','XLS-369','PPT-457'):
            expect(page.locator('.reply-text').last).to_contain_text(value,timeout=90000)
        expect(page.get_by_text('展开阅读',exact=True)).to_be_visible(timeout=15000)
    assert a.locator('.reply-text').last.inner_text()==b.locator('.reply-text').last.inner_text()
    for page in (a,b):
        assert page.evaluate('eventsSeen.includes("message.user") && eventsSeen.includes("message.delta")')
    b.reload()
    b.locator('.user-bubble .sent-skill').last.click()
    expect(b.locator('#modal')).to_contain_text('PPT-457')
    b.locator('#modal [data-action="dismiss"]').click()
    b.locator('[data-action="page:library"]').first.click()
    b.locator('[data-action="eco:scope:session"]').click()
    b.locator('[data-action="eco:next"]').click()
    expect(b.locator('#eco-results')).to_contain_text('第 2 页')
    b.locator('#eco-search').fill('星河样本')
    expect(b.locator('#eco-results')).to_contain_text('LIB-602')
    print('Both browsers received the library and all four document references')
    browser.close()
