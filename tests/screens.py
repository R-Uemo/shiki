"""スマホの幅（390×844）で画面を撮る。使い方：python tests/screens.py <出力フォルダ>
見本の品物を入れた状態で、入力・詳しく・リスト・編集・設定・管理 の 6 枚を撮る。"""
import functools
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from edge_util import screenshot  # noqa: E402

W, H = 390, 844
VIEWS = ["input", "details", "list", "edit", "settings", "admin"]

WRAPPER = """<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="margin:0;background:#fff">
<iframe id="f" style="border:0;width:%dpx;height:%dpx;display:block"></iframe>
<script>
const view = new URLSearchParams(location.search).get("view");
const now = Date.now(), iso = (m) => new Date(now - m * 60000).toISOString();
const ymd = (d) => { const t = new Date(); t.setDate(t.getDate() + d); return t.toISOString().slice(0, 10); };
const mk = (id, text, quantity, note, dueDate, author, completed, mins) =>
  ({ id, text, quantity, note, dueDate, author, completed, createdAt: iso(mins), updatedAt: iso(mins), synced: true });
localStorage.setItem("shiki_config_v2", JSON.stringify({ gasUrl: "", sheetUrl: "", authors: ["ママ", "パパ"], theme: "auto", motion: true, selectedAuthorIdx: 0 }));
localStorage.setItem("shiki_items_v2", JSON.stringify([
  mk("1", "牛乳", "2", "", ymd(0), "ママ", false, 10),
  mk("2", "たまご", "1", "10個入り・Mサイズ", ymd(1), "パパ", false, 30),
  mk("3", "トイレットペーパー", "", "ダブル・12ロール", ymd(4), "ママ", false, 90),
  mk("4", "洗濯用洗剤", "1", "詰め替え用", "", "パパ", false, 200),
  mk("5", "食パン", "1", "6枚切り", ymd(0), "ママ", true, 300)
]));
const f = document.getElementById("f");
f.onload = () => {
  const w = f.contentWindow;
  const ready = () => w.eval("typeof initialized !== 'undefined' && initialized && state.items.length > 0") && w.document.getElementById("recent-list-container").children.length > 1;
  const go = () => { if (!ready()) return setTimeout(go, 50); act(w); };
  go();
};
const act = (w) => {
  if (view === "details") { w.setDetailsOpen(true); w.setQty("qty-input", 2); w.eval('state.selectedDueMode = "tomorrow"'); w.updateDueButtonsUI(); }
  if (view === "list" || view === "edit") w.switchTab("list");
  if (view === "edit") w.openEditItemModal("2");
  if (view === "settings") w.openSettingsModal();
  if (view === "admin") w.openAdminModal();
  setTimeout(() => { if (w.document.activeElement) w.document.activeElement.blur(); }, 100);
};
f.src = "/index.html";
</script></body></html>""" % (W, H)


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    out = Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "tests" / "_screens")
    out.mkdir(parents=True, exist_ok=True)
    (ROOT / "tests" / "_shot.html").write_text(WRAPPER, encoding="utf-8")
    server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(QuietHandler, directory=str(ROOT)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        for v in VIEWS:
            png = out / f"{v}.png"
            screenshot(f"http://127.0.0.1:{server.server_address[1]}/tests/_shot.html?view={v}", png, 600, H + 20, budget_ms=3000)
            Image.open(png).crop((0, 0, W, H)).save(png)
            print(png)
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
