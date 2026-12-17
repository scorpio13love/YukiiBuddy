import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    pages = [browser.new_page() for _ in range(2)]
    for page in pages:
        page.goto(sys.argv[1])
        expect(page.locator("#connection")).to_have_text("实时同步")
    pages[0].locator("#prompt").fill("请务必调用一次 read 读取不存在的文件 synthetic_private_7842.txt，收到错误后不要重试，直接回复 TEST_OK，不要调用其他工具。")
    pages[0].locator(".send").click()
    for page in pages:
        page.locator("[data-action^=diagnose]").click(timeout=10000)
    def check(page):
        panel = page.locator(".diagnostics section")
        expect(panel.locator("strong")).to_contain_text("已完成",timeout=60000)
        expect(panel.locator(".issue").first).to_be_visible()
        text = panel.inner_text()
        assert "synthetic_private" not in text and "TEST_OK" not in text
        assert "文件或目录不存在" in text and "ENOENT" in text and "read" in text and "请求预算" in text and "输入" in text
        return text
    first = check(pages[0])
    assert first == check(pages[1])
    pages[1].reload()
    pages[1].locator("[data-action^=diagnose]").click()
    assert first == check(pages[1])
    print("Dual SSE + replay passed")
    browser.close()
