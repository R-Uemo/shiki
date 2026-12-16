"""Edge（ヘッドレス）で HTML を撮る・DOM を取り出す小さな道具。tools/ と tests/ から使う。"""
import os
import subprocess
import tempfile

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"


def _base_args(profile):
    return [EDGE, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
            "--disable-extensions", f"--user-data-dir={profile}"]


def screenshot(url, out_png, width, height, budget_ms=4000):
    with tempfile.TemporaryDirectory() as prof:
        subprocess.run(_base_args(prof) + [f"--window-size={width},{height}", f"--virtual-time-budget={budget_ms}",
                                           f"--screenshot={os.path.abspath(out_png)}", url],
                       check=True, capture_output=True, timeout=120)


def dump_dom(url, budget_ms=8000):
    with tempfile.TemporaryDirectory() as prof:
        r = subprocess.run(_base_args(prof) + [f"--virtual-time-budget={budget_ms}", "--dump-dom", url],
                           check=True, capture_output=True, timeout=180)
        return r.stdout.decode("utf-8", "replace")
