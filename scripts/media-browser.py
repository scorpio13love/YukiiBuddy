import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser=p.chromium.launch(channel='chrome')
    pages=[browser.new_page() for _ in range(2)]
    requests=[]
    for page in pages:
        page.on('request',lambda r: requests.append(r.url) if '/media/' in r.url else None)
        page.goto(sys.argv[1])
        expect(page.locator('.connector-media button')).to_be_visible()
        expect(page.locator('.assistant-message')).to_contain_text('工具目录已更新')
    assert not requests
    for page in pages:
        page.locator('.connector-media button').click()
        expect(page.locator('.connector-media img')).to_have_js_property('naturalWidth',1)
    assert len(requests)==2 and requests[0]==requests[1]
    pages[1].reload()
    expect(pages[1].locator('.connector-media button')).to_have_count(1)
    assert len(requests)==2
    browser.close()
    print('Two Chrome sessions opened identical media on demand; replay stayed collapsed')
