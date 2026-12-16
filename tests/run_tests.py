"""アプリとシート側のコードをまとめて確かめる。使い方：python tests/run_tests.py
手元でサーバーを立て、偽のスプレッドシート（tests/mock_gas.js）の上で tests/scenarios.js を Edge で動かす。"""
import functools
import json
import re
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from edge_util import dump_dom  # noqa: E402


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def build_test_page():
    page = (ROOT / "index.html").read_text(encoding="utf-8")
    page = page.replace('<script src="js/app.js"></script>',
                        '<script src="tests/mock_gas.js"></script>\n  <script src="js/app.js"></script>\n'
                        '  <script src="tests/scenarios.js"></script>')
    catcher = ("<script>window.addEventListener('error', function (e) { var p = document.createElement('pre');"
               " p.id = 'test-results'; p.textContent = JSON.stringify([{ name: 'JS のエラー', ok: false,"
               " detail: e.message + ' ' + e.filename + ':' + e.lineno }]); document.body.appendChild(p); });</script>")
    page = page.replace("<head>", '<head>\n  <base href="/">\n  ' + catcher, 1)
    out = ROOT / "tests" / "_run.html"
    out.write_text(page, encoding="utf-8")
    return out


def main():
    build_test_page()
    server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        dom = dump_dom(f"http://127.0.0.1:{server.server_address[1]}/tests/_run.html", budget_ms=60000)
    finally:
        server.shutdown()
    m = re.search(r'<pre id="test-results">(.*?)</pre>', dom, re.S)
    if not m:
        print("結果が出ませんでした")
        sys.exit(2)
    import html
    results = json.loads(html.unescape(m.group(1)))
    failed = [r for r in results if not r["ok"]]
    for r in results:
        if r["name"] == "DEBUG":
            print("DEBUG", r["detail"])
            continue
        print(("OK   " if r["ok"] else "NG   ") + r["name"] + ("" if r["ok"] else f"  … {r['detail'][:300]}"))
    print(f"\n{len(results) - len(failed)}/{len(results)} 件 OK")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
