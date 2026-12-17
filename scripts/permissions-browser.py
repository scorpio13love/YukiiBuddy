import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    pages = [browser.new_context().new_page() for _ in range(2)]
    fields = []
    for page in pages:
        page.goto(sys.argv[1])
        field = page.get_by_label("工具权限", exact=True)
        expect(field).to_have_value("auto")
        fields.append(field)
    pages[0].on("dialog", lambda d: d.accept())
    for level in ["always", "allow", "auto"]:
        fields[0].select_option(level)
        for field in fields:
            expect(field).to_have_value(level, timeout=8000)
    pages[1].reload()
    expect(fields[1]).to_have_value("auto")
    browser.close()
    print("two browser contexts synced")
