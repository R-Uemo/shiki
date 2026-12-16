/* テストの筋書き。結果は <pre id="test-results"> に JSON で書く（tests/run_tests.py が読む）。 */
(async function () {
  const results = [];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let lastStep = "";
  let finished = false;
  const check = (name, ok, detail = "") => {
    lastStep = name;
    results.push({ name, ok: Boolean(ok), detail: ok ? "" : String(detail) });
  };
  const waitFor = async (fn, ms = 3000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (fn()) return true;
      await sleep(20);
    }
    return false;
  };
  const byText = (t) => state.items.find((i) => i.text === t);
  const sheetHas = (id) => MockGas.rows().some((r) => r.id === id);
  const finish = () => {
    if (finished) return;
    finished = true;
    const pre = document.createElement("pre");
    pre.id = "test-results";
    if (window.__debug) results.push({ name: "DEBUG", ok: true, detail: JSON.stringify(window.__debug) });
    pre.textContent = JSON.stringify(results);
    document.body.appendChild(pre);
  };

  setTimeout(() => {
    if (!finished) {
      results.push({ name: "止まらずに最後まで動く", ok: false, detail: `「${lastStep}」の次で止まった` });
      finish();
    }
  }, 45000);

  try {
    await MockGas.ready;
    await waitFor(() => typeof initialized !== "undefined" && initialized && document.getElementById("recent-list-container").children.length > 0);
    window.__noReloadMarker = 1;

    /* ---------- シート側（gas/Code.gs）だけの確認 ---------- */
    MockGas.reset();
    const base = { createdAt: "2026-12-16T00:00:00Z", updatedAt: "2026-12-16T00:00:00Z" };
    MockGas.post({ action: "add", id: "a1", text: "牛乳", ...base });
    MockGas.post({ action: "add", id: "b1", text: "牛乳", ...base });
    MockGas.post({ action: "delete", id: "a1", text: "牛乳" });
    check("GAS: 削除は ID の行だけ", !sheetHas("a1") && sheetHas("b1"), JSON.stringify(MockGas.rows()));
    MockGas.post({ action: "delete", id: "a1", text: "牛乳" });
    check("GAS: 消えた行をもう一度消しても、同じ品名の別の行は残る", sheetHas("b1"), JSON.stringify(MockGas.rows()));
    let r = MockGas.post({ action: "update", id: "a1", text: "牛乳", completed: true, ...base });
    check("GAS: 削除済みへの更新は行を作らず deleted を返す", r.deleted === true && !sheetHas("a1"), JSON.stringify(r));
    r = MockGas.post({ action: "update", id: "c1", text: "パン", ...base });
    check("GAS: 一度も無かった品物の更新は行を足す", sheetHas("c1"), JSON.stringify(r));
    MockGas.post({ action: "add", id: "a1", text: "牛乳", ...base });
    r = MockGas.post({ action: "update", id: "a1", text: "牛乳", completed: true, ...base });
    check("GAS: 元に戻す（同じ ID で追加）は復活でき、その後の更新も効く", sheetHas("a1") && !r.deleted && MockGas.rows().find((x) => x.id === "a1").status === "買物済", JSON.stringify(r));
    MockGas.post({ action: "bulk_delete", ids: ["b1", "c1"] });
    r = MockGas.post({ action: "update", id: "b1", text: "牛乳", ...base });
    check("GAS: まとめて削除した品物への更新も復活しない", !sheetHas("b1") && !sheetHas("c1") && r.deleted === true, JSON.stringify(MockGas.rows()));
    MockGas.post({ action: "sync_all", items: [{ id: "b1", text: "牛乳", ...base }] });
    check("GAS: 一括反映は削除済みでも書き戻す", sheetHas("b1"));
    const g = MockGas.get();
    check("GAS: 一覧の項目名は 1 つずつ（item/qty/memo/due を出さない）", g.ok && g.version === "2.7" && g.items.every((it) => !("item" in it) && !("qty" in it) && !("memo" in it) && !("due" in it)), JSON.stringify(g.items[0]));
    check("GAS: 見出しは 9 列のまま", JSON.stringify(MockGas.sheetData[0]) === JSON.stringify(["ID", "買いたいもの", "数量", "備考", "期限", "入力者", "ステータス", "作成日時", "更新日時"]), JSON.stringify(MockGas.sheetData[0]));
    MockGas.reset();

    /* ---------- 1. 入力者の名前の保存 ---------- */
    openSettingsModal();
    document.getElementById("author-name-0").value = "えな";
    document.getElementById("author-name-1").value = "なお";
    document.getElementById("authors-form").requestSubmit();
    await waitFor(() => (JSON.parse(localStorage.getItem("shiki_config_v2") || "{}").authors || [])[0] === "えな");
    const savedCfg = JSON.parse(localStorage.getItem("shiki_config_v2") || "{}");
    check("名前の保存：設定に入る", JSON.stringify(state.config.authors) === '["えな","なお"]', JSON.stringify(state.config.authors));
    check("名前の保存：端末に保存される", JSON.stringify(savedCfg.authors) === '["えな","なお"]', JSON.stringify(savedCfg.authors));
    check("名前の保存：ページが読み直されない", window.__noReloadMarker === 1);
    check("名前の保存：入力者の表示が変わる", document.getElementById("author-chip-name").textContent === "えな");
    check("名前の保存：小窓が閉じる", document.getElementById("settings-modal").classList.contains("hidden") && !document.body.classList.contains("modal-open"));

    /* ---------- 連携してすぐ追加 ---------- */
    state.items = [];
    state.pendingOps = [];
    state.config.gasUrl = MockGas.URL;
    await persistConfig();
    renderAllViews();
    const input = document.getElementById("item-input");
    input.focus();
    input.value = "牛乳";
    document.getElementById("add-item-form").requestSubmit();
    await waitFor(() => byText("牛乳") && byText("牛乳").synced);
    const milk = byText("牛乳");
    check("追加：シートに ID つきで入る", milk && sheetHas(milk.id), JSON.stringify(MockGas.rows()));
    check("追加：入力欄が空になり、入力欄にカーソルが残る", input.value === "" && document.activeElement === input, document.activeElement && document.activeElement.id);
    check("追加：送る中身に古い名前（item/qty/memo/due）を入れない", MockGas.calls.filter((c) => c.body && c.body.action === "add").every((c) => !("item" in c.body) && !("qty" in c.body) && !("memo" in c.body) && !("due" in c.body)));

    /* ---------- 送信を待たずに続けて追加 ---------- */
    MockGas.postDelay = 800;
    input.value = "にんじん";
    document.getElementById("add-item-form").requestSubmit();
    await sleep(50);
    input.value = "じゃがいも";
    document.getElementById("add-item-form").requestSubmit();
    await waitFor(() => byText("にんじん")?.synced && byText("じゃがいも")?.synced, 5000);
    check("続けて追加：送信中でも 2 つ目が入る", MockGas.rows().some((x) => x.text === "にんじん") && MockGas.rows().some((x) => x.text === "じゃがいも"), JSON.stringify(MockGas.rows().map((x) => x.text)));
    MockGas.postDelay = 0;

    /* ---------- 数量・期限・メモ（たためる欄） ---------- */
    setDetailsOpen(true);
    document.querySelector('.qty-stepper[data-qty-target="qty-input"] .qty-plus').click();
    document.querySelector('.qty-stepper[data-qty-target="qty-input"] .qty-plus').click();
    document.querySelector('.due-mode-btn[data-due-mode="tomorrow"]').click();
    document.getElementById("note-input").value = "10個入り";
    setDetailsOpen(false);
    const summary = document.getElementById("details-summary");
    check("詳しく：たたむと選んだ中身が 1 行で出る", !summary.classList.contains("hidden") && summary.textContent.includes("数量 2") && summary.textContent.includes("メモあり"), summary.textContent);
    input.value = "たまご";
    document.getElementById("add-item-form").requestSubmit();
    await waitFor(() => byText("たまご") && byText("たまご").synced);
    const egg = MockGas.rows().find((x) => x.text === "たまご");
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    check("詳しく：数量・期限・メモがシートに入る", egg && Number(egg.quantity) === 2 && egg.dueDate === formatYMD(tomorrow) && egg.note === "10個入り", JSON.stringify(egg));
    check("詳しく：追加のあと数量は指定なしに戻る", document.getElementById("qty-input").value === "" && document.getElementById("qty-display").textContent === "指定なし");
    check("入力者：選んだ名前で入る", egg && egg.author === "えな", egg && egg.author);

    /* ---------- 3. 同期とタップの行き違い ---------- */
    MockGas.getDelay = 300;
    MockGas.postDelay = 600;
    let p = syncFromGAS({ silent: true });
    await sleep(30);
    await toggleItemCompleted(milk.id, { silentUndo: true }).catch(() => {});
    await p;
    check("行き違い（送信中）：同期のあともチェックが戻らない", byText("牛乳") && byText("牛乳").completed === true, JSON.stringify(byText("牛乳")));
    await waitFor(() => MockGas.rows().find((x) => x.id === milk.id)?.status === "買物済");
    check("行き違い（送信中）：シートも買物済", MockGas.rows().find((x) => x.id === milk.id)?.status === "買物済");

    MockGas.getDelay = 300;
    MockGas.postDelay = 0;
    p = syncFromGAS({ silent: true });
    await sleep(30);
    await toggleItemCompleted(milk.id, { silentUndo: true });
    await p;
    check("行き違い（送信済み・一覧が古い）：チェックが戻らない", byText("牛乳").completed === false, JSON.stringify(byText("牛乳")));
    await syncFromGAS({ silent: true });
    check("行き違い：次の同期でも正しいまま", byText("牛乳").completed === false && MockGas.rows().find((x) => x.id === milk.id)?.status === "未購入");
    MockGas.getDelay = 0;

    /* ---------- 圏外で追加 → つながったら送る ---------- */
    MockGas.offline = true;
    input.value = "パン";
    document.getElementById("add-item-form").requestSubmit();
    await waitFor(() => state.pendingOps.length === 1);
    check("圏外：未送信に入る", state.pendingOps.length === 1, state.pendingOps.length);
    check("圏外：上に「未送信 1」と出る", document.getElementById("sync-badge-text").textContent === "未送信 1", document.getElementById("sync-badge-text").textContent);
    MockGas.offline = false;
    await flushPendingOps();
    renderAllViews();
    check("圏外：つながったら送られる", state.pendingOps.length === 0 && MockGas.rows().some((x) => x.text === "パン"));
    check("圏外：送ったあと上は「同期済み」", document.getElementById("sync-badge-text").textContent === "同期済み");

    /* ---------- 5. 画面に戻ったときの同期 ---------- */
    MockGas.post({ action: "add", id: "other1", text: "バナナ", author: "なお", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    state.lastSyncAt = 0;
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => byText("バナナ"));
    check("戻ったとき：ほかの端末で足した品物が出る", Boolean(byText("バナナ")));
    const callsBefore = MockGas.calls.length;
    document.dispatchEvent(new Event("visibilitychange"));
    await sleep(100);
    check("戻ったとき：15 秒以内は同期し直さない", MockGas.calls.length === callsBefore, MockGas.calls.length - callsBefore);

    /* ---------- 2. ほかの端末で削除済みの品物をこの端末で更新 ---------- */
    const bread = byText("パン");
    MockGas.post({ action: "delete", id: bread.id });
    await toggleItemCompleted(bread.id, { silentUndo: true });
    await waitFor(() => !byText("パン"));
    check("削除済みを更新：シートに行が戻らない", !sheetHas(bread.id), JSON.stringify(MockGas.rows()));
    check("削除済みを更新：この端末からも消える", !byText("パン"));

    /* ---------- 編集の小窓からの削除と、元に戻す ---------- */
    switchTab("list");
    await sleep(50);
    const eggItem = byText("たまご");
    openEditItemModal(eggItem.id);
    check("編集：小窓が開くと後ろがスクロールしない", document.body.classList.contains("modal-open"));
    document.getElementById("delete-item-btn").click();
    await waitFor(() => !sheetHas(eggItem.id));
    check("編集から削除：端末とシートから消える", !byText("たまご") && !sheetHas(eggItem.id));
    const undoBtn = [...document.querySelectorAll("#toast-container button")].find((b) => b.textContent === "元に戻す");
    check("削除：元に戻すボタンが出る", Boolean(undoBtn));
    if (undoBtn) undoBtn.click();
    await waitFor(() => sheetHas(eggItem.id) && byText("たまご") && byText("たまご").synced);
    check("元に戻す：端末とシートに戻る", Boolean(byText("たまご")) && sheetHas(eggItem.id));

    /* ---------- リストのカード ---------- */
    state.filterStatus = "pending";
    renderShoppingList();
    const cards = document.querySelectorAll("#shopping-list-container > li");
    check("リスト：未購入の数だけカード", cards.length === state.items.filter((i) => !i.completed).length, cards.length);
    const firstCheck = cards[0].querySelector('[role="checkbox"]');
    check("リスト：丸ボタンは 44px 以上", firstCheck.getBoundingClientRect().width >= 44 && firstCheck.getBoundingClientRect().height >= 44, JSON.stringify(firstCheck.getBoundingClientRect()));
    cards[0].querySelectorAll("button")[1].click();
    check("リスト：品名を押すと編集が開く（買物済にはならない）", !document.getElementById("edit-item-modal").classList.contains("hidden") && state.items.filter((i) => i.completed).length === 0);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    check("Esc で閉じ、後ろのスクロールが戻る", document.getElementById("edit-item-modal").classList.contains("hidden") && !document.body.classList.contains("modal-open"));
    check("リスト：品物ごとの同期表示は出さない", !document.getElementById("shopping-list-container").textContent.includes("同期済"));

    /* ---------- 検索（ひらがな・カタカナ） ---------- */
    document.getElementById("search-toggle-btn").click();
    const s = document.getElementById("list-search-input");
    s.value = "ばなな";
    s.dispatchEvent(new Event("input"));
    check("検索：ひらがなでカタカナの品物が見つかる", document.querySelectorAll("#shopping-list-container > li").length === 1);
    document.getElementById("search-toggle-btn").click();
    check("検索：閉じると検索の言葉も消える", state.searchQuery === "" && document.getElementById("search-row").classList.contains("hidden"));

    /* ---------- 送り忘れの自動の送り直し ---------- */
    const orphan = { id: "orph1", text: "しょうゆ", quantity: "", note: "", dueDate: "", author: "えな", completed: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), synced: false };
    state.items.push(orphan);
    await syncFromGAS({ silent: true });
    await waitFor(() => sheetHas("orph1"));
    check("送り忘れ：同期のときにシートへ送られ、端末からも消えない", sheetHas("orph1") && Boolean(byText("しょうゆ")));

    /* ---------- 買物済の整理 ---------- */
    await toggleItemCompleted(byText("バナナ").id, { silentUndo: true });
    handleClearCompleted();
    await sleep(50);
    document.getElementById("confirm-modal-ok").click();
    await waitFor(() => !MockGas.rows().some((x) => x.text === "バナナ"));
    check("整理：買物済がシートと端末から消える", !byText("バナナ") && !MockGas.rows().some((x) => x.text === "バナナ"));

    /* ---------- 設定入り HTML ---------- */
    const html = await buildFixedHtml();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const inlineJs = [...doc.querySelectorAll("script:not([src])")].some((el) => el.textContent.includes("function initApp"));
    const inlineCss = [...doc.querySelectorAll("style")].some((el) => el.textContent.includes("tailwindcss"));
    check("設定入り HTML：CSS と JS を中に持つ（1 ファイルで開ける）", inlineJs && inlineCss && !doc.querySelector('script[src*="app.js"]') && !doc.querySelector('link[rel="stylesheet"]'),
      JSON.stringify({ inlineJs, inlineCss }));
    check("設定入り HTML：設定が埋め込まれる", html.includes(MockGas.URL.replace(/\//g, "\\/")) || html.includes(MockGas.URL));

    /* ---------- 季節・背景の動き ---------- */
    state.config.motion = false;
    applyTheme();
    check("背景の動き：止めると花びらが出ない", document.getElementById("floating-layer").children.length === 0);
    state.config.motion = true;
    applyTheme();
    check("背景の動き：動かすと出る", document.getElementById("floating-layer").children.length > 0);

    /* ---------- コピー ---------- */
    let copyOk = null;
    try {
      copyOk = await copyText("テスト");
    } catch (e) {
      copyOk = e;
    }
    check("コピー：例外を出さない", typeof copyOk === "boolean", String(copyOk));
  } catch (err) {
    check("例外なく最後まで動く", false, err && err.stack);
  }
  finish();
})();
