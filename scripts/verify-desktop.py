"""Launch the packaged app against disposable data. No production profile or remote debugging in normal use."""
import sys, os, subprocess, tempfile, re, time, platform
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

binary = Path('dist/mac-'+platform.machine()+'/YukiiBuddy.app/Contents/MacOS/YukiiBuddy').resolve()
theme_only = '--theme' in sys.argv
assert theme_only or os.environ.get('DEEPSEEK_API_KEY')
temporary = '--temporary' in sys.argv
setup = '--setup' in sys.argv or temporary
if setup:
    secret = os.environ.pop('DEEPSEEK_API_KEY')
with tempfile.TemporaryDirectory() as temp, sync_playwright() as p:
    if theme_only:
        (Path(temp)/'appearance.txt').write_text('dark')
    log = Path(temp)/'launch.log'
    with log.open('w') as out:
        proc = subprocess.Popen([binary,'--user-data-dir='+temp,'--remote-debugging-port=0'], stdout=out, stderr=out)
    try:
        for _ in range(150):
            match = re.search(r'DevTools listening on (ws://127.0.0.1:\d+/\S+)',log.read_text())
            if match or proc.poll() is not None:
                break
            time.sleep(.1)
        assert match,'desktop failed to start'
        app = p.chromium.connect_over_cdp(match[1])
        desktop = app.contexts[0].pages[0]
        desktop.wait_for_url(re.compile(r"[?&]session="),timeout=15000)
        desktop.locator("#prompt").wait_for(timeout=15000)
        if theme_only:
            assert desktop.evaluate('''async () => {
                const client = await import('/session-stream.js');
                return client.createSessionProjection('fixture').seq === 0 &&
                    typeof client.readSessionEvents === 'function';
            }''')
            picker = desktop.get_by_label('外观', exact=True)
            expect(picker).to_have_value('dark')
            expect(desktop.locator('html')).to_have_css('background-color','rgb(25, 26, 29)')
            picker.select_option('light')
            desktop.wait_for_function("async () => await window.buddyDesktop.theme() === 'light'")
            assert (Path(temp)/'appearance.txt').read_text() == 'light'
            desktop.reload()
            expect(picker).to_have_value('light')
            expect(desktop.locator('html')).to_have_css('background-color','rgb(255, 255, 255)')
            picker.select_option('system')
            desktop.wait_for_function("async () => await window.buddyDesktop.theme() === 'system'")
            desktop.get_by_role('button',name='本地用户菜单').click()
            desktop.locator('.profile-popup').get_by_text('设置',exact=False).click()
            desktop.locator('[data-settings="gateway"]').click()
            assert not desktop.evaluate('window.buddyDesktop.gateway(65536)')
            gateway = subprocess.Popen(['node','apps/gateway/main.ts'], stdout=subprocess.PIPE, text=True,
                env=dict(os.environ, PORT='0', WEB_PORT='0', CATALOG_PORT='0',
                         YUKII_DB=temp+'/other.sqlite', YUKII_CATALOG_DB=temp+'/other-catalog.sqlite'))
            try:
                port = gateway.stdout.readline().strip().split(':')[-1]
                assert port.isdigit()
                desktop.evaluate("localStorage.setItem('isolation','desktop')")
                desktop.locator('input[name=port]').fill(port)
                desktop.get_by_role('button', name='打开工作区').click()
                for _ in range(100):
                    remote = next((page for ctx in app.contexts for page in ctx.pages if ':'+port+'/' in page.url), None)
                    if remote:
                        break
                    desktop.wait_for_timeout(100)
                assert remote, "Gateway window did not open"
                remote.locator('#prompt').wait_for(timeout=15000)
                assert remote.evaluate("!window.buddyDesktop && !window.require && !localStorage.getItem('isolation')")
                remote.close()
                assert desktop.evaluate("localStorage.getItem('isolation')") == 'desktop'
            finally:
                gateway.terminate()
                gateway.wait(timeout=10)
            desktop.locator('[data-settings="device"]').click()
            expect(desktop.locator('.settings-body h1')).to_have_text('执行电脑')
            expect(desktop.locator('#control-access [role=switch]').first).to_be_visible()
            expect(desktop.locator('[data-native="files"]')).to_be_enabled()
            expect(desktop.locator('[data-native="notifications"]')).to_be_visible()
            expect(desktop.locator('[data-control="vision"]')).to_have_count(0)
            desktop.keyboard.press('Escape')
            expect(desktop.locator('#control-access')).to_have_count(0)
            print('Packaged theme persistence and read-only device dialog passed')
            sys.exit(0)
        if setup:
            assert not (Path(temp)/'.env').exists()
            desktop.locator('#prompt').fill('未配置时保留草稿')
            desktop.locator('.send').click()
            field = desktop.locator('#provider-secret')
            field.wait_for(timeout=5000)
            assert not desktop.locator('.run-running').count()
            if not temporary:
                desktop.get_by_label("API Key 存储方式").select_option("unlock")
            field.fill(secret)
            desktop.get_by_text('验证并使用' if temporary else '验证并保存',exact=True).click()
            expect(desktop.locator('.provider-settings [role=status]')).to_have_text('已更新模型列表',timeout=20000)
            assert not field.input_value()
            if temporary:
                assert not (Path(temp)/'providers.enc').exists()
            else:
                assert secret.encode() not in (Path(temp)/'providers.enc').read_bytes()
            desktop.keyboard.press('Escape')
            expect(desktop.locator('#prompt')).to_contain_text('未配置时保留草稿')
            picker=desktop.get_by_label('选择对话模型')
            assert picker.locator('option').count()>1
            print('No-key launch, storage choice and model discovery passed',flush=True)
        assert desktop.evaluate("!!window.buddyDesktop && !window.require")
        desktop.locator('#prompt').fill('')
        desktop.locator(".execution-picker summary").click()
        expect(desktop.locator('.execution-picker [data-action^="session:"],.execution-picker [data-action^="node-new:"]')).to_have_count(0)
        expect(desktop.locator('[data-action="computer-mode"]')).to_be_visible()
        desktop.locator('[data-action="computer-mode"]').click()
        expect(desktop.locator('#prompt')).to_contain_text('/computer')
        desktop.locator('#prompt').fill('')
        browser = p.chromium.launch(channel='chrome',headless=True)
        lan='--lan' in sys.argv
        pairing=lan or '--pair' in sys.argv
        if pairing:
            desktop.get_by_role('button',name='本地用户菜单').click()
            desktop.locator('.profile-popup').get_by_text('设置',exact=False).click()
            desktop.locator('[data-settings="device"]').first.click()
            if lan:
                desktop.locator('[data-pair="lan"]').click(timeout=6000)
                desktop.locator('#phone-access img').wait_for(timeout=7000)
                info=desktop.evaluate("() => window.buddyDesktop.devices('list',new URL(location.href).searchParams.get('session'))")
                assert info['local'] and info['qr'].startswith('data:image/png;')
                code=info['code']
            else:
                desktop.locator('[data-pair="myPhone"]').click(timeout=6000)
                code=desktop.locator('[data-pair-code]').text_content()
            web=browser.new_page(ignore_https_errors=True,viewport={'width':390,'height':844},is_mobile=True)
            invite=(info['origin'] if lan else os.environ['YUKII_RELAY_URL'])+'/#'+code
            if os.getenv('YUKII_ANDROID_TRANSPORT')=='1':
                paths=['apps/android/tests/mock-relay.js','apps/android/transport.js','apps/mobile/phone.js']
                script='\n'.join(Path(p).read_text() for p in paths)
                web.route('**/phone.js',lambda route:route.fulfill(content_type='application/javascript',body=script))
                web.goto(os.environ['YUKII_RELAY_URL'])
                web.locator('input[name=code]').fill(invite)
            else:
                web.goto(invite)
                web.locator('input[name=code]').wait_for()
                assert web.locator('input[name=code]').input_value()==code
            assert not web.evaluate('location.hash')
            web.locator('#pair button').click()
            expect(web.locator('#status')).to_have_text('电脑在线')
            assert web.evaluate('''async code=>(await fetch('/pair',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({code})})).status''',code)==403
            expect(desktop.locator('[data-pair="revoke"]')).to_be_visible()
        else:
            web = browser.new_page()
            web.goto(desktop.url)
        assert not web.evaluate('!!window.buddyDesktop')
        for page in (desktop,web):
            page.locator('#chat' if pairing and page==web else '#prompt').wait_for()
            page.evaluate("""async ()=>{
              const {readSessionEvents}=await import('/session-stream.js');
              const sid=new URL(location.href).searchParams.get('session');
              const headers=sid?{}:{'x-buddy-binding':(await (await fetch('/session')).json()).binding};
              window.testHeaders=headers;
              const res=await fetch(sid?'/api/sessions/'+sid+'/events':'/events',{headers});
              window.events=[];
              window.done=(async()=>{for await(const e of readSessionEvents(res.body)){
                window.events.push(e);
                if(e.event.payload.type==='run.status'&&['failed','completed'].includes(e.event.payload.status))return true;
              }})();
            }""")
        sender=web if pairing else desktop
        sender.locator('textarea' if pairing else '#prompt').fill('请计算 17 × 23，只回答阿拉伯数字，不调用工具。')
        sender.locator('#chat button' if pairing else '.send').first.click()
        for page in (desktop,web):
            expect(page.locator('article' if pairing and page==web else '.reply-text').last).to_contain_text('391',timeout=60000)
            deadline=time.monotonic()+15
            while not page.evaluate("() => window.events.some(e=>e.event.payload.status==='completed')"):
                if time.monotonic()>=deadline:
                    raise TimeoutError("No completed event")
                page.wait_for_timeout(100)
        events = desktop.evaluate('window.events')
        assert events == web.evaluate('window.events')
        usage = sum(e['event']['payload'].get('totalTokens',0) for e in events)
        assert usage>0
        if os.environ.get('YUKII_TEST_TOKENIZER') == '1':
            frames = [e['event']['payload'] for e in events]
            budget = next(p for p in frames if p['type']=='context.budget')
            actual = next(p for p in frames if p['type']=='model.usage' and p.get('purpose','answer')=='answer')
            print('Packaged request:',budget['method'],budget['inputTokens'],actual['promptTokens'],flush=True)
            assert budget['method']=='deepseek-v4.1-flash-chat'
            assert budget['inputTokens']==actual['promptTokens']
        print('Desktop and Chrome SSE matched:',len(events),'events,',usage,'tokens',flush=True)
        if lan:
            desktop.locator('.pair-network summary').click()
            desktop.locator('[data-pair="lanStop"]').click()
            expect(desktop.locator('[data-pair="lan"]')).to_be_visible()
            sys.exit(0)
        if pairing:
            seq=events[-2]['seq']
            replay=web.evaluate('''async seq=>{
             const {readSessionEvents}=await import('/session-stream.js');
             const r=await fetch('/events?after='+seq,{headers:window.testHeaders});
             for await(const e of readSessionEvents(r.body))return e;
            }''',seq)
            assert replay==events[-1]
            assert web.evaluate("""async ()=>(await fetch('/turn',{method:'POST',headers:{'content-type':'application/json','x-buddy-binding':'previous-device'},body:JSON.stringify({commandId:crypto.randomUUID(),text:'stale'})})).status""")==401
            web.locator('#browse').click()
            expect(web.locator('nav button')).to_have_count(1)
            expect(web.locator('#create')).to_be_visible()
            web.locator('#close').click()
            expect(desktop.locator('[data-pair="revoke"]')).to_be_visible()
            web.locator('textarea').fill('第一份草稿')
            web.locator('#browse').click()
            web.locator('#create').click()
            expect(web.locator('dialog').first).not_to_be_visible()
            expect(web.locator('article')).to_have_count(0)
            expect(web.locator('textarea')).to_have_value('')
            web.locator('textarea').fill('第二份草稿')
            web.locator('#browse').click()
            expect(web.locator('nav button')).to_have_count(2)
            web.locator('#search').fill('17 × 23')
            expect(web.locator('nav button')).to_have_count(1)
            web.locator('nav button').click()
            expect(web.locator('textarea')).to_have_value('第一份草稿')
            expect(web.locator('article')).to_have_count(1)
            web.locator('#browse').click()
            web.locator('nav button').filter(has_text='新对话').click()
            expect(web.locator('textarea')).to_have_value('第二份草稿')
            web.locator('#browse').click()
            web.locator('nav button').filter(has_text='17 × 23').click()
            expect(web.locator('article')).to_have_count(1)
            os.write(3,b'disconnect test tunnel')
            expect(web.locator('#status')).to_have_text('正在重连…',timeout=10000)
            expect(web.locator('#status')).to_have_text('电脑在线',timeout=15000)
            expect(web.locator('article')).to_have_count(1)
            sid=desktop.evaluate("new URL(location.href).searchParams.get('session')")
            work=Path(temp)/'.local/workspaces'/sid
            work.mkdir(parents=True,exist_ok=True)
            (work/'demo.md').write_text('# 示例\n\n| 指标 | 数值 |\n| --- | --- |\n| 销量 | 731 |')
            assert desktop.evaluate("""async sid=>(await fetch('/api/sessions/'+sid+'/knowledge',{
              method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({
              source:'示例资料',kind:'document',text:'虚构项目识别码为 BLUE_7381。'})})).ok""",sid)
            def access():
                return web.evaluate("""async ()=>(await fetch('/work',{method:'POST',headers:{...testHeaders,'content-type':'application/json'},body:JSON.stringify({action:'choices'})})).status""")
            expect(desktop.locator('[data-pair="workspaceOff"],[data-pair="workOff"]')).to_have_count(0)
            assert access()==200
            def preview_status():
                return web.evaluate("""async ()=>(await fetch('/work',{method:'POST',headers:{...testHeaders,'content-type':'application/json'},body:JSON.stringify({action:'preview',path:'demo.md'})})).status""")
            assert preview_status()==200
            web.locator('#add').click()
            web.locator('#actions').get_by_text('文件').click()
            web.locator('#choices button').filter(has_text='demo.md').click()
            expect(web.locator('#choices table')).to_contain_text('731')
            web.locator("#done").click()
            print('Directory preview available after pairing',flush=True)
            web.locator('#add').click()
            web.locator('#actions').get_by_text('资料').click()
            web.locator('#choices button').filter(has_text='示例资料').click()
            web.locator('#add').click()
            web.locator('#actions').get_by_text('技能').click()
            web.locator('#choices button').filter(has_text='简报技能包').click()
            def send(text):
                web.locator('textarea').fill(text)
                web.locator('#chat button').first.click()
            send('仅根据本轮引用的示例资料，以两列表格输出项目识别码和说明。不要调用工具。')
            expect(web.locator('article table').last).to_contain_text('BLUE_7381',timeout=60000)
            expect(web.locator('#strip .stop')).to_have_count(0,timeout=30000)
            print('Mobile file preview, skill and material references passed',flush=True)
            web.locator('#add').click()
            web.locator('#actions').get_by_text('计划').click()
            send('请制定一步计划，执行时仅回复 PLAN_OK，不需要修改文件。')
            web.locator('.execute button').click(timeout=60000)
            expect(web.locator('article').nth(3)).to_contain_text('已完成',timeout=60000)
            print('Mobile Plan executed',flush=True)
            web.locator('#add').click()
            web.locator('#actions').get_by_text('目标').click()
            send('只回复 GOAL_OK，并调用 goal_report 报告 complete。')
            expect(web.locator('#strip')).to_contain_text('目标已完成',timeout=90000)
            print('Mobile Goal completed',flush=True)
            send('列出一百种水果及其特点。')
            web.locator('#strip .stop').click(timeout=10000)
            expect(web.locator('article').last).to_contain_text('已停止',timeout=30000)
            for page in (desktop,web):
                page.evaluate("""async ()=>{
                  const {readSessionEvents}=await import('/session-stream.js');
                  const sid=new URL(location.href).searchParams.get('session');
                  const r=await fetch(sid?'/api/sessions/'+sid+'/events':'/events',{headers:window.testHeaders});
                  window.replay=[];
                  for await(const e of readSessionEvents(r.body)){
                    window.replay.push(e);
                    if(e.event.payload.status==='cancelled')break;
                  }
                }""")
            assert web.evaluate('window.replay')==desktop.evaluate('window.replay')
            print('Mobile stop and dual SSE replay matched:',web.evaluate('replay.length'),flush=True)
            web.context.set_offline(True)
            os.write(3,b'offline turn')
            submit=web.locator('#chat button').first
            expect(submit).to_have_text('重连后发送',timeout=10000)
            before=web.locator('article').count()
            send('取消测试')
            expect(submit).to_have_text('取消待发')
            submit.click()
            expect(web.locator('textarea')).to_have_value('取消测试')
            send('只回答 37 乘以 29 的数字结果')
            expect(submit).to_have_text('取消待发')
            web.context.set_offline(False)
            expect(web.locator('article').last).to_contain_text('1073',timeout=60000)
            expect(desktop.locator('.reply-text').last).to_contain_text('1073',timeout=10000)
            expect(web.locator('article')).to_have_count(before+1)
            print('Deferred turn cancellation and single delivery passed',flush=True)
            desktop.once('dialog', lambda dialog: dialog.accept())
            desktop.locator('[data-pair="revoke"]').click()
            expect(web.locator('#pair')).to_be_visible(timeout=8000)
            assert web.evaluate("async ()=>(await fetch('/session')).status")==401
            print('Pairing, one-time code, cursor replay and live revocation passed')
        else:
            sid = desktop.evaluate("new URL(location.href).searchParams.get('session')")
            work = Path(temp)/'.local/workspaces'/sid
            work.mkdir(parents=True,exist_ok=True)
            (work/'demo.txt').write_text('YukiiBuddy desktop smoke')
            desktop.locator('[data-action="files"]').first.click()
            expect(desktop.locator('[data-local-open="demo.txt"]')).to_be_visible()
            for name in ('', 'demo.txt'):
                assert desktop.evaluate("([sid,path])=>window.buddyDesktop.open(sid,0,path)",[sid,name])
            assert not desktop.evaluate("sid=>window.buddyDesktop.open(sid,0,'../outside.txt')",sid)
            desktop.get_by_role('button',name='本地用户菜单').click()
            desktop.locator('.profile-popup').get_by_text('设置',exact=False).click()
            desktop.locator('[data-settings="device"]').first.click()
            expect(desktop.locator('[data-native="notifications"]')).to_be_visible()
            assert desktop.evaluate("window.buddyDesktop.settings('test')")
        browser.close()
    except Exception:
        if theme_only:
            raise
        for line in log.read_text().splitlines():
            if 'Error' in line or 'ERR_' in line:
                print(line.replace(secret if setup else os.environ['DEEPSEEK_API_KEY'],'[redacted]')[:180])
        raise
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
