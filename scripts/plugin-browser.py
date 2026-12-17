import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    a, b = [browser.new_context().new_page() for _ in range(2)]
    for page in (a, b):
        page.goto(sys.argv[1])
        expect(page.locator(".message-body .plugin-output li")).to_have_text(["青梅", "乌龙"])
    a.locator('[data-action="page:workbench"]').first.click()
    a.locator(".plugin-output button").first.click(timeout=5000)
    b.locator("#prompt").press_sequentially("/dedupe")
    b.get_by_text("/dedupe · 清单去重", exact=True).first.click(timeout=5000)
    for page in (a, b):
        expect(page.locator("#prompt .inline-reference")).to_contain_text("清单去重")
        expect(page.locator("#prompt")).to_contain_text("按行去重")
    browser.close()
