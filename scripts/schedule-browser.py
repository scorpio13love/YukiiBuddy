import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    a,b = [browser.new_page(viewport={"width":1250,"height":800}) for _ in range(2)]
    for page in (a,b):
        page.on("pageerror", lambda e: print(str(e)[:140]))
        page.goto(sys.argv[1])
        page.locator('[data-action="page:schedules"]').click(timeout=8000)
    def create(text):
        a.get_by_text("新建自动任务",exact=True).first.click(timeout=6000)
        a.locator(".schedule-form textarea").fill(text,timeout=4000)
        a.get_by_text("预览时间").click()
        a.get_by_text("确认创建").click(timeout=5000)
        expect(b.locator(".schedules article")).to_have_count(1)
    create("每隔两小时整理纪要")
    b.get_by_text("暂停",exact=True).click(timeout=5000)
    expect(a.locator(".schedules article")).to_contain_text("已暂停")
    a.get_by_text("恢复",exact=True).click()
    expect(b.locator(".schedules article")).to_contain_text("下次执行")
    b.get_by_text("取消",exact=True).click()
    expect(a.locator(".schedules article")).to_have_count(0)
    create("1分钟后只回复以下编号，不要调用工具：YUKII_8417")
    for page in (a,b):
        page.locator(".schedules article [data-action]").click()
        expect(page.locator("#prompt")).to_be_visible()
    for page in (a,b):
        expect(page.locator(".assistant-message")).to_have_count(1,timeout=95000)
        expect(page.locator(".assistant-message")).to_contain_text("YUKII_8417",timeout=30000)
    a.wait_for_timeout(1000)
    browser.close()
