import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    pages = [browser.new_context(viewport={"width": w, "height": 890}).new_page() for w in (1400, 1040)]
    expect.set_options(timeout=9000)
    for page in pages:
        page.on("pageerror", lambda e: print('Browser error:', e))
        page.goto(sys.argv[1])
        expect(page.locator('#prompt')).to_be_visible()
    a, b = pages
    for page in pages:
        page.locator('header [data-action="files"]').click()
    a.locator('[data-file-index]').filter(has_text='summary.xlsx').click()
    a.get_by_label('引用结果 · B4',exact=True).click()
    expect(a.locator('#prompt')).to_contain_text('XLS-369')
    a.locator('#prompt').focus()
    a.keyboard.press('ControlOrMeta+End')
    a.keyboard.insert_text('用 office_read 从头读取 summary.xlsx，按 nextOffset 和 expectedRevision 续读至最后一页，用 office_save_version 将引用位置的值改为 XLS-731，另存一次。不要使用其他工具。成功后只回复原表结果工作表 B304 的值。')
    a.locator('#composer .send').click()
    for page in pages:
        expect(page.locator('.reply-text').last).to_contain_text('OFFICE_OK', timeout=90000)
    expect(b.locator('[data-file-index]').filter(has_text='summary-v2.xlsx')).to_be_visible()
    b.locator('[data-file-index]').filter(has_text='summary-v2.xlsx').click()
    expect(b.locator('.file-reader')).to_contain_text('XLS-731')
    expect(a.locator('.file-reader')).to_contain_text('XLS-369')
    for page in pages:
        page.locator('[data-action="files"][aria-label="关闭阅读"]').click()
    a.locator('[data-action="attach"]').click()
    a.locator('.picker-title').filter(has_text='技能与技能包').first.click()
    a.locator('.picker-title').filter(has_text='Excel 表格').first.click(timeout=6000)
    expect(a.locator('#prompt .inline-reference')).to_have_count(1)
    a.keyboard.insert_text('帮我生成个excel文件，随便写点东西')
    a.locator('#composer .send').click()
    for page in pages:
        card = page.locator('.local-result').filter(has_text='行数据')
        expect(card).to_be_visible(timeout=90000)
        expect(page.locator('.sheet-preview').first).to_be_visible()
        expect(page.locator('.sheet-preview tbody tr').nth(1)).to_be_visible()
        expect(page.locator(".message-actions .run-completed").nth(1)).to_be_visible(timeout=60000)
    assert a.locator('.sheet-preview').inner_text() == b.locator('.sheet-preview').inner_text()
    b.locator('[aria-label="关闭阅读"]').click()
    card.click()
    expect(b.locator('.sheet-preview')).to_be_visible()
    for app in ['Word', 'PowerPoint', 'Excel']:
        field = b.locator('#prompt')
        field.fill('')
        field.evaluate('''(field,app)=>{
            const data=new DataTransfer();
            data.setData('text/html','<meta name="Generator" content="Microsoft '+app+'"><p>hidden</p>');
            data.setData('text/plain','A1\\tB1\\nA2\\tB2');
            data.items.add(new File(['unused'],'preview.png',{type:'image/png'}));
            field.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
        }''', app)
        expect(field).to_contain_text(app + ' 选区')
        expect(field).to_contain_text('A2')
        expect(field).not_to_contain_text('hidden')
    browser.close()
