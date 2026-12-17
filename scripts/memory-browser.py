import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    a, b = [browser.new_context().new_page() for _ in range(2)]
    for page in (a, b):
        page.set_default_timeout(10000)
        page.goto(sys.argv[1])
        page.get_by_text("资料库", exact=True).first.click()
        page.get_by_text("记忆建议", exact=True).first.click()
        expect(page.locator("#modal")).to_contain_text("偏好可能相互矛盾")
    def capture(response):
        if response.request.method == 'PUT' and '/memory-candidates/' in response.url and response.ok:
            print('edit tokens', response.json()['reviewTokens'])
    a.on("response", capture)
    a.locator("[data-candidate-edit]").click()
    a.locator('[name="body"]').fill("出差航班只接受过道座位，拒绝靠窗。")
    a.get_by_text("保存建议", exact=True).click()
    expect(a.locator("#modal h3")).to_be_visible(timeout=18000)
    expect(a.locator("#modal")).not_to_contain_text("偏好可能相互矛盾")
    a.locator("[data-candidate-edit]").click()
    a.locator('[name="body"]').fill("出差订机票请优先选靠窗的座位。")
    a.get_by_text("保存建议", exact=True).click()
    expect(a.locator("#modal")).to_contain_text("偏好可能相互矛盾", timeout=18000)
    expect(b.locator("[data-candidate-refresh]")).to_be_visible(timeout=10000)
    b.on("dialog", lambda dialog: dialog.accept())
    b.locator('[data-candidate][data-scope="session"]').click()
    expect(b.locator("[data-candidate-error]")).to_contain_text("保存失败")
    b.locator("[data-candidate-refresh]").click()
    expect(b.locator("#modal")).to_contain_text("出差订机票请优先选靠窗的座位。")
    b.locator('[data-candidate][data-scope="session"]').click()
    expect(b.locator("#modal")).to_contain_text("暂无待确认建议")
    expect(a.locator("[data-candidate-refresh]")).to_be_visible(timeout=10000)
    a.locator("[data-candidate-refresh]").click()
    expect(a.locator("#modal")).to_contain_text("暂无待确认建议")
    browser.close()
    print("two independent Chrome contexts passed")
