"""Cold load, forced gateway disconnect and keyboard-only first send."""
import sys
from time import monotonic
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 1360, "height": 820})
    errors, streams, sends = [], [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("request", lambda r: streams.append(r.url) if "/events?after=" in r.url else None)
    cdp = page.context.new_cdp_session(page)
    page.add_init_script("""window.buddyDesktop={models:async()=>({
        selected:window.ready?{provider:'deepseek',model:'fixture'}:null,
        models:{deepseek:[],openai:[],anthropic:[]}})}""")
    replies = page.locator(".reply-text")

    def visible(n):
        page.wait_for_function("""n => {
            const rows = document.querySelectorAll('.reply-text');
            const last = rows[n-1];
            if (rows.length !== n || !last.textContent.startsWith('回复 ' + n + '。')) return false;
            const box = last.getBoundingClientRect();
            return document.elementsFromPoint(box.left + 10, box.top + 10).includes(last);
        }""", arg=n, timeout=15000)

    start = monotonic()
    page.goto(sys.argv[1])
    visible(200)
    cold = monotonic() - start
    cdp.send("HeapProfiler.collectGarbage")
    heap = cdp.send("Runtime.getHeapUsage")["usedSize"]
    field = page.locator("#prompt")
    field.fill("保留草稿")
    start = monotonic()
    print("ready", flush=True)
    visible(205)
    elapsed = monotonic() - start
    assert len(streams) >= 2 and "after=0&" not in streams[-1]
    assert all(text.startswith(f"回复 {i}。") for i,text in enumerate(replies.all_inner_texts(),1))
    expect(field).to_have_text("保留草稿")
    print(f"Chrome {browser.version} cold={cold*1000:.0f}ms replay={elapsed*1000:.0f}ms heap={heap/1048576:.1f}MiB", flush=True)

    def reject(route):
        sends.append(route.request.method)
        route.fulfill(status=400, json={"error":"REFERENCE_UNAVAILABLE"})

    page.route("**/turns", reject)
    field.press("Enter")
    expect(page.locator("#provider-secret")).to_be_visible()
    page.keyboard.press("Tab")
    assert page.evaluate("document.activeElement.closest('#modal') !== null")
    page.keyboard.press("Escape")
    expect(page.locator("#modal")).to_be_hidden()
    expect(field).to_have_text("保留草稿")
    expect(field).to_be_focused()
    assert not sends
    page.evaluate("window.ready=true")
    page.keyboard.press("Enter")
    expect(page.locator("#toast")).to_contain_text("引用已失效")
    expect(field).to_have_text("保留草稿")
    assert sends == ["POST"] and not errors, errors
    page.unroute("**/turns", reject)
    field.fill("")
    field.press("@")
    picker = page.locator("#material-picker")
    expect(picker).to_be_visible()
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Escape")
    expect(picker).to_be_hidden()
    field.fill("重新发送")
    field.press("Enter")
    expect(page.locator(".user-bubble").last).to_have_text("重新发送")
    expect(field).to_have_text("")
    assert not errors, errors
    browser.close()
