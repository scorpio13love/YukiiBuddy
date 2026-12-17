"""One temporary Chromium profile per turn. Only the selected site is reachable."""
import base64
import ipaddress
import json
import os
import socket
import sys
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


def site(url):
    u = urlsplit(url)
    return (u.scheme, u.hostname, u.port or (443 if u.scheme == 'https' else 80))


def launch(p, url):
    scheme, host, port = site(url)
    if not host or not host.isascii() or not all(c.isalnum() or c in '.-' for c in host):
        raise ValueError()
    if scheme == 'http' and host == '127.0.0.1' and os.getenv('YUKII_BROWSER_FIXTURE') == f'http://{host}:{port}':
        address = host
    else:
        if scheme != 'https' or port != 443:
            raise ValueError()
        addresses = [ipaddress.ip_address(a[4][0]) for a in socket.getaddrinfo(host, port, socket.AF_INET)]
        if not addresses or not all(ip.is_global and not ip.is_multicast for ip in addresses):
            raise ValueError()
        address = addresses[0]
    browser = p.chromium.launch(channel='chrome', chromium_sandbox=True,
        args=[f'--host-resolver-rules=MAP {host} {address}, MAP * ~NOTFOUND',
              '--no-proxy-server', '--disable-quic', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'])
    ctx = browser.new_context(viewport={'width': 1080, 'height': 660}, accept_downloads=False,
                              service_workers='block', permissions=[])
    page = ctx.new_page()
    page.set_default_timeout(4500)

    def route(r):
        req = r.request
        if site(req.url) != (scheme, host, port) or req.resource_type in ('media', 'object'):
            return r.abort()
        if req.is_navigation_request() and req.frame != page.main_frame:
            return r.abort()
        r.continue_()

    ctx.route('**/*', route)
    ctx.route_web_socket('**/*', lambda ws: ws.close())
    ctx.on('page', lambda popup: popup.close())
    page.on('dialog', lambda dialog: dialog.dismiss())
    return browser, page


CONTROL = """e=>{
          if (e.disabled || (e.tagName==='INPUT' && !['text','search','submit','button','checkbox','radio'].includes(e.type))
              || /password|one-time|cc-|username/i.test(e.autocomplete||'')) return null;
          return {href:e.href||null,kind:e.type||e.tagName.toLowerCase(),label:(e.getAttribute('aria-label')||e.innerText||e.placeholder||e.title||e.name||'').trim().slice(0,80)}
        }"""


def describe(page):
    # IDs refer to the actual nodes in this snapshot, never to arbitrary model selectors.
    handles = []
    controls = []
    for el in page.locator('a[href],button,input,textarea,[role=button]').all()[:100]:
        if len(handles) == 32:
            break
        if not el.is_visible():
            continue
        node = el.element_handle(timeout=500)
        info = node.evaluate(CONTROL)
        if info:
            handles.append((node, info.copy()))
            info.pop("href")
            controls.append(dict(id=len(handles), **info))
    return handles, controls


def screenshot(page):
    frame = page.screenshot(type='jpeg', quality=58, timeout=1200,
        mask=[page.locator('input, textarea, [contenteditable=true]')])
    return base64.b64encode(frame).decode()


def main(p):
    browser = page = None
    handles = []
    for line in sys.stdin:
        try:
            a = json.loads(line)
            action = a['action']
            if action == 'preview':
                if not page or site(page.url) != site(url):
                    raise ValueError()
                print(json.dumps(dict(frame=screenshot(page))), flush=True)
                continue
            if action == 'open':
                if browser:
                    browser.close()
                url = a['url']
                browser, page = launch(p, url)
                page.goto(url, wait_until='domcontentloaded', timeout=6000)
            elif page is None:
                raise ValueError()
            elif action in ('click', 'fill'):
                node, expected = handles[a['id'] - 1]
                if node.evaluate(CONTROL) != expected:
                    raise ValueError()
                if action == 'click':
                    node.click()
                else:
                    if not node.evaluate("e=>e.matches('textarea,input') && ['textarea','text','search'].includes(e.type)"):
                        raise ValueError()
                    node.fill(a['text'])
            elif action == 'scroll':
                page.mouse.wheel(0, a['dy'])
            elif action != 'read':
                raise ValueError()
            page.wait_for_timeout(180)
            if site(page.url) != site(url):
                raise ValueError()
            for old, _ in handles:
                old.dispose()
            handles, controls = describe(page)
            body = page.locator('body').inner_text()[:3000]
            result = dict(title=page.title()[:120], host=site(url)[1], controls=controls,
                          pageText=body, frame=screenshot(page))
        except Exception:
            result = dict(error='BROWSER_ACTION_FAILED')
        print(json.dumps(result), flush=True)
    if browser:
        browser.close()


if __name__ == '__main__':
    with sync_playwright() as playwright:
        main(playwright)
