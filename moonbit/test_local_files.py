"""Drive the local file chooser with public fixtures. Never execute editor inputs."""
from pathlib import Path
import json
import os
import subprocess
import sys
from zip_check import check_archive
from playwright.sync_api import sync_playwright, expect

page = Path(sys.argv[1]).resolve().as_uri()
out = Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
fixture = Path(sys.argv[3]) if len(sys.argv) > 3 else None
if fixture:
    files = {n: (fixture/n).read_text() for n in ('App.tsx', 'styles.css', 'Landscape.tsx', 'trails.ts')}
else:
    files = {"App.tsx": "import './styles.css'; import {n} from './data'; export default ()=><p>{n}</p>",
             "styles.css": "p { color: coral }", "data.ts": "export const n: number=7"}
# Opening a malformed draft must not compile it until it's imported.
files['Draft.jsx'] = 'export const Draft= <'
names = [f for f in files if not f.endswith('.css')]
config = dict(entry="App.tsx",files=files,jsx="automatic",external=["react","react/jsx-runtime","react-dom","react-dom/client"])
def entry(name, data):
    return {"name": name,"buffer": data.encode() if isinstance(data,str) else data,"mimeType": "text/plain"}

def reference(c):
    src="import {build} from './build.mjs'; console.log(JSON.stringify(await build(JSON.parse(process.argv[1]))))"
    return json.loads(subprocess.check_output(["node","--input-type=module","-e",src,json.dumps(c)]))

proof=[]
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get("CHROME_BIN"))
    try:
        for width in (320,390,1280):
            p = browser.new_page(viewport=dict(width=width,height=900))
            p.context.set_offline(True)
            requests=[];errors=[]
            p.on('request',lambda r:requests.append(r.url.split(':')[0]))
            p.on('pageerror',lambda err:errors.append(str(err)))
            p.on('console',lambda msg:errors.append(msg.text[:100]) if msg.type=='error' else None)
            p.goto(page)
            state=p.locator('#status')
            expect(state).to_contain_text('已生成')
            def choose(batch):
                with p.expect_file_chooser() as event:
                    p.click('#open-local')
                event.value.set_files(batch)
            def check(label, c):
                expect(state).to_contain_text('已生成')
                assert p.evaluate("document.documentElement.scrollWidth<=innerWidth")
                with p.expect_download() as download:
                    p.click('#save')
                actual=json.loads(download.value.path().read_bytes())
                assert actual==reference(c)
                check_archive(p,actual)
                if width==1280:
                    (out/(label+'.json')).write_text(json.dumps(actual,ensure_ascii=False,indent=2))
                return actual
            choose([entry(k,v) for k,v in reversed(list(files.items()))])
            expect(p.locator('#local-root')).to_have_value('App.tsx')
            assert p.locator('#local-root option').count()==len(names)
            data=check('open',config)
            assert data['omitted']==['Draft.jsx']
            p.screenshot(path=str(out/f'local-{width}.png'),full_page=True)
            def all_sources(values):
                return '\n\n'.join(name+'\n'+values[name] for name in reversed(files))
            view=p.locator('#deps')
            assert view.text_content()==all_sources(files)
            p.select_option('#file','styles.css')
            # Watch the hidden overview. A single edit must not rewrite its siblings.
            view.evaluate('''el=>{
              window.editedSourceNodes=[]
              window.sourceWatch=new MutationObserver(records=>{
                for(const r of records)editedSourceNodes.push([r.type,r.target.data])
              })
              sourceWatch.observe(el,{childList:true,characterData:true,subtree:true})
            }''')
            css='p::before { content:"改动 🌿" }'
            p.fill('#edit',css)
            assert view.text_content()==all_sources({**files,'styles.css':css})
            assert p.evaluate('() => { sourceWatch.disconnect(); return editedSourceNodes }')==[['characterData',css]]
            p.locator('details:has(#deps) summary').click()
            assert view.is_visible() and view.text_content()==all_sources({**files,'styles.css':css})
            p.locator('details:has(#deps) summary').click()
            expect(p.locator('#save')).to_be_disabled()
            p.press('#edit','Control+Enter')
            updated={**config,'files':{**files,'styles.css':p.locator('#edit').input_value()}}
            changed=check('edit',updated)
            assert [b['source'] for a,b in zip(data['files'],changed['files']) if a!=b]==['styles.css']
            p.select_option('#local-root','Draft.jsx')
            expect(state).to_have_text('构建失败')
            expect(p.locator('#save')).to_be_disabled()
            p.select_option('#local-root',names[1])
            check('secondary',{**updated,'entry':names[1]})
            p.click('#ts');p.click('#local')
            expect(p.locator('#local-root')).to_have_value(names[1])
            expect(p.locator('#file')).to_have_value(names[1])
            expect(p.locator('#target')).to_have_value(names[1])
            p.click('#restore')
            assert check('reset',config)==data
            expect(p.locator('#file')).to_have_value('App.tsx')
            expect(p.locator('#target')).to_have_value('App.tsx')
            for bad,message in [
                ([entry('a.css','')],'脚本'),
                ([entry('a.js',''),entry('a.js','x')],'同名'),
                ([entry('a.js',b'\xff')],'decode'),
                ([entry('a.js',b'A'*262145)],'256 KiB'),
                ([entry('a.txt','')],'命名'),
            ]:
                choose(bad)
                expect(p.locator('#local-error')).to_contain_text(message,ignore_case=True)
                expect(p.locator('#save')).to_be_enabled()
            assert check('preserved',config)==data
            assert view.text_content()==all_sources(files)
            choose([entry('main.js','globalThis.editorInputExecuted=1')])
            expect(state).to_contain_text('已生成 1')
            assert not p.evaluate("Boolean(globalThis.editorInputExecuted)")
            assert set(requests)=={'file'} and not errors, (requests,errors)
            proof.append(dict(width=width,referenceMatches=5,rejectedSelections=5,failedDraftRecovered=True,
                              editedOnlyCSS=True,scriptExecuted=False,remoteRequests=0))
            p.close()
    finally:
        browser.close()
(out/'local-results.json').write_text(json.dumps(proof,indent=2))
print(proof)
