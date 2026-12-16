// Shiki v2.7 双方向同期 Google Apps Script（「★買い物リスト」9列。旧5列・7列・8列から自動移行）
// v2.7：削除・更新は ID が一致した行だけに行う（同じ品名の別の行を消さない）。
//       ほかの端末で削除済みの品物に「更新」が届いても、行を作り直さない。
// 標準9列構成: A:ID | B:買いたいもの | C:数量 | D:備考 | E:期限 | F:入力者 | G:ステータス | H:作成日時 | I:更新日時
// 初回はApps Scriptエディタ上で関数「setupShikiSpreadsheet」を実行するか、アプリから「接続テスト＆同期」を押すと
// 原本バックアップを自動作成したうえで、既存データを9列仕様へ自動移行します。

var SHIKI_VERSION = "2.7";
var SHIKI_TZ = "Asia/Tokyo";
var SHIKI_HEADERS = ["ID", "買いたいもの", "数量", "備考", "期限", "入力者", "ステータス", "作成日時", "更新日時"];

/**
 * 【手動ワンクリック用】Apps Scriptエディタから直接実行して「★買い物リスト」を新9列仕様へ整備
 */
function setupShikiSpreadsheet() {
  var ctx = getTargetSheet_();
  applySheetStyling_(ctx.sheet);
  var msg = "Shiki v" + SHIKI_VERSION + " セットアップ完了｜シート: " + ctx.sheet.getName() +
    (ctx.migrated ? "｜" + ctx.migrated : "｜すでに最新の9列仕様です");
  Logger.log(msg);
  return msg;
}

/**
 * 全角英数・全角スペースを半角へ正規化
 */
function toHalfWidth_(str) {
  return String(str || "")
    .replace(/[！-～]/g, function (s) {
      return String.fromCharCode(s.charCodeAt(0) - 0xFEE0);
    })
    .replace(/　/g, " ");
}

/**
 * 日時を日本時間の見やすい文字列（yyyy-MM-dd HH:mm:ss）へ正規化
 */
function formatJstTimestamp_(val) {
  if (!val) return Utilities.formatDate(new Date(), SHIKI_TZ, "yyyy-MM-dd HH:mm:ss");
  if (val instanceof Date) {
    return Utilities.formatDate(val, SHIKI_TZ, "yyyy-MM-dd HH:mm:ss");
  }
  var s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s)) return s;
  var d = new Date(s);
  if (!isNaN(d.getTime())) {
    return Utilities.formatDate(d, SHIKI_TZ, "yyyy-MM-dd HH:mm:ss");
  }
  return s;
}

/**
 * 期限を yyyy-MM-dd（文字列）へ正規化（日本語表記「11月27日(金)」等も基準年から自動変換）
 */
