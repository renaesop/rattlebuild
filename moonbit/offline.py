"""Make a portable, network-free HTML review copy from this project's own files.

Run after npm ci and moon build --target js --release, or use
--portable with the checked-in modules from a trusted checkout.
The adapter is deliberately limited to the pinned distribution layouts.
It does not load, transform, or execute code from the editor.
"""
import argparse
from base64 import b64encode
from hashlib import sha256
from html import escape
import json
import os
from pathlib import Path
import re


HERE = Path(__file__).resolve().parent


def read(p):
    return Path(p).read_text(encoding="utf-8")


def b64(data):
    return b64encode(data).decode("ascii")


def portable_modules():
    """Check the same inputs as portable-inputs.mjs before embedding the JS."""
    folder = HERE / "portable"
    manifest = json.loads(read(folder / "manifest.json"))
    inputs = [p for p in HERE.glob("*.mbt")
              if not p.name.endswith(("_test.mbt", "_wbtest.mbt"))]
    inputs.extend(HERE / f for f in ("moon.mod", "moon.pkg", "package-lock.json", "make-portable.mjs"))
    if {p.name: sha256(p.read_bytes()).hexdigest() for p in inputs} != manifest["inputs"]:
        raise ValueError("MoonBit sources changed. Run make-portable.mjs before packing.")
    modules = {}
    for name in ("lexer.mjs", "linker.mjs", "NOTICES.txt"):
        raw = (folder / name).read_bytes()
        if sha256(raw).hexdigest() != manifest["outputs"][name]:
            raise ValueError("Portable module hash mismatch: " + name)
        modules[name] = raw.decode("utf-8")
    return modules


def pack(portable=False):
    upstream = Path(os.environ.get("RATTLEBUILD", HERE.parent))
    licenses = [(p.as_posix(), read(upstream / p)) for p in [Path("LICENSE"), Path("NOTICE")]]
    licenses += [(p.relative_to(upstream).as_posix(), read(p))
                 for p in sorted((upstream / "licenses").rglob("*")) if p.is_file()]
    if len(licenses) < 5:
        raise RuntimeError("Missing upstream notices")
    if portable:
        modules = portable_modules()
        lexer, moon = modules["lexer.mjs"], modules["linker.mjs"]
        licenses.append(("Portable linker", modules["NOTICES.txt"]))
    else:
        if not os.getenv("MOON_HOME"):
            raise ValueError("Set MOON_HOME to use local builds or pass --portable.")
        core = Path(os.environ["MOON_HOME"]) / "lib/core"
        lexer_dir = HERE / "node_modules/es-module-lexer"
        lexer = read(lexer_dir / "dist/lexer.asm.js")
        moon = read(HERE / "_build/js/release/build/rattlebuild-moon.js")
        licenses += [("es-module-lexer | MIT", read(lexer_dir / "LICENSE")),
                     ("MoonBit core | LICENSE", read(core / "LICENSE")),
                     ("MoonBit core | NOTICE", read(core / "NOTICE"))]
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
    lexer = lexer.replace("export function parse(", "function parse(").replace("export const init=", "const init=")
    name = re.search(r"\bexport\s*\{\s*[\w$]+ as newSession,\s*([\w$]+) as newEditor,\s*[\w$]+ as link\s*\};?\s*\Z", moon)
    if not name:
        raise ValueError("Unexpected MoonBit export shape")
    front = read(HERE / "frontend.mjs").replace("export function compiler(", "function compiler(")
    archive = read(HERE / "linked-zip.mjs").replace("export function ", "function ")
    ui = read(HERE / "playground.mjs")
    ui = ui[ui.index("await init()"):]
    for sample in ["example.json", "card.json"]:
        marker = "await (await fetch('./" + sample + "')).json()"
        if ui.count(marker) != 1:
            raise ValueError("Missing sample " + sample)
        ui = ui.replace(marker, read(HERE / sample).strip())
    code = "\n".join((
        "const {parse,init}=(()=>{\n" + lexer + "\nreturn {parse,init}})()",
        "const transform=await (async()=>{\n" + host + "\n" + preload + "\nreturn transform})()",
        "const newEditor=(()=>{\n" + moon[:name.start()] + "\nreturn " + name.group(1) + "})()",
        front, archive, ui,
    )).replace("\r\n","\n")
    if "</script" in code.lower() or "fetch('./example.json')" in code:
        raise ValueError("Offline wrapper cannot embed this build")
    page = read(HERE / "playground.html")
    token = b64(sha256(code.encode()).digest())
    page = page.replace("default-src 'self'; script-src 'self'", "default-src 'none'; connect-src 'none'; script-src 'sha256-" + token + "'")
    page = page.replace("<!-- notices -->", details)
    return page.replace('<script type="module" src="./playground.mjs"></script>',
                        '<script type="module">' + code + "</script>")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--portable", action="store_true", help="Use the checked-in JS modules")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    page = pack(portable=args.portable)
    with args.output.open("x", encoding="utf-8", newline="\n") as out:
        out.write(page)
