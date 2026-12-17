"""Isolated office form. Only the in-memory test page receives input."""
import base64
import json
import sys
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 720, "height": 420}, offline=True)
    page.set_content("""
    <style>body{margin:40px;font:20px system-ui}input,button{display:block;width:400px;
    padding:8px;font-size:22px;margin:6px 0 16px}button{background:#275ec4;color:white}</style>
    <h2>活动报名汇总</h2><form><label>部门<input id="team" autofocus></label>
    <label>确认人数<input id="count"></label><button>保存</button></form>
    <script>document.querySelector('form').onsubmit = event => {
      event.preventDefault()
      window.record = ['team','count'].map(id => document.getElementById(id).value)
      document.querySelector('form').textContent = '已保存 ' + window.record.join(' · ')
    }</script>""")
    for line in sys.stdin:
        args = json.loads(line)
        action = args['action']
        result = True
        if action == 'frame':
            result = base64.b64encode(page.screenshot(type='jpeg')).decode()
        elif action == 'click':
            page.mouse.click(args['x'], args['y'])
        elif action == 'type':
            page.keyboard.insert_text(args['text'])
        elif action == 'key':
            key = args['key'].lower()
            keys = {'space':'Space', 'tab':'Tab', 'enter':'Enter', 'return':'Enter', 'shift+tab':'Shift+Tab', 'cmd+a':'Meta+a'}
            result = key in keys
            if result:
                page.keyboard.press(keys[key])
        elif action == 'verify':
            result = page.evaluate("JSON.stringify(window.record) === JSON.stringify(['运营部','3'])")
        else:
            result = False
        print(json.dumps(result), flush=True)
    browser.close()
