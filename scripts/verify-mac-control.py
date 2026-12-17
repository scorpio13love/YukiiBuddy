"""Packaged Mac permission and native control checks. No screenshot or audio collection."""
import os
from pathlib import Path
import platform
import re
import subprocess
import tempfile
import time
from playwright.sync_api import sync_playwright, expect

import sys, plistlib, ctypes, json

def shortcut(key):
    cg=ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
    assert cg.AXIsProcessTrusted(), 'test driver needs AX'
    cg.CGEventCreateKeyboardEvent.restype=ctypes.c_void_p
    for down in (True,False):
        event=ctypes.c_void_p(cg.CGEventCreateKeyboardEvent(None,key,down))
        cg.CGEventSetFlags(event,ctypes.c_uint64((1<<18)|(1<<19)))
        cg.CGEventPost(0,event)
        cg.CFRelease(event)
        time.sleep(.05)

def exercise(desktop,root):
    bundle=root/'YukiiInputCheck.app'
    exe=bundle/'Contents/MacOS/YukiiInputCheck'
    exe.parent.mkdir(parents=True)
    with (bundle/'Contents/Info.plist').open('wb') as f:
        plistlib.dump(dict(CFBundleIdentifier='local.yukii.inputcheck',CFBundleExecutable=exe.name,
                           CFBundleName=exe.name,CFBundlePackageType='APPL'),f)
    subprocess.run(['swiftc','scripts/mac-control-target.swift','-o',exe],check=True)
    subprocess.run(['codesign','-s','-','--force',bundle],check=True)
    result=root/'outcomes'
    with result.open('w') as out:
        target=subprocess.Popen([exe,root],stdout=out,env=fixture_env)
    def wait_for(check,timeout=8):
        deadline=time.monotonic()+timeout
        while not check():
            assert time.monotonic()<deadline,'timeout: '+str(check.__code__.co_firstlineno)
            desktop.wait_for_timeout(100)
    def focus():
        (root/'focus').touch()
        wait_for(lambda:not (root/'focus').exists() and (root/'active').exists())
    try:
        wait_for(lambda:'point' in result.read_text())
        _,x,y=result.read_text().splitlines()[0].split()
        sid=desktop.evaluate("new URL(location.href).searchParams.get('session')")
        desktop.get_by_role('button',name='本地用户菜单').click()
        desktop.locator('.profile-popup').get_by_text('设置',exact=False).click()
        desktop.get_by_text('执行电脑',exact=True).first.click()
        switch=desktop.get_by_role('switch',name='电脑应用操控')
        expect(switch).to_have_attribute('aria-checked','false')
        switch.click()
        expect(switch).to_have_attribute('aria-checked','true')
        desktop.keyboard.press('Escape')
        for mode in ['input','takeover','panic','drag']:
            if mode not in sys.argv and 'all' not in sys.argv:continue
            desktop.bring_to_front()
            prompt=f'/computer 只用computer工具，在({x},{y})处左键单击一次，然后type输入YUKII731，再用key按一次Tab。不要执行其他动作。'
            if mode in ('takeover','panic'):
                prompt='/computer 先用 computer inspect 确认焦点，然后再用 key 按一次 Tab，禁止其他动作。'
            if mode=='drag':
                prompt=f'/computer 仅调用一次 computer drag，从 ({int(x)-150},{int(y)+55}) 拖拽到 ({int(x)+150},{int(y)+55})，不要执行其他动作。'
            desktop.locator('#prompt').fill(prompt)
            desktop.locator('.send').click()
            if not desktop.evaluate("sid=>window.buddyDesktop.computer('reusable',sid,'')",sid):
                desktop.wait_for_timeout(500)
                focus()
                shortcut(16)
            else:
                print('Reusing bound target',flush=True)
            def armed():
                for file in root.glob('control-*'):
                    data=json.loads(file.read_text())
                    assert data['pid']==target.pid and data['bundle']=='local.yukii.inputcheck'
                    return True
                return False
            wait_for(armed,58)
            print('Target verified',flush=True)
            card=desktop.locator('.approval-card')
            expect(card).to_have_count(0)
            assert '正在使用' in desktop.evaluate("sid=>window.buddyDesktop.computer('arm',sid,crypto.randomUUID())",sid)
            print('Exclusive owner verified',flush=True)
            if mode=='input':
                if 'video' in sys.argv or 'all' in sys.argv:
                    desktop.get_by_text('预览主屏幕',exact=True).click()
                    video=desktop.locator('.computer-steps video')
                    expect(video).to_be_visible(timeout=9000)
                    video.evaluate('v=>window.track=v.srcObject.getVideoTracks()[0]')
                    wait_for(lambda:video.evaluate('v=>v.getVideoPlaybackQuality().totalVideoFrames')>2)
                    print('Local video playing',flush=True)
                    focus()
                for outcome in ['clicked','typed','tab']:
                    wait_for(lambda:outcome in result.read_text().splitlines(),30)
                    print(outcome,flush=True)
                expect(desktop.locator('.run-completed')).to_be_visible(timeout=30000)
                if 'video' in sys.argv or 'all' in sys.argv:
                    wait_for(lambda:desktop.evaluate("() => window.track.readyState==='ended'"))
                    print('Video track ended',flush=True)
            else:
                if mode=='drag':
                    wait_for(lambda:'dragging' in result.read_text(),30)
                    shortcut(7)
                    wait_for(lambda:'interrupted' in result.read_text())
                    assert 'finished' not in result.read_text()
                elif mode=='panic':shortcut(7)
                else:
                    desktop.get_by_text('我来接管',exact=True).click()
                wait_for(lambda:not list(root.glob('control-*')))
                stopped=result.read_text()
                expect(desktop.locator('.run-cancelled').last).to_be_visible()
                expect(card).to_have_count(0)
                if mode=='drag':
                    print('Drag interrupted and mouse released',flush=True)
                else:
                    desktop.wait_for_timeout(700)
                    assert result.read_text()==stopped
                    print(mode,'no further input after release',flush=True)
            wait_for(lambda:not list(root.glob('control-*')))
    except Exception:
        text=desktop.locator('body').inner_text()
        print('Active target:',(root/'active').exists(),'Actions:',desktop.locator('.computer-actions').count(),
              'Errors:',re.findall(r'\b(?:DEVICE|TOOL|MODEL|RUNTIME)_[A-Z_]+',text),
              'Completed:',desktop.locator('.run-completed').count(),flush=True)
        raise
    finally:
        target.terminate()
        target.wait(timeout=5)

