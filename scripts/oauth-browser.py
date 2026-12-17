import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome', headless=True)
    a, b = [browser.new_context().new_page() for _ in range(2)]
    for page in (a,b):
        page.goto(sys.argv[1])
        page.locator('[data-action="page:skills"]').first.click()
        page.locator('[data-action="eco:filter:connectors"]').click()
    def login(page):
        return page.get_by_role('button', name='登录并启用')
    def revoke(page):
        return page.get_by_role('button', name='撤销授权')
    if sys.argv[2]=='login':
        with a.expect_popup() as popup:
            login(a).click()
        expect(popup.value.locator('body')).to_contain_text('已授权并在当前对话启用')
        for page in (a,b):
            expect(revoke(page)).to_be_visible()
    else:
        a.once('dialog',lambda d:d.accept())
        revoke(a).click()
        for page in (a,b):
            expect(login(page)).to_be_visible()
    browser.close()
