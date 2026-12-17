import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    pages = [browser.new_context().new_page() for _ in range(2)]
    for page in pages:
        page.goto(sys.argv[1])
        page.locator('[data-action="files"]').first.click()
        expect(page.locator('.project-root')).to_be_visible()
    reset = sys.argv[2] == 'reset'
    pages[0].on("dialog", lambda d: d.accept())
    if reset:
        expect(pages[1].locator('#workspace-files')).to_contain_text('report.txt')
        pages[0].locator('[data-project="reset"]').click()
    else:
        pages[0].locator('[data-project="choose"]').click()
    for page in pages:
        expect(page.locator('.project-root strong')).to_have_text('会话文件夹' if reset else '项目文件夹')
        if not reset:
            page.locator('[data-file-index]').filter(has_text='source.txt').click()
            expect(page.locator('.file-reader')).to_contain_text('BUDDY_509')
    browser.close()
