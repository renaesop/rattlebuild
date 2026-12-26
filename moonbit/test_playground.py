import json, os,threading
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
from serve import Handler, ThreadingHTTPServer
results=[]
with ThreadingHTTPServer(('127.0.0.1',0),Handler)as s,sync_playwright()as pw:
    threading.Thread(target=s.serve_forever,daemon=True).start()
    url='http://127.0.0.1:'+str(s.server_port)+'/'
    b=pw.chromium.launch(executable_path=os.environ.get('CHROME_BIN'))
    try:
        for w in [390,1280]:
            tab=b.new_page(viewport={'width':w,'height':920})
            errors=[];net=[]
            tab.on('request',lambda req:net.append((req.method,req.url)))
            tab.on('pageerror',lambda e:errors.append(str(e)))
            tab.goto(url)
            out=tab.locator('#out');status=tab.locator('#status')
            expect(status).to_contain_text('已生成 3')
            expect(out).to_contain_text('import("./m2.mjs")')
            assert tab.evaluate('document.documentElement.scrollWidth<=innerWidth')
            tab.screenshot(path=f'playground-{w}.png',full_page=True)
            assert all(verb=='GET' and u.startswith(url)for verb,u in net)
            requests=len(net)
            tab.context.set_offline(True)
            tab.click('#jsx');tab.click('#run')
            expect(out).to_contain_text('jsxs("section"')
            expect(out).to_contain_text('className: "card"')
            expect(status).to_contain_text('已生成 3')
            expect(tab.locator('#tree')).to_contain_text('Status.jsx → ui/tree.js')
            assert tab.evaluate('document.documentElement.scrollWidth<=innerWidth')
            tab.screenshot(path=f'jsx-{w}.png',full_page=True)
            expect(status).to_contain_text('跳过 1 个未引用文件')
            tab.select_option('#mode','classic')
            expect(out).to_contain_text('React.createElement("section"')
            expect(status).to_contain_text('已生成 2')
            tab.fill('#edit',"import './Draft.jsx'")
            tab.click('#run')
            expect(status).to_contain_text('构建失败')
            expect(out).to_contain_text('Draft.jsx:2:')
            tab.fill('#edit','export const Card = <div>');tab.click('#run')
            expect(status).to_contain_text('构建失败')
            expect(out).to_contain_text('Status.jsx:1:')
            tab.fill('#edit','globalThis.RattleProbe = 89; export const title = <b>OK</b>')
            tab.click('#run');expect(out).to_contain_text('React.createElement')
            assert tab.evaluate('typeof globalThis.RattleProbe')=='undefined'
            tab.click('#ts');tab.click('#run');expect(status).to_contain_text('已生成 3')
            assert not errors and len(net)==requests,(errors,net)
            results.append(dict(width=w,initialGET=requests,offlineRequests=len(net)-requests,jsx=True,unusedDraftSkipped=True,linkedDraftLocated=True,malformedLocated=True,codeExecuted=False,recovered=True))
            tab.close()
    finally:
        b.close();s.shutdown()
Path('browser.json').write_text(json.dumps(results,indent=2)+'\n');print(results)
