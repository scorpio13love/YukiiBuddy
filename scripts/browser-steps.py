import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    pages = [browser.new_page() for _ in range(2)]
    for page in pages:
        page.goto(sys.argv[1])
        expect(page.locator('#connection')).to_have_text('实时同步')
    a,b = pages
    a.locator('#prompt').fill(f'只用 browser 工具打开 {sys.argv[2]}/ ，在产品编号输入框填 A42，点击查询，回复查到的库存编码。每步只调用一次，不使用其他工具。')
    a.locator('.send').click()
    for step,device in [('填写',b),('点击',a)]:
        for page in pages:
            expect(page.locator('.approval-card')).to_contain_text(step,timeout=60000)
            expect(page.locator('.browser-steps img')).to_be_visible()
            page.wait_for_function("document.querySelector('.browser-steps img')?.naturalWidth===1080")
            live=page.locator('.browser-frame canvas')
            expect(live).to_be_visible()
            frame=live.evaluate("c=>c.toDataURL()")
            page.wait_for_function("prev=>document.querySelector('.browser-frame canvas')?.toDataURL()!==prev",arg=frame,timeout=5000)
            expect(page.locator('.browser-stop')).to_be_visible()
        device.locator('.approval-card .primary').click()
    for page in pages:
        expect(page.locator('.run-completed')).to_be_visible(timeout=60000)
        expect(page.locator('.reply-text').last).to_contain_text('YK7319')
        expect(page.locator('.browser-frame canvas')).to_have_count(0)
    b.reload()
    expect(b.locator('.run-completed')).to_be_visible()
    assert a.locator('.browser-timeline').inner_text()==b.locator('.browser-timeline').inner_text()
    assert a.locator('.browser-steps img').get_attribute('src')==b.locator('.browser-steps img').get_attribute('src')
    first=b.locator('.browser-timeline button').first
    first.click()
    expect(first).to_have_attribute('aria-pressed','true')
    b.get_by_text('跟随最新步骤').click()
    expect(b.locator('.browser-timeline button').last).to_have_attribute('aria-pressed','true')
    a.locator('#prompt').fill(f'请用 browser 重新打开 {sys.argv[2]}/ 并填写编号 B57，先填写，不要点击。')
    a.locator('.send').click()
    for page in pages:
        expect(page.locator('.approval-card')).to_contain_text('填写',timeout=60000)
        expect(page.locator('.browser-frame canvas')).to_be_visible()
    b.locator('.browser-stop').click()
    for page in pages:
        expect(page.locator('.run-cancelled')).to_be_visible()
        expect(page.locator('.browser-frame canvas')).to_have_count(0)
        expect(page.locator('.approval-card')).to_have_count(0)
    print('Dual browser live preview, approval, replay and stop passed')
    browser.close()
