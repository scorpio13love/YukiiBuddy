"""Exercise live delivery and preview in two independent browser contexts."""
import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel='chrome')
    pages = [browser.new_page(viewport={'width': 1440, 'height': 900}) for _ in range(2)]
    for page in pages:
        page.goto(sys.argv[1])
        expect(page.locator('#connection')).to_have_text('实时同步')
    skill = '--skill' in sys.argv
    tasks = [('docx', '用读书会通知模板生成一份 Word 通知，保留模板中的活动地点和编号。')] if skill else [
        ('pptx', '随便做个PPT，封面包含春季读书会，至少三页，保存为本地 pptx 文件'),
        ('docx', '做一份春季读书会的 Word 活动通知，时间地点自拟，保存为本地 docx 文件'),
        ('xlsx', '做一份春季读书会预算 Excel 文件，表内含活动名称和三项示例支出，保存为本地 xlsx 文件'),
    ]
    for ext, request in tasks:
        first = pages[0]
        first.locator('#prompt').fill(request)
        first.locator('.send').click()
        for page in pages:
            card = page.locator(f'.local-result[data-action$=".{ext}"]').last
            expect(card).to_be_visible(timeout=180000)
            card.click()
            expect(page.locator('.file-reader')).to_contain_text('银杏厅 · GH-7391' if skill else '春季读书会', timeout=15000)
            if ext == 'pptx':
                expect(page.locator('.office-page').nth(2)).to_be_visible()
            expect(page.locator('.stop-generation')).to_have_count(0, timeout=90000)
        print(ext, 'dual delivery and preview passed', flush=True)
    browser.close()
