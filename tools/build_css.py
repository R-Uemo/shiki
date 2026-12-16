"""css/tailwind.css を作り直す。使い方：python tools/build_css.py
index.html と js/app.js に出てくるクラス名を集め、Tailwind（CDN 版 3.4）を Edge で一度だけ動かして、
出てきた CSS をファイルに書き出す。画面やクラス名を変えたら実行し直す。"""
import html
import re
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from edge_util import dump_dom  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
TOKEN = re.compile(r"^[a-z!\-][a-z0-9:\-\[\]/.%#()_!]*$")


def class_tokens():
    tokens = set()
    page = (ROOT / "index.html").read_text(encoding="utf-8")
    for val in re.findall(r'class="([^"]*)"', page):
        tokens.update(val.split())
    js = (ROOT / "js" / "app.js").read_text(encoding="utf-8")
    # JS は文字列の入れ子があるので、区切りになる文字で全部切って候補にする（多めに拾っても害はない）
    tokens.update(re.split(r"[\s\"'`{}?;,=+<>$]+", js))
    return sorted(t for t in tokens if TOKEN.match(t) and re.search(r"[a-z]", t))


def main():
    tokens = class_tokens()
    probe = f"""<!DOCTYPE html><html><head><script src="https://cdn.tailwindcss.com/3.4.17"></script></head>
<body><div class="{html.escape(' '.join(tokens))}"></div></body></html>"""
    with tempfile.TemporaryDirectory() as tmp:
        page = Path(tmp) / "probe.html"
        page.write_text(probe, encoding="utf-8")
        dom = dump_dom(page.as_uri(), budget_ms=8000)
    styles = re.findall(r"<style[^>]*>(.*?)</style>", dom, re.S)
    css = max(styles, key=len) if styles else ""
    if "tailwindcss" not in css or len(css) < 5000:
        sys.exit("Tailwind の CSS を取り出せませんでした（ネットにつながっているか確認）")
    css = html.unescape(css).strip()
    header = "/* このファイルは tools/build_css.py が作る（Tailwind CSS v3.4.17 の結果）。手で直さない。 */\n"
    (ROOT / "css" / "tailwind.css").write_text(header + css + "\n", encoding="utf-8", newline="\n")
    print(f"tokens={len(tokens)} css={len(css)} bytes")


if __name__ == "__main__":
    main()
