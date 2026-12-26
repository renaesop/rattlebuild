"""Make a portable, network-free HTML review copy from this project's own files.

Run after npm ci and moon build --target js --release in a trusted checkout.
The adapter is deliberately limited to the pinned distribution layouts.
It does not load, transform, or execute code from the editor.
"""
from base64 import b64encode
from hashlib import sha256
from html import escape
import os
from pathlib import Path
import re
import sys


def read(p):
    return Path(p).read_text(encoding="utf-8")


def b64(data):
    return b64encode(data).decode("ascii")


def pack():
    upstream = Path(os.environ.get("RATTLEBUILD", ".."))
    core = Path(os.environ["MOON_HOME"]) / "lib/core"
    lexer_dir = Path("node_modules/es-module-lexer")
    licenses = [(p.as_posix(), read(upstream / p)) for p in [Path("LICENSE"), Path("NOTICE")]]
    licenses += [(p.relative_to(upstream).as_posix(), read(p))
                 for p in sorted((upstream / "licenses").rglob("*")) if p.is_file()]
    licenses += [("es-module-lexer | MIT", read(lexer_dir / "LICENSE")),
                 ("MoonBit core | LICENSE", read(core / "LICENSE")),
                 ("MoonBit core | NOTICE", read(core / "NOTICE"))]
    if len(licenses) < 8:
        raise RuntimeError("Missing upstream notices")
    notices = "Rattlebuild | Offline edition. The WebAssembly loader reads embedded bytes. Module adapters and interface developed with OpenAI Codex.\n\n"
    notices += "\n\n".join(k + "\n\n" + v for k, v in licenses)
    details = "<details><summary>来源与许可</summary><pre>" + escape(notices) + "</pre></details>"
    wasm = b64((upstream / "dist/rattlebuild.wasm").read_bytes())
    host = read(upstream / "index.mjs")
    # Older distributions export declarations and have no browser preload
    # API. Newer distributions provide initialize() and a final export list.
    # Use the API when it exists. Do not rewrite their internal compiler.
    preload = ""
    if "async function load()" in host and "function compile()" in host:
        load = "async function load(){ return WebAssembly.compile(Uint8Array.from(atob('" + wasm + "'), c=>c.charCodeAt(0))) }\n"
        host = host[:host.index("async function load()")] + load + host[host.index("function compile()"):]
        host = re.sub(r"^export default projectAPI$", "", host, flags=re.M)
        host = re.sub(r"^export ", "", host, flags=re.M)
    elif "function compilerFor(moduleURL)" in host and "function initialize(options)" in host:
        exports = re.search(r"^export \{([^{}]*)\}\s*\Z", host, re.M)
        if not exports or not all(re.search(r"\b" + k + r"\b", exports[1]) for k in ["initialize", "transform"]):
            raise ValueError("Expected the browser compiler API")
        host = host[:exports.start()]
        preload = ("await initialize({worker:false,wasmModule:await WebAssembly.compile("
                   "Uint8Array.from(atob('" + wasm + "'), c=>c.charCodeAt(0)))})")
    else:
        raise ValueError("Unknown compiler distribution")
    lexer = read(lexer_dir / "dist/lexer.asm.js").replace("export function parse(", "function parse(").replace("export const init=", "const init=")
    moon = read("_build/js/release/build/rattlebuild-moon.js")
    name = re.search(r"^export \{ ([\w$]+) as newSession, [\w$]+ as link \}\s*$", moon, re.M)
    if not name:
        raise ValueError("Unexpected MoonBit export shape")
    front = read("frontend.mjs").replace("export function compiler(", "function compiler(")
    ui = read("playground.mjs")
    ui = ui[ui.index("await init()"):]
    for sample in ["example.json", "card.json"]:
        marker = "await (await fetch('./" + sample + "')).json()"
        if ui.count(marker) != 1:
            raise ValueError("Missing sample " + sample)
        ui = ui.replace(marker, read(sample).strip())
    code = "\n".join((
        "const {parse,init}=(()=>{\n" + lexer + "\nreturn {parse,init}})()",
        "const transform=await (async()=>{\n" + host + "\n" + preload + "\nreturn transform})()",
        "const newSession=(()=>{\n" + moon[:name.start()] + "\nreturn " + name.group(1) + "})()",
        front, ui,
    )).replace("\r\n","\n")
    if "</script" in code.lower() or "fetch('./example.json')" in code:
        raise ValueError("Offline wrapper cannot embed this build")
    page = read("playground.html")
    token = b64(sha256(code.encode()).digest())
    page = page.replace("default-src 'self'; script-src 'self'", "default-src 'none'; connect-src 'none'; script-src 'sha256-" + token + "'")
    page = page.replace("<!-- notices -->", details)
    return page.replace('<script type="module" src="./playground.mjs"></script>',
                        '<script type="module">' + code + "</script>")


if __name__ == "__main__":
    with Path(sys.argv[1]).open("x", encoding="utf-8", newline="\n") as out:
        out.write(pack())