function formatDueDate_(val, refTimestamp) {
  if (!val) return "";
  if (val instanceof Date) {
    return Utilities.formatDate(val, SHIKI_TZ, "yyyy-MM-dd");
  }
  var s = toHalfWidth_(val).trim();
  if (!s || s === "指定なし") return "";

  // YYYY-MM-DD / YYYY/M/D 形式
  var m = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  if (m) {
    return m[1] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[3]).slice(-2);
  }

  // 「11月27日(金)」「12/25」形式を入力日時の年から YYYY-MM-DD へ補完
  var jp = s.match(/(\d{1,2})\s*[月\/]\s*(\d{1,2})/);
  if (jp) {
    var baseDate = refTimestamp ? new Date(String(refTimestamp).replace(/\//g, "-")) : new Date();
    if (isNaN(baseDate.getTime())) baseDate = new Date();
    var year = baseDate.getFullYear();
    var month = Number(jp[1]);
    var day = Number(jp[2]);
    // 11〜12月入力で1〜2月指定なら翌年とみなす
    if (baseDate.getMonth() + 1 >= 11 && month <= 2) {
      year += 1;
    }
    return year + "-" + ("0" + month).slice(-2) + "-" + ("0" + day).slice(-2);
  }
  return s;
}

/**
 * 数量を単位なしの数値文字列へ正規化（例: "2本" -> "2", "１０個" -> "10", "" -> ""）
 */
function normalizeQty_(val) {
  if (val === null || val === undefined) return "";
  var s = toHalfWidth_(val).trim();
  if (!s) return "";
  var m = s.match(/^(\d+)/);
  return m ? m[1] : "";
}

/**
 * 旧5列の「買いたいもの・数量」1列テキストを { item, quantity, note } へ自動分解
 * 例: "ビオラの苗　１０個" -> { item: "ビオラの苗", quantity: "10", note: "" }
 * 例: "ビオラ　10  苗で"   -> { item: "ビオラ", quantity: "10", note: "苗で" }
 * 例: "ボディーソープ　ウエルシアで買う" -> { item: "ボディーソープ", quantity: "", note: "ウエルシアで買う" }
 */
function splitLegacyItemField_(rawText) {
  var original = String(rawText || "").trim();
  if (!original) return { item: "", quantity: "", note: "" };

  var normalized = toHalfWidth_(original).replace(/\s+/g, " ").trim();
  var tokens = normalized.split(" ");
  if (tokens.length === 1) {
    return { item: original, quantity: "", note: "" };
  }

  var itemParts = [];
  var quantity = "";
  var noteParts = [];
  var unitPattern = /^(\d+)(?:個|本|枚|袋|パック|箱|缶|束|玉|切|丁|尾|セット|ロール|つ|kg|g|ml|l)?$/i;

  for (var i = 0; i < tokens.length; i++) {
    var tok = tokens[i];
    if (i === 0) {
      itemParts.push(tok);
      continue;
    }
    var m = tok.match(unitPattern);
    if (!quantity && m) {
      quantity = m[1];
    } else {
      noteParts.push(tok);
    }
  }

  return {
    item: itemParts.join(" ").trim(),
    quantity: quantity,
    note: noteParts.join(" ").trim()
  };
}

/**
 * シートの列幅・表示書式・ステータス入力規則・買物済の取り消し線書式を自動整備
 */
function applySheetStyling_(sheet) {
  try {
    sheet.setFrozenRows(1);

    // ヘッダースタイル
    var headerRange = sheet.getRange(1, 1, 1, SHIKI_HEADERS.length);
    headerRange
      .setBackground("#fff1f2")
      .setFontColor("#881337")
      .setFontWeight("bold")
      .setHorizontalAlignment("center")
      .setVerticalAlignment("middle");
    sheet.setRowHeight(1, 30);

    // 列幅の最適化（A〜I）
    var widths = [125, 190, 68, 220, 110, 96, 92, 152, 152];
    for (var i = 0; i < widths.length; i++) {
      sheet.setColumnWidth(i + 1, widths[i]);
    }

    var maxRows = Math.max(sheet.getMaxRows() - 1, 100);
    // C列（数量）：中央揃え＆整数書式
    sheet.getRange(2, 3, maxRows, 1).setHorizontalAlignment("center").setNumberFormat("#,##0");
    // D列（備考）：テキスト折り返し
    sheet.getRange(2, 4, maxRows, 1).setWrap(true);
    // E列（期限）：プレーンテキスト固定（勝手な日付変換＆1日ズレを防止）
    sheet.getRange(2, 5, maxRows, 1).setNumberFormat("@").setHorizontalAlignment("center");
    // F列（入力者）・G列（ステータス）：中央揃え
    sheet.getRange(2, 6, maxRows, 2).setHorizontalAlignment("center");
    // H・I列（日時）：テキスト書式
    sheet.getRange(2, 8, maxRows, 2).setNumberFormat("@");

    // G列（ステータス）にプルダウン入力規則を設定
    var statusRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(["未購入", "買物済"], true)
      .setAllowInvalid(true)
      .build();
    sheet.getRange(2, 7, maxRows, 1).setDataValidation(statusRule);

    // 条件付き書式：G列が「買物済」の行を薄いグレー＆取り消し線に
    var rules = sheet.getConditionalFormatRules();
    var hasDoneRule = false;
    for (var r = 0; r < rules.length; r++) {
      var bc = rules[r].getBooleanCondition();
      if (bc && bc.getCriteriaType() === SpreadsheetApp.BooleanCriteria.CUSTOM_FORMULA) {
        var vals = bc.getCriteriaValues();
        if (vals && String(vals[0]).indexOf("買物済") !== -1) {
          hasDoneRule = true;
          break;
        }
      }
    }
    if (!hasDoneRule) {
      var doneRule = SpreadsheetApp.newConditionalFormatRule()
        .whenFormulaSatisfied('=$G2="買物済"')
        .setFontColor("#94a3b8")
        .setStrikethrough(true)
        .setBackground("#f8fafc")
        .setRanges([sheet.getRange(2, 1, maxRows, SHIKI_HEADERS.length)])
        .build();
      rules.push(doneRule);
      sheet.setConditionalFormatRules(rules);
    }
  } catch (styleErr) {
    // 書式設定が失敗してもデータ処理は止めない
  }
}

/**
 * 旧5列（「★買い物リスト」原本：入力日時/買いたいもの・数量/期限/入力者/ステータス）を
 * バックアップ作成後に新9列仕様へ安全に移行
 */
function migrateLegacy5ColSheet_(ss, sheet) {
  var backupName = "移行前バックアップ_" + Utilities.formatDate(new Date(), SHIKI_TZ, "yyyyMMdd_HHmmss");
  var backupSheet = sheet.copyTo(ss);
  backupSheet.setName(backupName);
  // バックアップシートは末尾へ移動し、メインの「シート1」を1枚目に維持
  ss.setActiveSheet(backupSheet);
  ss.moveActiveSheet(ss.getNumSheets());
  ss.setActiveSheet(sheet);

  var oldValues = sheet.getDataRange().getValues();
  var migratedRows = [];

  for (var i = 1; i < oldValues.length; i++) {
    var rawDate = oldValues[i][0];
    var rawItemQty = oldValues[i][1];
    var rawDue = oldValues[i][2];
    var rawAuthor = oldValues[i][3];
    var rawStatus = oldValues[i][4];

    // 品目が空の行（旧形式不整合で混入した空行など）はスキップ
    if (!String(rawItemQty || "").trim()) continue;

    var split = splitLegacyItemField_(rawItemQty);
    if (!split.item) continue;

    var id = "sk_mig_" + Utilities.getUuid().slice(0, 10);
    var qtyCell = split.quantity === "" ? "" : Number(split.quantity);
    var createdStr = formatJstTimestamp_(rawDate);
    var dueStr = formatDueDate_(rawDue, rawDate);
    var authorStr = String(rawAuthor || "").trim();
    var stRaw = String(rawStatus || "").trim();
    var statusStr = (stRaw === "購入済" || stRaw === "買物済" || stRaw === "完了" || stRaw === "TRUE" || stRaw === "true")
      ? "買物済"
      : "未購入";

    migratedRows.push([id, split.item, qtyCell, split.note, dueStr, authorStr, statusStr, createdStr, createdStr]);
  }

  // シート内容をクリアして新9列構成で再構築
  sheet.clear();
  sheet.getRange(1, 1, 1, SHIKI_HEADERS.length).setValues([SHIKI_HEADERS]);
  if (migratedRows.length > 0) {
    writeRowsSafe_(sheet, 2, migratedRows);
  }
  applySheetStyling_(sheet);

  return "旧5列から新9列へ自動移行（" + migratedRows.length + "件変換・バックアップ「" + backupName + "」作成済）";
}

/**
 * 対象シート取得＆旧構成（5列・7列・8列など）からの安全な自動マイグレーション
 */
function getTargetSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheets()[0];
  var migratedMsg = "";

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(SHIKI_HEADERS);
    applySheetStyling_(sheet);
    migratedMsg = "9列シートを新規作成しました";
    return { ss: ss, sheet: sheet, migrated: migratedMsg };
  }

  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var firstRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) {
    return String(v || "").trim();
  });

  // パターン0：「★買い物リスト」旧5列構成 ["入力日時", "買いたいもの・数量", "期限（いつまで）", "入力者", "ステータス"]
  if (firstRow[0] === "入力日時" || (firstRow[0] !== "ID" && firstRow[1] && firstRow[1].indexOf("買いたいもの") !== -1)) {
    migratedMsg = migrateLegacy5ColSheet_(ss, sheet);
  }
  // パターン1：旧7列構成 ["ID", "買いたいもの", "期限", "入力者", "ステータス", "作成日時", "更新日時"]
  else if (firstRow[0] === "ID" && firstRow[2] === "期限") {
    sheet.insertColumnsBefore(3, 2);
    sheet.getRange(1, 3, 1, 2).setValues([["数量", "備考"]]);
    applySheetStyling_(sheet);
    migratedMsg = "旧7列から9列（数量・備考列を追加）へ自動移行しました";
  }
  // パターン2：旧8列構成 ["ID", "買いたいもの", "数量", "期限", "入力者", "ステータス", "作成日時", "更新日時"]
  else if (firstRow[0] === "ID" && firstRow[2] === "数量" && firstRow[3] === "期限") {
    sheet.insertColumnBefore(4);
    sheet.getRange(1, 4).setValue("備考");
    applySheetStyling_(sheet);
    migratedMsg = "旧8列から9列（備考列を追加）へ自動移行しました";
  }
  // パターン3：ヘッダー列数が9列未満の場合、不足ヘッダーを補完
  else if (firstRow.length < SHIKI_HEADERS.length) {
    for (var c = firstRow.length; c < SHIKI_HEADERS.length; c++) {
      sheet.getRange(1, c + 1).setValue(SHIKI_HEADERS[c]);
    }
    applySheetStyling_(sheet);
    migratedMsg = "不足していたヘッダー列を自動補完しました";
  }

  return { ss: ss, sheet: sheet, migrated: migratedMsg };
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * ID が一致する行の番号（1始まり）を返す。見つからなければ -1。
 * 品名での代わりの検索はしない（同じ品名の別の行を誤って更新・削除しないため）。
 */
