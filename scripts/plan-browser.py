import sys
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    pages = [browser.new_context(viewport={"width": w, "height": 860}).new_page() for w in (1360, 412)]
    expect.set_options(timeout=150000)
    for page in pages:
        page.goto(sys.argv[1])
        expect(page.locator("#prompt")).to_be_visible()
    desktop, phone = pages

    def close_browser():
        for page in pages:
            page.context.close()
        browser.close()
        print("Browser cleanup complete", flush=True)

    if len(sys.argv) > 2:
        desktop.locator("#prompt").fill("我需要先审阅正式方案再批准执行。请先进入只读规划，文件名必须先让我从 final.txt 和 draft.txt 中选择，请用可点击选项征询，不能替我决定。选好后提交 Markdown 方案，读取 brief.txt，按我选择的文件名保存编号原文，再回读核对。批准前不得写入任何文件。")
        desktop.locator("#composer .send").click()
        def choice(page):
            return page.locator('[data-action^="plan-choice:"]').filter(has_text="final.txt").first
        for page in pages:
            expect(choice(page)).to_be_visible()
        choice(phone).click()
        expect(phone.locator("#prompt")).to_contain_text("final.txt")
        phone.locator("#composer .send").click()
        for page in pages:
            expect(page.locator(".plan-excerpt")).to_contain_text("final.txt")
        desktop.locator(".plan-open").click()
        desktop.get_by_text("编辑文档", exact=True).click()
        desktop.get_by_label("编辑计划").fill("## 已确认要求\n读取 brief.txt，将其中的编号原文保存到 delivery.txt，回读核对。仅创建 delivery.txt，不创建其他文件。")
        desktop.get_by_text("保存新版本", exact=True).click()
        for page in pages:
            expect(page.locator(".plan-excerpt")).to_have_count(2)
            expect(page.locator(".plan-excerpt").last).to_contain_text("delivery.txt")
        import os
        assert os.listdir(sys.argv[2]) == ["brief.txt"]
        phone.reload()
        phone.get_by_text("Goal 持续执行", exact=True).click()
        for page in pages:
            expect(page.locator(".plan-card").last).to_contain_text("执行轮次已结束")
        print("Dual Chrome SSE agent planning, clarification, revision and Goal passed", flush=True)
        close_browser()
        sys.exit(0)
    desktop.locator("#prompt").fill("/plan 读取 brief.txt，制定两步计划。后续执行时用 write 创建 draft.txt，内容仅为资料中的编号，再用 read 回读验证。现在只制定计划。")
    desktop.locator("#composer .send").click()
    for page in pages:
        expect(page.locator(".plan-card")).to_have_count(1)
        expect(page.locator(".plan-card")).to_contain_text("draft.txt")
    phone.get_by_role("button", name="调整计划", exact=True).click()
    expect(phone.locator("#prompt")).to_contain_text("调整")
    phone.keyboard.insert_text("文件名改为 final.txt，写入 brief.txt 的编号原文，不要创建其他文件，保留回读步骤。正式执行时请用 update_plan 在开始和核验完成后更新执行清单。")
    phone.locator("#composer .send").click()
    for page in pages:
        expect(page.locator(".plan-card")).to_have_count(2)
        expect(page.locator(".plan-card").last).to_contain_text("final.txt")
        expect(page.get_by_role("button", name="取消计划", exact=True)).to_have_count(1)
        expect(page.get_by_role("button", name="开始执行", exact=True)).to_have_count(1)
    assert desktop.locator(".plan-card .plan-excerpt").all_text_contents() == phone.locator(".plan-card .plan-excerpt").all_text_contents()
    phone.reload()
    expect(phone.locator(".plan-card")).to_have_count(2)
    desktop.get_by_role("button", name="开始执行", exact=True).click()
    for page in pages:
        expect(page.locator(".plan-card").last).to_contain_text("执行轮次已结束")
        expect(page.locator(".user-row")).to_have_count(3)
        expect(page.locator('[data-action="mode"]')).to_have_text("默认模式")
        expect(page.locator(".plan-actions")).to_have_count(0)
        expect(page.locator(".task-progress")).to_have_count(1)
    phone.reload()
    expect(phone.locator(".task-progress")).to_have_count(1)
    assert desktop.locator(".task-progress").text_content() == phone.locator(".task-progress").text_content()
    print("Dual Chrome SSE plan, adjustment, replay and execution passed", flush=True)
    close_browser()
