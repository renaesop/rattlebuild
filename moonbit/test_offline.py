"""Check an offline artifact from file:// and compare its downloads with Node."""
from pathlib import Path
import json
import os
import subprocess
import sys
from zip_check import check_archive
from playwright.sync_api import sync_playwright, expect

url = Path(sys.argv[1]).resolve().as_uri()
dest = Path(sys.argv[2])
dest.mkdir(parents=True, exist_ok=True)
summary = []
with sync_playwright() as api:
    browser = api.chromium.launch(executable_path=os.environ.get("CHROME_BIN"))
    try:
        for width in [320,390,1280]:
            tab = browser.new_page(viewport={"width":width, "height":910})
            tab.context.set_offline(True)
            errors = []
            seen = []
            tab.on("request", lambda req: seen.append(req.url.split(":")[0]))
            tab.on("pageerror", lambda err: errors.append(str(err)[:180]))
            tab.on("console", lambda msg: errors.append(msg.text[:160]) if msg.type=="error" else None)
            tab.goto(url)
            if errors:
                raise AssertionError(errors)
            select = tab.select_option
            def fits():
                assert tab.evaluate("document.documentElement.scrollWidth <= innerWidth")
            def verify(label):
                with tab.expect_download() as got:
                    tab.click("#save")
                data = json.loads(Path(got.value.path()).read_bytes())
                src = tab.locator("#deps").text_content()
                files = dict(piece.split("\n",1) for piece in src.split("\n\n") if piece)
                request = {"entry":[r["root"] for r in data["routes"]], "files":files}
                if label.startswith("jsx"):
                    mode=tab.locator("#mode").input_value()
                    if mode=="host":
                        request.update(imports={"@/labels":"labels.js"},jsx="automatic",
                                       external=["react","react/jsx-runtime"])
                    else:
                        request.update(imports=json.loads(Path("card.json").read_text())["imports"],jsx=mode)
                code = "import {build} from './build.mjs'; console.log(JSON.stringify(await build(JSON.parse(process.argv[1]))))"
                reference = json.loads(subprocess.check_output(["node","--input-type=module","-e",code,json.dumps(request)]))
                assert data == reference
                demo=label in ("initial","store","jsx-auto")
                archive=check_archive(tab,data,demo)
                if width==1280 and demo:
                    (dest/(label+".zip")).write_bytes(archive)
                if label=="initial":
                    assert archive==check_archive(tab,data,demo)
                if width==1280:
                    (dest/(label+".json")).write_text(json.dumps(data,indent=2)+"\n")
            status = tab.locator("#status")
            expect(status).to_contain_text("已生成 3")
            fits()
            verify("initial")
            select("#file","app/receipt.ts")
            expect(tab.locator("#target")).to_have_value("app/receipt.ts")
            select("#file","app/unused.js")
            for rebuild in (False, True):
                if rebuild:
                    tab.click("#run")
                    expect(status).to_contain_text("已生成 3")
                expect(tab.locator("#target")).to_have_value("")
                expect(tab.locator("#out")).to_have_text("该文件未引用，本次没有生成对应模块。")
                expect(tab.locator("#save")).to_be_enabled()
            select("#target","lib/money.ts")
            expect(tab.locator("#out")).to_contain_text("function total")
            select("#file","app/main.ts")
            expect(tab.locator("#out")).to_contain_text("export const due")
            fits()
            tab.click("#multi")
            expect(status).to_contain_text("已生成 6")
            expect(tab.locator("#tree")).to_contain_text("store.js ⇢ card.js ⇢ receipt.js")
            expect(tab.locator("#tree")).to_contain_text("按需 · 第 2 层")
            fits()
            tab.screenshot(path=str(dest/("multi-"+str(width)+".png")),full_page=True)
            verify("store")
            select("#page","admin.js")
            expect(tab.locator("#tree")).to_contain_text("admin.js → card.js → price.ts")
            expect(tab.locator("#tree")).not_to_contain_text("guide.js")
            expect(tab.locator("#tree")).not_to_contain_text("第 2 层")
            select("#file","price.ts")
            tab.fill("#edit","export const amount: number = 83")
            expect(tab.locator("#save")).to_be_disabled()
            expect(tab.locator("#archive")).to_be_disabled()
            tab.press("#edit","Control+Enter")
            expect(status).to_contain_text("已生成 6")
            expect(tab.locator("#out")).to_contain_text("83")
            verify("updated")
            tab.click("#jsx")
            expect(tab.locator("#out")).to_contain_text('jsxs("section"')
            expect(tab.locator("#tree")).to_contain_text("Status.jsx → ui/tree.js")
            fits()
            verify("jsx-auto")
            select("#mode","host")
            expect(tab.locator("#out")).to_contain_text('from "react/jsx-runtime"')
            expect(status).to_contain_text("由宿主提供 react/jsx-runtime")
            expect(tab.locator("#tree")).not_to_contain_text("ui/tree.js")
            expect(tab.locator("#map")).to_contain_text("ui/tree.js")
            verify("jsx-host")
            fits()
            tab.screenshot(path=str(dest/("react-"+str(width)+".png")),full_page=True)
            select("#mode","classic")
            expect(tab.locator("#out")).to_contain_text("React.createElement")
            verify("jsx-classic")
            tab.fill("#edit","globalThis.unsafeEvalProbe = 1; export const App = <span>Hello</span>")
            tab.click("#run")
            expect(tab.locator("#out")).to_contain_text("React.createElement")
            assert tab.evaluate("typeof globalThis.unsafeEvalProbe") == "undefined"
            tab.fill("#edit","import './Draft.jsx'")
            tab.click("#run")
            expect(status).to_contain_text("构建失败")
            expect(tab.locator("#archive")).to_be_disabled()
            expect(tab.locator("#out")).to_contain_text("Draft.jsx:2:")
            tab.click("#restore")
            expect(status).to_contain_text("已生成 3")
            expect(tab.locator("#out")).to_contain_text('jsxs("section"')
            expect(tab.locator("#mode")).to_have_value("automatic")
            tab.click("#multi")
            expect(status).to_contain_text("已生成 6")
            select("#file","price.ts")
            expect(tab.locator("#out")).to_contain_text("83")
            tab.click("#restore")
            expect(status).to_contain_text("已生成 6")
            select("#file","price.ts")
            expect(tab.locator("#out")).to_contain_text("42")
            fits()
            assert not errors and seen==["file"],(errors,seen)
            summary.append({"width":width,"localPage":True,"remoteRequests":0,"nodeMatches":6,
                            "draftRecovery":True,"editedDependency":True,"executedInput":False})
            tab.close()
    finally:
        browser.close()
(dest/"offline.json").write_text(json.dumps(summary,indent=2)+"\n")
print(summary)
