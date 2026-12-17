import sys
from playwright.sync_api import sync_playwright, expect

password = input()
with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    a,b = [browser.new_page() for _ in range(2)]
    for page in (a,b):
        page.goto(sys.argv[1])
        expect(page.locator("#connection")).to_have_text("实时同步")
        expect(page.locator(".reply-text")).to_have_text("RESTORE_OK")
    a.get_by_role('button',name='本地用户菜单').click()
    a.locator('.profile-popup').get_by_text('设置',exact=False).click()
    a.locator('[data-settings="storage"]').click(timeout=5000)
    panel = a.locator(".storage")
    expect(panel).to_contain_text("连接器附件 1 个")
    panel.get_by_text("压缩设置事件",exact=False).click()
    expect(panel.locator('[role="status"]')).to_contain_text("已合并")
    if sys.argv[2]=="backup":
        for field in panel.locator("input").all():
            field.fill(password)
        panel.get_by_text("创建加密备份").click()
        expect(panel.locator('[role="status"]')).to_contain_text("已加密保存")
    a.keyboard.press("Escape")
    b.reload()
    expect(b.locator(".reply-text")).to_have_count(1)
    expect(b.locator("#connection")).to_have_text("实时同步")
    endpoint = sys.argv[1].split('/?')[0]+'/api/sessions/'+sys.argv[1].split('session=')[1]+'/mode'
    for i, (mode,label) in enumerate([("ask","仅问答 Ask"),("plan","计划 Plan")]):
        assert a.request.put(endpoint,data={"mode":mode,"expectedRevision":3+i}).ok
        for page in (a,b):
            expect(page.locator('[data-action="mode"]')).to_have_text(label)
            expect(page.locator(".reply-text")).to_have_count(1)
    print(sys.argv[2], "dual SSE + replay passed")
    browser.close()