function findRowById_(rows, id) {
  var key = String(id || "").trim();
  if (!key) return -1;
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === key) return i + 1;
  }
  return -1;
}

/**
 * 削除した ID の控え（スクリプトのプロパティ。新しい順に最大 250 件）。
 * ほかの端末から遅れて届いた「更新」で、削除済みの行が復活するのを防ぐ。
 */
var SHIKI_DELETED_KEY = "shiki_deleted_ids";
var SHIKI_DELETED_MAX = 250;

function readDeletedIds_() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(SHIKI_DELETED_KEY);
    var arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

function writeDeletedIds_(arr) {
  try {
    PropertiesService.getScriptProperties().setProperty(SHIKI_DELETED_KEY, JSON.stringify(arr.slice(0, SHIKI_DELETED_MAX)));
  } catch (e) {}
}

function rememberDeleted_(ids) {
  var list = readDeletedIds_();
  for (var i = 0; i < ids.length; i++) {
    var key = String(ids[i] || "").trim();
    if (!key) continue;
    var at = list.indexOf(key);
    if (at !== -1) list.splice(at, 1);
    list.unshift(key);
  }
  writeDeletedIds_(list);
}

function forgetDeleted_(ids) {
  var list = readDeletedIds_();
  var changed = false;
  for (var i = 0; i < ids.length; i++) {
    var at = list.indexOf(String(ids[i] || "").trim());
    if (at !== -1) {
      list.splice(at, 1);
      changed = true;
    }
  }
  if (changed) writeDeletedIds_(list);
}

