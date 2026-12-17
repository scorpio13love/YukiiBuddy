import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    pages = [browser.new_page() for _ in range(2)]
    for page in pages:
        page.goto(sys.argv[1])
        expect(page.locator('#connection')).to_have_text('实时同步')
        page.locator('[data-action="page:schedules"]').click()
        page.locator('.inbox-settings summary').click()
    a,b = pages
    for i, page in enumerate(pages):
        page.locator('.inbox-settings article').nth(i).get_by_text('在当前对话启用').click()
        for other in pages:
            expect(other.locator('.inbox-settings article').nth(i)).to_contain_text('接收中')
    for page in pages:
        page.locator('.inbox-settings article [data-action]').first.click()
        expect(page.locator('.user-bubble')).to_have_count(2)
        expect(page.locator('.run-completed')).to_have_count(2,timeout=90000)
        for code in ['CHAT_864','MAIL_731']:
            expect(page.locator('.message-scroll')).to_contain_text(code)
    b.reload()
    expect(b.locator('.run-completed')).to_have_count(2)
    assert a.locator('.reply-text').all_inner_texts()==b.locator('.reply-text').all_inner_texts()
    print('Synthetic inbox, dual SSE and replay passed')
    browser.close()
