"""アプリのアイコン（icons/*.png）を作る。使い方：python tools/make_icons.py
四季の四弁花を春の色で描き、Edge で撮って切り抜く。"""
import os
import sys
import tempfile
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).parent))
from edge_util import screenshot  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
HTML = r"""<!DOCTYPE html><html><body style="margin:0;background:#000"><canvas id="c" width="512" height="512"></canvas>
<script>
const size = 512, cx = 256, cy = 256, ctx = document.getElementById("c").getContext("2d");
const bg = ctx.createLinearGradient(0, 0, size, size);
bg.addColorStop(0, "#be123c"); bg.addColorStop(0.52, "#e11d48"); bg.addColorStop(1, "#fda4af");
ctx.fillStyle = bg; ctx.fillRect(0, 0, size, size);
const glow = ctx.createRadialGradient(size * 0.24, size * 0.2, 20, size * 0.28, size * 0.28, size * 0.78);
glow.addColorStop(0, "rgba(255,255,255,0.34)"); glow.addColorStop(0.55, "rgba(255,255,255,0.06)"); glow.addColorStop(1, "rgba(0,0,0,0.08)");
ctx.fillStyle = glow; ctx.fillRect(0, 0, size, size);
ctx.strokeStyle = "rgba(255,255,255,0.24)"; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(cx, cy, 202, 0, Math.PI * 2); ctx.stroke();
ctx.strokeStyle = "rgba(255,255,255,0.12)"; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(cx, cy, 184, 0, Math.PI * 2); ctx.stroke();
function petal(a, inner, outer, hw, fill) {
  ctx.save(); ctx.translate(cx, cy); ctx.rotate(a); ctx.beginPath(); ctx.moveTo(0, -outer);
  ctx.bezierCurveTo(hw, -(outer - (outer - inner) * 0.34), hw, -(inner + (outer - inner) * 0.22), 0, -inner);
  ctx.bezierCurveTo(-hw, -(inner + (outer - inner) * 0.22), -hw, -(outer - (outer - inner) * 0.34), 0, -outer);
  ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); ctx.restore();
}
for (let i = 0; i < 4; i++) petal(Math.PI / 4 + i * Math.PI / 2, 24, 138, 36, "rgba(255,255,255,0.26)");
ctx.save(); ctx.shadowColor = "rgba(15,23,42,0.16)"; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
for (let i = 0; i < 4; i++) petal(i * Math.PI / 2, 18, 166, 48, `rgba(255,255,255,${i % 2 === 0 ? 0.98 : 0.9})`);
ctx.restore();
ctx.fillStyle = "rgba(255,255,255,0.32)"; ctx.beginPath(); ctx.arc(cx, cy, 32, 0, Math.PI * 2); ctx.fill();
ctx.fillStyle = "#ffffff"; ctx.beginPath(); ctx.arc(cx, cy, 18, 0, Math.PI * 2); ctx.fill();
</script></body></html>"""

with tempfile.TemporaryDirectory() as tmp:
    page = Path(tmp) / "icon.html"
    page.write_text(HTML, encoding="utf-8")
    shot = Path(tmp) / "shot.png"
    screenshot(page.as_uri(), shot, 600, 600, budget_ms=1500)
    img = Image.open(shot).convert("RGB").crop((0, 0, 512, 512))

out = ROOT / "icons"
out.mkdir(exist_ok=True)
img.save(out / "icon-512.png", optimize=True)
img.resize((192, 192), Image.LANCZOS).save(out / "icon-192.png", optimize=True)
img.resize((180, 180), Image.LANCZOS).save(out / "apple-touch-icon.png", optimize=True)
print("icons:", sorted(os.listdir(out)))
