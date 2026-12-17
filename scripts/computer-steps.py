"""Simulated Electron binding. Never access screen or system input."""
import json
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright, expect

fusion = sys.argv[3:4] == ['fusion']
live = fusion or sys.argv[3:4] == ['live']
vision = live or sys.argv[3:4] == ['vision']
def arm(sid, command):
    Path(sys.argv[2]).write_text(json.dumps(dict(sid=sid, command=command,observe=not vision or fusion,visionId='visual-test' if vision else None,pid=42,bundle='test.editor',width=1080,height=660,expires=9999999999999)))
    return True

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True)
    a,b=[browser.new_page() for _ in range(2)]
    if live:
        # Synthetic test window only. No desktop capture or real mouse events.
        for done, name in enumerate(['before.jpg', 'after.jpg', 'option.jpg']):
            image = a.evaluate("""done => {
                const canvas = document.createElement('canvas');
                canvas.width = 800; canvas.height = 400;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = 'white'; ctx.fillRect(0,0,800,400);
                if (done === 2) {
                    ctx.strokeStyle = '#333'; ctx.lineWidth = 4; ctx.strokeRect(160,160,80,80);
                    ctx.fillStyle = 'black'; ctx.font = '42px sans-serif'; ctx.fillText('启用预览',260,218);
                } else if (done) {
                    ctx.fillStyle = 'black'; ctx.font = 'bold 76px sans-serif';
                    ctx.fillText('85491', 280, 240);
                } else {
                    ctx.fillStyle = '#1262ed'; ctx.beginPath();
                    ctx.arc(600,100,64,0,2*Math.PI); ctx.fill();
                }
                return canvas.toDataURL('image/jpeg').split(',')[1];
            }""", done)
            Path(sys.argv[2]).with_name(name).write_text(image)
    a.expose_function('arm',arm)
    a.add_init_script("""window.buddyDesktop={
      onDictation:callback=>{window.partial=callback;return ()=>{window.partial=null}},
      computer:async(action,sid,cmd)=>{
        if(action==='dictate'){
            window.partial({id:cmd,text:'草稿'});
            window.partial({id:cmd,text:'测试口述内容'});
            return true;
        }
        if(action==='arm')return window.arm(sid,cmd);
        return action==='preview';
    }};
    navigator.mediaDevices.getDisplayMedia=async()=>{
        const canvas=document.createElement('canvas');canvas.width=640;canvas.height=360;
        const ctx=canvas.getContext('2d');ctx.fillStyle='green';ctx.fillRect(0,0,640,360);
        const stream=canvas.captureStream(10);window.track=stream.getVideoTracks()[0];
        return stream;
    }""")
    for page in [a,b]:
        page.goto(sys.argv[1])
        expect(page.locator('#connection')).to_have_text('实时同步')
        page.evaluate("""async ()=>{
            const {readSessionEvents}=await import('/session-stream.js');
            const sid=new URL(location.href).searchParams.get('session');
            const res=await fetch('/api/sessions/'+sid+'/events');
            window.events=[];
            window.done=(async()=>{for await(const e of readSessionEvents(res.body)){
                window.events.push(e);
                if(e.event.payload.type==='run.status'&&e.event.payload.status==='completed')return true;
            }})();
        }""")
    prompt = '/computer 点击无文字按钮，再查看状态码' if vision else '/computer 请用 computer 工具先 inspect 查找标题输入框，在识别出的中心坐标左键单击一次，再用 type 输入 YUKII731，不要按回车。再次 inspect 查看更新后的状态码，最后只回复状态码数字。'
    if live:
        prompt = '/computer 点击蓝色圆形按钮一次，核对新画面并只回答出现的状态码数字。'
    if fusion:
        prompt = '/computer 请启用预览，点击随后出现的蓝色圆形按钮一次，只回答最终状态码数字。'
    if sys.argv[3:4] == ['ax']:
        prompt = prompt.replace('在识别出的中心坐标左键单击一次','使用识别到的控件编号点击一次')
    a.get_by_role('button',name='听写电脑指令').click()
    expect(a.get_by_text('测试口述内容')).to_be_visible()
    a.get_by_role('button',name='取消听写').click()
    expect(a.locator('#prompt')).to_be_empty()
    a.get_by_role('button',name='听写电脑指令').click()
    a.get_by_role('button',name='放入草稿').click()
    expect(a.locator('#prompt')).to_have_text('/computer 测试口述内容')
    a.locator('#prompt').fill(prompt)
    a.locator('.send').click()
    a.get_by_text('预览主屏幕').click(timeout=45000)
    expect(a.locator('.computer-steps video')).to_be_visible()
    expect(b.locator('.computer-steps video')).to_have_count(0)
    for page in [a,b]:
        expect(page.locator('.run-completed')).to_be_visible(timeout=60000)
        expect(page.locator('.computer-actions')).to_contain_text('点击' if vision else '输入文字')
        expect(page.locator('.computer-steps video')).to_have_count(0)
    assert a.evaluate("window.track.readyState==='ended'")
    assert all(page.evaluate("window.done") for page in [a,b])
    assert a.evaluate("window.events")==b.evaluate("window.events")
    print('Identical SSE events:',a.evaluate("window.events.length"))
    b.reload()
    expect(b.locator('.run-completed')).to_be_visible()
    assert a.locator('.computer-actions').inner_text()==b.locator('.computer-actions').inner_text()
    assert a.locator('.reply-text').all_inner_texts()==b.locator('.reply-text').all_inner_texts()
    assert '85491' in ''.join(b.locator('.reply-text').all_inner_texts())
    if sys.argv[3:4] == ['ax']:
        for page in [a,b]:
            steps = page.locator('.computer-actions').inner_text()
            assert '目标已变化，请重新观察' in steps and '已聚焦' in steps and '识别到 1 个控件' in steps
    browser.close()