function isDeleted_(id) {
  return readDeletedIds_().indexOf(String(id || "").trim()) !== -1;
}

function buildRowFromData_(data, existingCreated) {
  var id = String(data.id || Utilities.getUuid());
  var item = String(data.item || data.text || data.name || "").trim();
  var qtyStr = normalizeQty_(data.quantity !== undefined ? data.quantity : data.qty);
  var quantityCell = qtyStr === "" ? "" : Number(qtyStr);
  var note = String(data.note !== undefined ? data.note : (data.memo || "")).trim();
  var due = formatDueDate_(data.dueDate !== undefined ? data.dueDate : data.due, data.createdAt || data.timestamp);
  var author = String(data.author || data.user || "").trim();
  var status = (data.completed === true || data.status === "買物済" || data.status === "購入済" || data.status === "完了")
    ? "買物済"
    : "未購入";
  var createdAt = existingCreated
    ? formatJstTimestamp_(existingCreated)
    : formatJstTimestamp_(data.createdAt || data.timestamp);
  var updatedAt = formatJstTimestamp_(data.updatedAt || data.timestamp);
  return {
    id: id,
    item: item,
    quantity: qtyStr,
    note: note,
    dueDate: due,
    author: author,
    status: status,
    rowValues: [id, item, quantityCell, note, due, author, status, createdAt, updatedAt]
  };
}