app=Path('dist/mac-'+platform.machine()+'/YukiiBuddy.app').resolve()
binary=app/'Contents/MacOS/YukiiBuddy'
env={k:v for k,v in os.environ.items() if k in ['HOME','USER','PATH','TMPDIR','LANG']}
fixture_env=env.copy()
env['DEEPSEEK_API_KEY']=os.environ.pop('DEEPSEEK_API_KEY') if len(sys.argv)>1 else 'offline-test'
with tempfile.TemporaryDirectory() as temp, sync_playwright() as p:
    log=Path(temp)/'start.log'
    with log.open('w') as out:
        proc=subprocess.Popen([binary,'--user-data-dir='+temp,'--remote-debugging-port=0'],env=env,stdout=out,stderr=out)
    try:
        for _ in range(160):
            match=re.search(r'DevTools listening on (ws://127.0.0.1:\d+/\S+)',log.read_text())
            if match or proc.poll() is not None:
                break
            time.sleep(.1)
        assert match,'test desktop did not start'
        client=p.chromium.connect_over_cdp(match[1])
        desktop=client.contexts[0].pages[0]
        desktop.wait_for_url(re.compile(r"[?&]session="),timeout=15000)
        desktop.locator("#prompt").wait_for()
        permissions=desktop.evaluate("window.buddyDesktop.computer('permissions')")
        print(permissions,flush=True)
        if len(sys.argv)>1:exercise(desktop,Path(temp))
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)
