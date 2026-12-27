"""Run from this directory with a Rattlebuild checkout at ../ or RATTLEBUILD set."""
from pathlib import Path
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

root=Path(__file__).resolve().parent
up=Path(os.getenv('RATTLEBUILD',root.parent))
files={'/'+n:root/n for n in ['playground.html','playground.mjs','example.json','card.json','frontend.mjs','linked-zip.mjs','node_modules/es-module-lexer/dist/lexer.asm.js','_build/js/release/build/rattlebuild-moon.js']}
files.update({'/rattle/index.mjs':up/'index.mjs','/rattle/dist/rattlebuild.wasm':up/'dist/rattlebuild.wasm','/':root/'playground.html'})
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        target=files.get(urlsplit(self.path).path)
        if not target or not target.is_file():
            return self.send_error(404)
        raw=target.read_bytes()
        self.send_response(200)
        self.send_header('Content-Type',{'.html':'text/html; charset=utf-8','.wasm':'application/wasm','.json':'application/json'}.get(target.suffix,'text/javascript; charset=utf-8'))
        self.send_header('Content-Length',str(len(raw)))
        self.send_header('Cache-Control','no-store')
        self.end_headers()
        self.wfile.write(raw)
if __name__=='__main__':
    with ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
        print('http://127.0.0.1:'+str(server.server_port)+'/',flush=True)
        server.serve_forever()
