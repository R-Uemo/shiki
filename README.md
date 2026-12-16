# Shiki - 四季の買い物リスト

家族で使う買い物リスト（GitHub Pages：https://r-uemo.github.io/shiki/ ）。
Google スプレッドシート「★買い物リスト」と、Google Apps Script（GAS）を通して両方向に同期する。

## ファイル
| 場所 | 中身 |
|---|---|
| `index.html` | 画面 |
| `js/app.js` | 処理（保存・同期・描画） |
| `css/app.css` | 独自の見た目 |
| `css/tailwind.css` | Tailwind の結果（`tools/build_css.py` が作る。手で直さない） |
| `gas/Code.gs` | シート側のコード。Apps Script に貼ってデプロイする（アプリの管理画面からもコピーできる） |
| `sw.js` | 圏外でも開けるようにする Service Worker |
| `manifest.webmanifest`・`icons/` | ホーム画面に置くときの設定とアイコン（`tools/make_icons.py`） |
| `tests/` | 動作確認（偽のスプレッドシートの上で gas/Code.gs とアプリを動かす） |

## 直したら
1. 画面のクラス名を変えたら `python tools/build_css.py`（Edge とネット接続が必要）
2. `python tests/run_tests.py` で全部 OK になるのを確かめる。画面は `python tests/screens.py <フォルダ>` で撮れる
3. `sw.js` の `CACHE_NAME` と `js/app.js` の `APP_VERSION` を上げる（家族の端末に新しい版が届く）
4. `gas/Code.gs` を変えたら `SHIKI_VERSION` と `js/app.js` の `GAS_EXPECTED_VERSION` を上げ、Apps Script で「デプロイを管理 → 新バージョン」

## シートの形（変えない）
`ID / 買いたいもの / 数量 / 備考 / 期限 / 入力者 / ステータス / 作成日時 / 更新日時` の 9 列。
パソコン側の Excel 連携（別の仕組み）がこの見出しと ID を読んでいるので、列の名前と並びは変えない。