/**
 * 1行または複数行をテキスト書式（期限・日時）保護付きで安全に書き込む
 */
function writeRowsSafe_(sheet, startRow, rows2d) {
  if (!rows2d || rows2d.length === 0) return;
  var numRows = rows2d.length;
  // 100行超えの追記でも書式が崩れないよう、書き込み対象行の表示書式を確実に保護
  sheet.getRange(startRow, 3, numRows, 1).setHorizontalAlignment("center").setNumberFormat("#,##0");
  sheet.getRange(startRow, 4, numRows, 1).setWrap(true);
  sheet.getRange(startRow, 5, numRows, 1).setNumberFormat("@").setHorizontalAlignment("center");
  sheet.getRange(startRow, 6, numRows, 2).setHorizontalAlignment("center");
  sheet.getRange(startRow, 8, numRows, 2).setNumberFormat("@");
  sheet.getRange(startRow, 1, numRows, SHIKI_HEADERS.length).setValues(rows2d);
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    var ctx = getTargetSheet_();
    var sheet = ctx.sheet;
    var sheetUrl = ctx.ss.getUrl();
    var data = JSON.parse((e && e.postData && e.postData.contents) ? e.postData.contents : "{}");
    var action = data.action || "add";

    if (action === "ping") {
      applySheetStyling_(sheet);
      var headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), SHIKI_HEADERS.length)).getValues()[0];
      return jsonOut_({
        ok: true,
        version: SHIKI_VERSION,
        sheetName: sheet.getName(),
        spreadsheetUrl: sheetUrl,
        rowCount: Math.max(0, sheet.getLastRow() - 1),
        headers: headers,
        migrated: ctx.migrated
      });
    }

    var rows = sheet.getDataRange().getValues();

    if (action === "bulk_delete") {
      var idSet = {};
      var ids = Array.isArray(data.ids) ? data.ids : [];
      for (var k = 0; k < ids.length; k++) idSet[String(ids[k]).trim()] = true;
      var deleted = 0;
      for (var r = rows.length - 1; r >= 1; r--) {
        if (idSet[String(rows[r][0]).trim()]) {
          sheet.deleteRow(r + 1);
          deleted++;
        }
      }
      rememberDeleted_(ids);
      return jsonOut_({ ok: true, action: "bulk_delete", deleted: deleted, spreadsheetUrl: sheetUrl });
    }

    if (action === "sync_all") {
      var itemsList = Array.isArray(data.items) ? data.items : [];
      var existingRowMap = {};
      for (var m = 1; m < rows.length; m++) {
        var existingId = String(rows[m][0] || "").trim();
        if (existingId) existingRowMap[existingId] = m + 1;
      }
      var appendedRows = [];
      var updatedCount = 0;
      var revivedIds = [];
      for (var p = 0; p < itemsList.length; p++) {
        var built = buildRowFromData_(itemsList[p], null);
        if (!built.item) continue;
        revivedIds.push(built.id);
        var rowNum = existingRowMap[built.id];
        if (rowNum) {
          var prevCreated = rows[rowNum - 1][7];
          var builtUpd = buildRowFromData_(itemsList[p], prevCreated);
          writeRowsSafe_(sheet, rowNum, [builtUpd.rowValues]);
          updatedCount++;
        } else {
          appendedRows.push(built.rowValues);
        }
      }
      if (appendedRows.length > 0) {
        var startRow = sheet.getLastRow() + 1;
        writeRowsSafe_(sheet, startRow, appendedRows);
      }
      forgetDeleted_(revivedIds);
      applySheetStyling_(sheet);
      return jsonOut_({
        ok: true,
        action: "sync_all",
        added: appendedRows.length,
        updated: updatedCount,
        spreadsheetUrl: sheetUrl
      });
    }

    var builtSingle = buildRowFromData_(data, null);
    var targetRow = findRowById_(rows, builtSingle.id);

    if (action === "delete") {
      if (targetRow > 0) sheet.deleteRow(targetRow);
      rememberDeleted_([builtSingle.id]);
      return jsonOut_({ ok: true, action: "delete", id: builtSingle.id, spreadsheetUrl: sheetUrl });
    }

    if (action === "update") {
      if (targetRow > 0) {
        var existingCreated = rows[targetRow - 1][7];
        var builtUpdate = buildRowFromData_(data, existingCreated);
        writeRowsSafe_(sheet, targetRow, [builtUpdate.rowValues]);
        return jsonOut_({ ok: true, action: "update", id: builtUpdate.id, row: targetRow, saved: builtUpdate, spreadsheetUrl: sheetUrl });
      } else if (isDeleted_(builtSingle.id)) {
        // ほかの端末で削除済み：行は作り直さず、アプリ側にも消すよう伝える
        return jsonOut_({ ok: true, action: "update", id: builtSingle.id, deleted: true, spreadsheetUrl: sheetUrl });
      } else if (builtSingle.item) {
        var newRowIdx = sheet.getLastRow() + 1;
        writeRowsSafe_(sheet, newRowIdx, [builtSingle.rowValues]);
        return jsonOut_({ ok: true, action: "update", id: builtSingle.id, row: newRowIdx, saved: builtSingle, spreadsheetUrl: sheetUrl });
      }
      return jsonOut_({ ok: true, action: "update", id: builtSingle.id, spreadsheetUrl: sheetUrl });
    }

    // action === "add"（同一IDが存在すれば上書き、なければ末尾追記）
    if (!builtSingle.item) {
      return jsonOut_({ ok: false, error: "品目が空です", spreadsheetUrl: sheetUrl });
    }
    forgetDeleted_([builtSingle.id]);
    var writtenRow = targetRow;
    if (targetRow > 0) {
      writeRowsSafe_(sheet, targetRow, [builtSingle.rowValues]);
    } else {
      writtenRow = sheet.getLastRow() + 1;
      writeRowsSafe_(sheet, writtenRow, [builtSingle.rowValues]);
    }
    return jsonOut_({ ok: true, action: "add", id: builtSingle.id, row: writtenRow, saved: builtSingle, spreadsheetUrl: sheetUrl });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function doGet(e) {
  try {
    var ctx = getTargetSheet_();
    var sheet = ctx.sheet;
    var sheetUrl = ctx.ss.getUrl();
    var rows = sheet.getDataRange().getValues();
    var items = [];
    for (var i = 1; i < rows.length; i++) {
      var text = String(rows[i][1] || "").trim();
      if (!text) continue;
      var rowId = String(rows[i][0] || "").trim();
      if (!rowId) {
        rowId = "sheet_" + Utilities.getUuid().slice(0, 12);
        sheet.getRange(i + 1, 1).setValue(rowId);
      }
      var qtyStr = normalizeQty_(rows[i][2]);
      var noteStr = String(rows[i][3] || "").trim();
      var dueStr = formatDueDate_(rows[i][4], rows[i][7]);
      var authorStr = String(rows[i][5] || "").trim();
      var st = String(rows[i][6] || "").trim();
      var isCompleted = (st === "買物済" || st === "購入済" || st === "完了" || st === "TRUE" || st === "true");
      var hasCreated = Boolean(rows[i][7]);
      var createdStr = formatJstTimestamp_(rows[i][7] || rows[i][8]);
      var updatedStr = formatJstTimestamp_(rows[i][8] || rows[i][7]);
      // シート上で直接手入力された行の作成日時も初回のみ補完して並び順を安定化
      if (!hasCreated) {
        sheet.getRange(i + 1, 8, 1, 2).setNumberFormat("@").setValues([[createdStr, updatedStr]]);
      }
      items.push({
        id: rowId,
        text: text,
        quantity: qtyStr,
        note: noteStr,
        dueDate: dueStr,
        author: authorStr,
        status: isCompleted ? "買物済" : "未購入",
        completed: isCompleted,
        createdAt: createdStr,
        updatedAt: updatedStr
      });
    }
    return jsonOut_({
      ok: true,
      version: SHIKI_VERSION,
      sheetName: sheet.getName(),
      spreadsheetUrl: sheetUrl,
      migrated: ctx.migrated,
      items: items
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}
