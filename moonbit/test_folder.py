"""Select a disposable copy of the upstream playground, including a nested
tree. Export compiled JSON and compare it with Node. Never run editor input.
Usage: python3 test_folder.py editor.html /path/to/main/playground output
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from zip_check import check_archive
from playwright.sync_api import sync_playwright, expect


page, src, output = [Path(arg).resolve() for arg in sys.argv[1:]]
output.mkdir(exist_ok=True,parents=True)
url=page.as_uri()
evidence=[]

def read_build(p):
    expect(p.locator('#status')).to_contain_text('已生成',timeout=10000)
    with p.expect_download() as download:
        p.click('#save')
    data=json.loads(download.value.path().read_bytes())
    check_archive(p,data)
    return data

def expected(config):
    code="""import {build} from './build.mjs'
import {readFileSync} from 'node:fs'
console.log(JSON.stringify(await build(JSON.parse(readFileSync(0,'utf8')))))"""
    return json.loads(subprocess.check_output(['node','--input-type=module','-e',code],
                      input=json.dumps(config).encode()))

def choose(p,path):
    with p.expect_file_chooser() as fc:
        p.click('#open-folder')
    fc.value.set_files(str(path))

with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
    root=Path(tmp)/'project'
    root.mkdir()
    tracked=['main.jsx','Preview.jsx','Controls.jsx','Editor.jsx','templates.js','ui.css',
             'useBuild.js','compiler.js','runtime.js','example/trails.ts','example/App.tsx',
             'example/Landscape.tsx','example/styles.css','build.mjs','test.mjs']
    for name in tracked+['package.json']:
        (root/name).parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(src/name,root/name)
    for name in ['.hidden.js','.git/notes.js','node_modules/deep/file.js','dist/a.ts',
                 'build/m.js','vendor/App.tsx','example/package.json','data.txt']:
        (root/name).parent.mkdir(parents=True,exist_ok=True)
        (root/name).write_bytes(b'\xff'*270000)
    invalid=Path(tmp)/'invalid'
    invalid.mkdir()
    (invalid/'package.json').write_text('[')
    (invalid/'main.ts').write_text('1')
    nested=Path(tmp)/'other'
    nested.mkdir()
    for folder in ['a','b']:
        (nested/folder).mkdir()
        (nested/folder/'index.ts').write_text('export default "'+folder+'"')
    (nested/'main.js').write_text("import a from './a/index'; import b from './b/index'; globalThis.probeWasRun=1")
    config=dict(entry='main.jsx',files={k:(root/k).read_text() for k in tracked},
        packages=sorted(json.loads((root/'package.json').read_text())['dependencies']),
        jsx='automatic',external=['react','react/jsx-runtime','react-dom','react-dom/client'])
    base=expected(config)
    assert len(base['files'])==11 and len(base['external'])==15
    changed='export const Draft = <unfinished\n'
    edit=expected({**config,'files':{**config['files'],'example/App.tsx':changed}})
    assert [x['source'] for x,y in zip(base['files'],edit['files']) if x!=y]==['example/App.tsx?raw']
    browser=pw.chromium.launch(executable_path=os.environ.get('CHROME_BIN'))
    try:
        for width in (320,390,1280):
            p=browser.new_page(viewport={'width':width,'height':900})
            p.context.set_offline(True)
            errors=[]
            requests=[]
            p.on('pageerror',lambda err:errors.append(str(err)))
            p.on('request',lambda req:requests.append(req.url.split(':')[0]))
            p.goto(url)
            expect(p.locator('#status')).to_contain_text('已生成')
            choose(p,root)
            expect(p.locator('#local-root')).to_have_value('main.jsx')
            assert read_build(p)==base
            assert p.locator('#file option').count()==len(tracked)
            assert p.evaluate('document.documentElement.scrollWidth<=innerWidth')
            p.screenshot(path=str(output/f'folder-{width}.png'),full_page=True)
            p.select_option('#file','example/App.tsx')
            expect(p.locator('#target')).to_have_value('example/App.tsx?raw')
            p.fill('#edit',changed)
            p.click('#run')
            assert read_build(p)==edit
            p.select_option('#local-root','example/App.tsx')
            expect(p.locator('#status')).to_have_text('构建失败')
            expect(p.locator('#save')).to_be_disabled()
            p.select_option('#local-root','main.jsx')
            assert read_build(p)==edit
            p.click('#restore')
            assert read_build(p)==base
            choose(p,invalid)
            expect(p.locator('#local-error')).to_contain_text('package.json')
            assert read_build(p)==base
            choose(p,nested)
            expect(p.locator('#local-root')).to_have_value('main.js')
            assert sorted(f['source'] for f in read_build(p)['files'])==['a/index.ts','b/index.ts','main.js']
            assert not p.evaluate('Boolean(globalThis.probeWasRun)')
            assert not errors and set(requests)=={'file'},(errors,requests)
            evidence.append(dict(width=width,modules=11,host=15,matchedNode=5,
                        sameBasename=True,badFolderPreserved=True,invalidDraftAsText=True,
                        recovered=True,sourceExecuted=False,remoteRequests=0))
            p.close()
    finally:
        browser.close()
(output/'folder.json').write_text(json.dumps(evidence,indent=2)+'\n')
print(evidence)
