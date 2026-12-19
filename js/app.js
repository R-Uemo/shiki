"use strict";

/* =====================================================================
 * Shiki 買い物リスト
 * 画面：index.html ／ 見た目：css/ ／ シート側：gas/Code.gs ／ 圏外用：sw.js
 * ===================================================================== */

const APP_VERSION = "3.0.1";
const GAS_EXPECTED_VERSION = "2.7";

/**
 * 家族の★買い物リストにつながる GAS（2026-12-20 に埋め込み）。
 * 端末ごとに覚えた URL は、iPhone の Safari が 7 日ほど使わないと消したり、ブラウザが違うと別になったりする。
 * URL が消えた端末は黙って「端末内だけ」に保存してしまい、ほかの端末に届かなかったため、URL が無いときはこれを使う。
 */
const DEFAULT_GAS_URL = "https://script.google.com/macros/s/AKfycbzipu31IafQh6aWTHOWSuaEkUvdiy53bP_WnM_YnMn618iSOMy4DSeWaCmlKCwubpPG/exec";

const STORAGE_KEYS = {
  config: "shiki_config_v2",
  items: "shiki_items_v2",
  pendingOps: "shiki_pending_ops_v2"
};

const IDB_NAME = "ShikiAppDB_v2";
const IDB_STORE = "kv";
const THEME_KEYS = ["auto", "spring", "summer", "autumn", "winter"];
const QTY_MAX = 99;
const AUTO_SYNC_MIN_GAP_MS = 15 * 1000;   // 画面に戻ったときの同期は 15 秒あける
const LIST_POLL_MS = 60 * 1000;           // リストを見ている間は 1 分ごとに同期

const SEASON_THEMES = {
  spring: {
    label: "春", bgFrom: "#fff5f7", bgVia: "#ffffff", bgTo: "#fdf2f8",
    accent: "#e11d48", accentEnd: "#fb7185", accentSoft: "#ffe4e6", accentBorder: "#fecdd3", accentText: "#be123c",
    themeColor: "#fff1f2", particles: ["🌸", "❀", "✿"]
  },
  summer: {
    label: "夏", bgFrom: "#f0f9ff", bgVia: "#ffffff", bgTo: "#ecfeff",
    accent: "#0284c7", accentEnd: "#38bdf8", accentSoft: "#e0f2fe", accentBorder: "#bae6fd", accentText: "#0369a1",
    themeColor: "#f0f9ff", particles: ["💧", "🫧", "✨"]
  },
  autumn: {
    label: "秋", bgFrom: "#fff7ed", bgVia: "#ffffff", bgTo: "#fef3c7",
    accent: "#d97706", accentEnd: "#fbbf24", accentSoft: "#fef3c7", accentBorder: "#fde68a", accentText: "#b45309",
    themeColor: "#fff7ed", particles: ["🍁", "🍂", "🌾"]
  },
  winter: {
    label: "冬", bgFrom: "#f8fafc", bgVia: "#ffffff", bgTo: "#eef2ff",
    accent: "#4f46e5", accentEnd: "#818cf8", accentSoft: "#e0e7ff", accentBorder: "#c7d2fe", accentText: "#4338ca",
    themeColor: "#f8fafc", particles: ["❄️", "❅", "✦"]
  }
};

/* =====================================================================
 * 状態
 * ===================================================================== */
const state = {
  config: {
    gasUrl: "",
    sheetUrl: "",
    authors: ["自分", "パートナー"],
    theme: "auto",
    motion: true,
    selectedAuthorIdx: 0
  },
  activeTab: "input",
  selectedDueMode: "none",
  selectedAuthorIdx: 0,
  filterStatus: "pending",
  searchQuery: "",
  sortBy: "due",
  items: [],                 // { id, text, quantity, note, dueDate, author, completed, createdAt, updatedAt, synced }
  pendingOps: [],            // [{ opId, action, payload, createdAt }]
  isSyncing: false,
  isSubmitting: false,
  lastSyncAt: 0,
  lastAddAt: 0,
  // 同期の上書きから守るための記録
  inflightUpserts: new Map(),  // id -> 送信中の件数
  inflightDeletes: new Set(),  // 送信中の削除 id
  touchedAt: new Map(),        // id -> この端末で最後に変えた時刻（ms）
  logoTapCount: 0,
  logoTapTimer: null,
  listPollTimer: null,
  lastFocusBeforeModal: null
};

/* =====================================================================
 * 保存（localStorage ＋ IndexedDB）とコピー
 * ===================================================================== */
function safeStorageGet(key) {
  try {
    return window.localStorage ? window.localStorage.getItem(key) : null;
  } catch (e) {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    if (window.localStorage) window.localStorage.setItem(key, value);
  } catch (e) {
    // 制限される環境では無視して続行
  }
}

/** IndexedDB（タイムアウト付きで、どの環境でも止まらない） */
function idbRequest(mode, executor) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => {
      if (!settled) {
        settled = true;
        resolve(val);
      }
    };
    const timer = setTimeout(() => done(null), 800);
    try {
      if (!window.indexedDB) {
        clearTimeout(timer);
        return done(null);
      }
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = (ev) => {
        const db = ev.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onerror = () => {
        clearTimeout(timer);
        done(null);
      };
      req.onsuccess = (ev) => {
        try {
          const db = ev.target.result;
          const tx = db.transaction(IDB_STORE, mode);
          const store = tx.objectStore(IDB_STORE);
          executor(store, (result) => {
            clearTimeout(timer);
            try { db.close(); } catch (_) {}
            done(result);
          });
          tx.onerror = () => {
            clearTimeout(timer);
            done(null);
          };
        } catch (_) {
          clearTimeout(timer);
          done(null);
        }
      };
    } catch (_) {
      clearTimeout(timer);
      done(null);
    }
  });
}

function idbGet(key) {
  return idbRequest("readonly", (store, finish) => {
    const getReq = store.get(key);
    getReq.onsuccess = () => finish(getReq.result ?? null);
    getReq.onerror = () => finish(null);
  });
}

function idbSet(key, value) {
  return idbRequest("readwrite", (store, finish) => {
    const putReq = store.put(value, key);
    putReq.onsuccess = () => finish(true);
    putReq.onerror = () => finish(false);
  });
}

/** コピー：新しい方式（Clipboard API）を先に試し、だめなら古い方式 */
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      // 許可を待ったまま止まる環境があるので、2 秒で古い方式に切り替える
      const ok = await Promise.race([
        navigator.clipboard.writeText(text).then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 2000))
      ]);
      if (ok) return true;
    }
  } catch (_) {
    // 下の古い方式へ
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch (_) {
    return false;
  }
}

/* =====================================================================
 * 小さな道具
 * ===================================================================== */
function $(id) {
  return document.getElementById(id);
}

function generateId() {
  return "sk_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

function formatYMD(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** ISO 形式・日本時間の文字列（YYYY-MM-DD HH:mm:ss）のどちらでも比べられる時刻 */
function parseTimeMs(val) {
  if (!val) return 0;
  const s = String(val).trim();
  const normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(s) ? s.replace(" ", "T") + "+09:00" : s.replace(/\//g, "-");
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? 0 : ms;
}

function getDueDateFromMode(mode, customVal) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (mode === "today") return formatYMD(today);
  if (mode === "tomorrow") {
    today.setDate(today.getDate() + 1);
    return formatYMD(today);
  }
  if (mode === "weekend") {
    // 次の土曜日（今日が土曜・日曜なら今日）
    const day = today.getDay();
    const diff = day === 0 ? 0 : 6 - day;
    today.setDate(today.getDate() + diff);
    return formatYMD(today);
  }
  if (mode === "custom") return customVal || "";
  return "";
}

function formatShortMD(ymd) {
  if (!ymd) return "";
  const parts = ymd.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return ymd;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  const weekdays = ["日", "月", "火", "水", "木", "金", "土"];
  return `${parts[1]}/${parts[2]}(${weekdays[dt.getDay()]})`;
}

function getDueBadgeInfo(dueDate) {
  if (!dueDate) return null;
  const parts = dueDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return { label: dueDate, cls: "bg-slate-100 text-slate-700" };
  const target = new Date(parts[0], parts[1] - 1, parts[2]);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diffDays = Math.round((target - today) / (1000 * 60 * 60 * 24));
  const mdLabel = formatShortMD(dueDate);
  if (diffDays < 0) return { label: `期限切れ ${mdLabel}`, cls: "bg-red-100 text-red-800" };
  if (diffDays === 0) return { label: "今日まで", cls: "bg-rose-100 text-rose-800" };
  if (diffDays === 1) return { label: "明日まで", cls: "bg-amber-100 text-amber-800" };
  return { label: `${mdLabel}まで`, cls: "bg-slate-100 text-slate-700" };
}

function resolveSeasonKey(themeMode) {
  if (themeMode && themeMode !== "auto" && SEASON_THEMES[themeMode]) return themeMode;
  const month = new Date().getMonth() + 1;
  if (month >= 3 && month <= 5) return "spring";
  if (month >= 6 && month <= 8) return "summer";
  if (month >= 9 && month <= 11) return "autumn";
  return "winter";
}

/** 検索・重複の比べ方：全角半角・大文字小文字・カタカナひらがな・空白の違いを無視 */
function normalizeForMatch(str) {
  return String(str || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/\s+/g, "");
}

function normalizeNumericQuantity(rawQty) {
  const s = String(rawQty || "").normalize("NFKC").trim();
  if (!s) return "";
  const m = s.match(/^(\d+)/);
  return m ? String(Number(m[1])) : "";
}

function migrateLegacyItems(items) {
  const legacySampleMap = {
    "牛乳 2本": ["牛乳", "2", ""],
    "たまご 1パック": ["たまご", "1", "10個入り"],
    "鶏むね肉 2枚（特売なら）": ["鶏むね肉", "2", "特売なら買う"],
    "トイレットペーパー 12ロール": ["トイレットペーパー", "1", "12ロール"],
    "洗濯用洗剤 詰め替え": ["洗濯用洗剤", "1", "詰め替え用"],
    "食パン 6枚切り": ["食パン", "1", "6枚切り"],
    "玉ねぎ 1袋": ["玉ねぎ", "3", ""]
  };
  return items
    .filter((item) => item && typeof item === "object" && item.text)
    .map((item) => {
      const mapped = legacySampleMap[item.text];
      if (mapped && !item.quantity) {
        return { ...item, text: mapped[0], quantity: mapped[1], note: item.note || mapped[2] };
      }
      const rawQty = String(item.quantity || "").trim();
      const numQty = normalizeNumericQuantity(rawQty);
      let note = typeof item.note === "string" ? item.note : "";
      // 旧データで数量欄に「2枚（特売なら）」などのメモが入っていた場合は備考へ移す
      if (rawQty && rawQty !== numQty && !note) {
        const extraText = rawQty.replace(/^\d+\s*/, "").trim();
        if (extraText && !/^(本|個|枚|袋|パック|箱|缶|束|玉|切|丁|尾)$/.test(extraText)) note = extraText;
      }
      return { ...item, quantity: numQty, note };
    });
}

/* =====================================================================
 * 設定と品物の読み込み・保存
 * 優先順位：URL パラメータ > localStorage > IndexedDB > 埋め込み JSON > 既定値
 * ===================================================================== */
function readEmbeddedConfig() {
  try {
    const el = $("shiki-embedded-config");
    if (!el || !el.textContent.trim()) return {};
    return JSON.parse(el.textContent);
  } catch (_) {
    return {};
  }
}

function readUrlConfig() {
  try {
    const params = new URLSearchParams(window.location.search);
    const out = {};
    if (params.get("gas")) out.gasUrl = params.get("gas").trim();
    if (params.get("sheet")) out.sheetUrl = params.get("sheet").trim();
    const a1 = params.get("a1");
    const a2 = params.get("a2");
    if (a1 || a2) out.authors = [a1 || "自分", a2 || "パートナー"];
    if (params.get("theme") && THEME_KEYS.includes(params.get("theme"))) out.theme = params.get("theme");
    return out;
  } catch (_) {
    return {};
  }
}

async function loadPersistedState() {
  const embedded = readEmbeddedConfig();
  const fromUrl = readUrlConfig();

  let lsConfig = null;
  try {
    const raw = safeStorageGet(STORAGE_KEYS.config);
    if (raw) lsConfig = JSON.parse(raw);
  } catch (_) {}
  const idbConfig = await idbGet(STORAGE_KEYS.config);

  const merged = {
    gasUrl: "",
    sheetUrl: "",
    authors: ["自分", "パートナー"],
    theme: "auto",
    motion: true,
    selectedAuthorIdx: 0,
    ...(embedded || {}),
    ...(idbConfig || {}),
    ...(lsConfig || {}),
    ...(fromUrl || {})
  };
  if (!String(merged.gasUrl || "").trim()) merged.gasUrl = DEFAULT_GAS_URL;
  if (!Array.isArray(merged.authors) || merged.authors.length < 2) merged.authors = ["自分", "パートナー"];
  if (!THEME_KEYS.includes(merged.theme)) merged.theme = "auto";
  merged.motion = merged.motion !== false;
  merged.selectedAuthorIdx = merged.selectedAuthorIdx === 1 ? 1 : 0;
  state.config = merged;
  state.selectedAuthorIdx = merged.selectedAuthorIdx;

  // URL の設定は一度取り込んだら消す（ホーム画面に置いたときに古い設定で上書きし続けないため）
  if (Object.keys(fromUrl).length > 0 && window.history && window.history.replaceState) {
    try {
      window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    } catch (_) {}
  }

  let loadedItems = null;
  try {
    const rawItems = safeStorageGet(STORAGE_KEYS.items);
    if (rawItems) loadedItems = JSON.parse(rawItems);
  } catch (_) {}
  if (!Array.isArray(loadedItems)) {
    const idbItems = await idbGet(STORAGE_KEYS.items);
    if (Array.isArray(idbItems)) loadedItems = idbItems;
  }
  state.items = Array.isArray(loadedItems) ? migrateLegacyItems(loadedItems) : [];

  let loadedOps = null;
  try {
    const rawOps = safeStorageGet(STORAGE_KEYS.pendingOps);
    if (rawOps) loadedOps = JSON.parse(rawOps);
  } catch (_) {}
  if (!Array.isArray(loadedOps)) {
    const idbOps = await idbGet(STORAGE_KEYS.pendingOps);
    if (Array.isArray(idbOps)) loadedOps = idbOps;
  }
  state.pendingOps = Array.isArray(loadedOps) ? loadedOps : [];

  await persistConfig();
}

async function persistConfig() {
  safeStorageSet(STORAGE_KEYS.config, JSON.stringify(state.config));
  await idbSet(STORAGE_KEYS.config, state.config);
}

async function persistItems() {
  safeStorageSet(STORAGE_KEYS.items, JSON.stringify(state.items));
  await idbSet(STORAGE_KEYS.items, state.items);
}

async function persistPendingOps() {
  safeStorageSet(STORAGE_KEYS.pendingOps, JSON.stringify(state.pendingOps));
  updateSyncStatusIndicator();
  await idbSet(STORAGE_KEYS.pendingOps, state.pendingOps);
}

/* =====================================================================
 * 季節の色・背景の動き
 * ===================================================================== */
function applyTheme() {
  const seasonKey = resolveSeasonKey(state.config.theme);
  const t = SEASON_THEMES[seasonKey];
  const root = document.documentElement;
  root.style.setProperty("--bg-from", t.bgFrom);
  root.style.setProperty("--bg-via", t.bgVia);
  root.style.setProperty("--bg-to", t.bgTo);
  root.style.setProperty("--accent", t.accent);
  root.style.setProperty("--accent-end", t.accentEnd);
  root.style.setProperty("--accent-soft", t.accentSoft);
  root.style.setProperty("--accent-border", t.accentBorder);
  root.style.setProperty("--accent-text", t.accentText);

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute("content", t.themeColor);

  renderFloatingParticles(state.config.motion ? t.particles : []);
  updateSettingsUI();
}

function renderFloatingParticles(symbols) {
  const layer = $("floating-layer");
  if (!layer) return;
  layer.innerHTML = "";
  if (!symbols || symbols.length === 0) return;
  const count = 7;
  for (let i = 0; i < count; i++) {
    const span = document.createElement("span");
    span.className = "shiki-particle";
    span.textContent = symbols[i % symbols.length];
    span.style.left = `${(i * 14 + Math.random() * 6).toFixed(1)}%`;
    span.style.fontSize = `${13 + (i % 4) * 4}px`;
    span.style.animationDuration = `${14 + (i % 5) * 3.2}s`;
    span.style.animationDelay = `${-(i * 2.3).toFixed(1)}s`;
    span.style.setProperty("--p-opacity", (0.26 + (i % 3) * 0.1).toFixed(2));
    span.style.setProperty("--p-drift", `${(i % 2 === 0 ? 1 : -1) * (18 + (i % 4) * 10)}px`);
    span.style.setProperty("--p-rot", `${(i % 2 === 0 ? 1 : -1) * (180 + i * 25)}deg`);
    layer.appendChild(span);
  }
}

/* =====================================================================
 * Google Apps Script との同期
 * ===================================================================== */

/** シートへ送る中身（名前は 1 つにそろえる。シート側は古い名前も読める） */
function buildGasPayload(action, itemObj, extra = {}) {
  const nowIso = new Date().toISOString();
  return {
    action,
    id: itemObj?.id || "",
    text: itemObj?.text || "",
    quantity: itemObj?.quantity || "",
    note: itemObj?.note || "",
    dueDate: itemObj?.dueDate || "",
    author: itemObj?.author || "",
    completed: Boolean(itemObj?.completed),
    status: itemObj?.completed ? "買物済" : "未購入",
    createdAt: itemObj?.createdAt || nowIso,
    updatedAt: itemObj?.updatedAt || nowIso,
    ...extra
  };
}

function gasGetUrl(gasUrl) {
  const sep = gasUrl.includes("?") ? "&" : "?";
  return `${gasUrl}${sep}t=${Date.now()}`;
}

async function postPayloadToGas(payload) {
  const gasUrl = (state.config.gasUrl || "").trim();
  if (!gasUrl) return { ok: false, reason: "no_url" };
  try {
    // GAS の CORS 制約を避けるため text/plain で JSON を送る
    const res = await fetch(gasUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      redirect: "follow"
    });
    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = { ok: res.ok };
    }
    if (data.spreadsheetUrl && data.spreadsheetUrl !== state.config.sheetUrl) {
      state.config.sheetUrl = data.spreadsheetUrl;
      await persistConfig();
      updateSyncStatusIndicator();
    }
    return { ok: data.ok !== false && res.ok, data };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function markTouched(id) {
  if (id) state.touchedAt.set(String(id), Date.now());
}

function isUpsertAction(action) {
  return action === "add" || action === "update";
}

/** ほかの端末で削除済みだった品物を、この端末からも消す */
async function applyRemoteDeleted(id, { quiet = false } = {}) {
  const idx = state.items.findIndex((i) => i.id === id);
  if (idx === -1) return;
  const removed = state.items[idx];
  state.items.splice(idx, 1);
  await persistItems();
  renderAllViews();
  if (!quiet) showToast(`「${removed.text}」はほかの端末で削除されていました`);
}

async function sendToGAS(action, itemObj, extra = {}, options = { enqueueOnFail: true }) {
  const gasUrl = (state.config.gasUrl || "").trim();
  if (!gasUrl) return { ok: false, skipped: true };

  const payload = buildGasPayload(action, itemObj, extra);
  const id = payload.id;
  const ids = action === "bulk_delete" && Array.isArray(extra.ids) ? extra.ids.map(String) : [];

  // 送信中の品物は、同時に走る同期で古い内容に戻さない
  if (id && isUpsertAction(action)) state.inflightUpserts.set(id, (state.inflightUpserts.get(id) || 0) + 1);
  if (id && action === "delete") state.inflightDeletes.add(id);
  ids.forEach((d) => state.inflightDeletes.add(d));

  let res;
  try {
    res = await postPayloadToGas(payload);
  } finally {
    if (id && isUpsertAction(action)) {
      const n = (state.inflightUpserts.get(id) || 1) - 1;
      if (n <= 0) state.inflightUpserts.delete(id);
      else state.inflightUpserts.set(id, n);
    }
    if (id && action === "delete") state.inflightDeletes.delete(id);
    ids.forEach((d) => state.inflightDeletes.delete(d));
  }

  if (!res.ok && options.enqueueOnFail && action !== "ping") {
    state.pendingOps.push({ opId: generateId(), action, payload, createdAt: new Date().toISOString() });
    await persistPendingOps();
  }
  if (res.ok && res.data && res.data.deleted === true && id) {
    await applyRemoteDeleted(id);
  }
  return res;
}

let flushPromise = null;
function flushPendingOps() {
  // 同時に 2 回走らせない（同じ変更を二重に送らない）
  if (!flushPromise) {
    flushPromise = flushPendingOpsInner().finally(() => {
      flushPromise = null;
    });
  }
  return flushPromise;
}

async function flushPendingOpsInner() {
  if (!state.config.gasUrl || state.pendingOps.length === 0) return { flushed: 0 };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return { flushed: 0 };

  let flushed = 0;
  const queue = state.pendingOps.slice();
  const done = new Set();
  const remoteDeleted = [];

  for (const op of queue) {
    const res = await postPayloadToGas(op.payload);
    if (!res.ok) break; // 通信できないときは順番を保ったまま止める
    flushed++;
    done.add(op.opId);
    const id = op.payload && op.payload.id;
    if (res.data && res.data.deleted === true && id) {
      remoteDeleted.push(id);
    } else if (id && isUpsertAction(op.action)) {
      const target = state.items.find((it) => it.id === id);
      if (target) target.synced = true;
    }
  }

  // 送っている間に増えた分は残す
  state.pendingOps = state.pendingOps.filter((op) => !done.has(op.opId));
  for (const id of remoteDeleted) await applyRemoteDeleted(id, { quiet: true });
  await persistItems();
  await persistPendingOps();
  return { flushed };
}

/** シートの 1 行をアプリの品物の形にする（古い版のシート側の名前も読む） */
function itemFromSheetRow(r) {
  const textVal = String(r.text || r.item || r.name || "").trim();
  if (!textVal) return null;
  const st = String(r.status || "").trim();
  const completed =
    typeof r.completed === "boolean" ? r.completed : st === "買物済" || st === "購入済" || st === "完了" || st === "TRUE" || st === "true";
  const rawDue = String(r.dueDate || r.due || "").trim();
  return {
    id: String(r.id || generateId()),
    text: textVal,
    quantity: normalizeNumericQuantity(r.quantity || r.qty || ""),
    note: String(r.note || r.memo || "").trim(),
    dueDate: rawDue === "指定なし" ? "" : rawDue,
    author: String(r.author || r.user || state.config.authors[0]),
    completed,
    createdAt: r.createdAt || r.timestamp || new Date().toISOString(),
    updatedAt: r.updatedAt || r.timestamp || new Date().toISOString(),
    synced: true
  };
}

/**
 * シートの一覧と、この端末の品物を合わせる。
 * この端末で「まだ送れていない」「送っている途中」「一覧を取りに行ったあとに変えた」品物は、
 * シートの古い内容で上書きしない（タップした直後にチェックが戻る問題の対策）。
 */
function mergeServerItems(serverRows, fetchStartedAt) {
  const pendingUpsertIds = new Set();
  const pendingDeleteIds = new Set();
  state.pendingOps.forEach((op) => {
    if (op.action === "delete" && op.payload?.id) {
      const idStr = String(op.payload.id);
      pendingUpsertIds.delete(idStr);
      pendingDeleteIds.add(idStr);
    } else if (op.action === "bulk_delete" && Array.isArray(op.payload?.ids)) {
      op.payload.ids.forEach((did) => {
        pendingUpsertIds.delete(String(did));
        pendingDeleteIds.add(String(did));
      });
    } else if (op.payload?.id) {
      const idStr = String(op.payload.id);
      pendingDeleteIds.delete(idStr);
      pendingUpsertIds.add(idStr);
    }
  });

  const localMap = new Map(state.items.map((it) => [it.id, it]));
  const touchedSinceFetch = (id) => (state.touchedAt.get(id) || 0) >= fetchStartedAt;
  const keepLocal = (id) => {
    const local = localMap.get(id);
    if (!local) return false;
    return pendingUpsertIds.has(id) || state.inflightUpserts.has(id) || local.synced === false || touchedSinceFetch(id);
  };
  const dropServer = (id) =>
    pendingDeleteIds.has(id) || state.inflightDeletes.has(id) || (touchedSinceFetch(id) && !localMap.has(id));

  const merged = new Map();
  serverRows.forEach((r) => {
    const it = itemFromSheetRow(r);
    if (!it || dropServer(it.id)) return;
    merged.set(it.id, keepLocal(it.id) ? localMap.get(it.id) : it);
  });
  // シートにまだ無い、この端末だけの変更も残す
  state.items.forEach((local) => {
    if (!merged.has(local.id) && keepLocal(local.id) && !pendingDeleteIds.has(local.id)) merged.set(local.id, local);
  });
  return Array.from(merged.values());
}

/** 送り忘れ（未送信で、控えにも無い品物）をもう一度送る列に入れる */
async function enqueueOrphanedLocalChanges() {
  const queued = new Set(state.pendingOps.map((op) => op.payload && op.payload.id).filter(Boolean));
  let added = 0;
  state.items.forEach((it) => {
    if (it.synced === false && !queued.has(it.id) && !state.inflightUpserts.has(it.id)) {
      state.pendingOps.push({ opId: generateId(), action: "update", payload: buildGasPayload("update", it), createdAt: new Date().toISOString() });
      added++;
    }
  });
  if (added > 0) await persistPendingOps();
  return added;
}

async function syncFromGAS({ silent = false } = {}) {
  const gasUrl = (state.config.gasUrl || "").trim();
  if (!gasUrl || state.isSyncing) return { ok: false, skipped: true };

  state.isSyncing = true;
  const syncIcon = $("list-sync-icon");
  if (syncIcon) syncIcon.classList.add("animate-spin");

  try {
    if (state.pendingOps.length > 0) await flushPendingOps();

    const fetchStartedAt = Date.now();
    const res = await fetch(gasGetUrl(gasUrl), { method: "GET", redirect: "follow" });
    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new Error("GAS からの応答を JSON として読めませんでした");
    }
    if (!res.ok || data.ok === false || !Array.isArray(data.items)) throw new Error(data.error || "GAS 同期に失敗しました");

    if (data.spreadsheetUrl && data.spreadsheetUrl !== state.config.sheetUrl) {
      state.config.sheetUrl = data.spreadsheetUrl;
      await persistConfig();
    }

    state.items = mergeServerItems(data.items, fetchStartedAt);
    state.lastSyncAt = Date.now();
    await persistItems();
    renderAllViews();

    if ((await enqueueOrphanedLocalChanges()) > 0) flushPendingOps().then(() => renderAllViews());

    if (!silent) showToast("スプレッドシートと同期しました");
    return { ok: true, count: state.items.length, sheetName: data.sheetName || "", migrated: data.migrated || "", version: data.version || "" };
  } catch (err) {
    if (!silent) showToast("同期できませんでした（電波・URL・公開設定を確認してください）");
    return { ok: false, error: String(err) };
  } finally {
    state.isSyncing = false;
    if (syncIcon) syncIcon.classList.remove("animate-spin");
    updateSyncStatusIndicator();
  }
}

/** 画面に戻ったときなど、少し時間があいていれば同期する */
function maybeAutoSync() {
  if (!state.config.gasUrl) return;
  if (document.visibilityState === "hidden") return;
  if (Date.now() - state.lastSyncAt < AUTO_SYNC_MIN_GAP_MS) return;
  syncFromGAS({ silent: true });
}

function updateListPolling() {
  const shouldPoll = state.activeTab === "list" && Boolean(state.config.gasUrl) && document.visibilityState !== "hidden";
  if (shouldPoll && !state.listPollTimer) {
    state.listPollTimer = setInterval(maybeAutoSync, LIST_POLL_MS);
  } else if (!shouldPoll && state.listPollTimer) {
    clearInterval(state.listPollTimer);
    state.listPollTimer = null;
  }
}

/** 端末内の全品物をシートへまとめて反映 */
async function pushAllItemsToGAS({ silent = false } = {}) {
  const gasUrl = (state.config.gasUrl || "").trim();
  if (!gasUrl) {
    if (!silent) showToast("先に GAS ウェブアプリ URL を設定してください");
    return { ok: false };
  }
  if (state.items.length === 0) {
    if (!silent) showToast("送る品物が端末内にありません");
    return { ok: true, pushed: 0 };
  }
  const payloadItems = state.items.map((it) => buildGasPayload("add", it));
  const res = await sendToGAS("sync_all", null, { items: payloadItems }, { enqueueOnFail: false });
  if (res.ok) {
    state.items.forEach((it) => {
      it.synced = true;
    });
    state.pendingOps = [];
    await persistItems();
    await persistPendingOps();
    renderAllViews();
    if (!silent) showToast(`端末内の ${state.items.length} 件をスプレッドシートへ反映しました`);
    return { ok: true, pushed: state.items.length, data: res.data };
  }
  if (!silent) showToast(`一括反映できませんでした（GAS を v${GAS_EXPECTED_VERSION} で再デプロイしてください）`);
  return { ok: false };
}

/* =====================================================================
 * トースト・小窓（モーダル）
 * ===================================================================== */
function showToast(message, options = {}) {
  const container = $("toast-container");
  if (!container) return;
  while (container.children.length >= 2) container.firstElementChild.remove();

  const toast = document.createElement("div");
  toast.className = "pointer-events-auto max-w-md w-full bg-slate-900/95 text-white rounded-2xl shadow-lg px-4 py-3 flex items-center justify-between gap-3 text-sm font-medium transition-all duration-200";
  const msgSpan = document.createElement("span");
  msgSpan.className = "leading-snug";
  msgSpan.textContent = message;
  toast.appendChild(msgSpan);

  if (options.actionLabel && typeof options.onAction === "function") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shrink-0 px-3 min-h-[40px] rounded-xl bg-white/15 hover:bg-white/25 font-bold text-rose-100";
    btn.textContent = options.actionLabel;
    btn.addEventListener("click", () => {
      options.onAction();
      toast.remove();
    });
    toast.appendChild(btn);
  }

  container.appendChild(toast);
  const duration = options.duration || (options.actionLabel ? 5000 : 2800);
  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(8px)";
    setTimeout(() => toast.remove(), 220);
  }, duration);
}

function openModal(id, focusEl) {
  const modal = $(id);
  if (!modal) return;
  if (!document.querySelector(".modal:not(.hidden)")) state.lastFocusBeforeModal = document.activeElement;
  modal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  const target = focusEl || modal.querySelector("input:not([type=hidden]), select, textarea, button");
  if (target) setTimeout(() => target.focus({ preventScroll: true }), 30);
}

function closeModal(id) {
  const modal = $(id);
  if (!modal || modal.classList.contains("hidden")) return;
  modal.classList.add("hidden");
  if (!document.querySelector(".modal:not(.hidden)")) {
    document.body.classList.remove("modal-open");
    const back = state.lastFocusBeforeModal;
    state.lastFocusBeforeModal = null;
    if (back && typeof back.focus === "function" && document.contains(back)) back.focus({ preventScroll: true });
  }
}

let confirmResolver = null;
function showConfirmModal(title, message, okLabel = "実行する") {
  $("confirm-modal-title").textContent = title;
  $("confirm-modal-message").textContent = message;
  $("confirm-modal-ok").textContent = okLabel;
  openModal("confirm-modal", $("confirm-modal-cancel"));
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function closeConfirmModal(result) {
  closeModal("confirm-modal");
  if (confirmResolver) {
    const r = confirmResolver;
    confirmResolver = null;
    r(result);
  }
}

/* =====================================================================
 * 画面の描画
 * ===================================================================== */
function switchTab(tabName) {
  state.activeTab = tabName;
  const isList = tabName === "list";
  $("tab-input-view").classList.toggle("hidden", isList);
  $("tab-list-view").classList.toggle("hidden", !isList);
  const navInput = $("nav-tab-input");
  const navList = $("nav-tab-list");
  navInput.classList.toggle("nav-active", !isList);
  navInput.classList.toggle("text-slate-500", isList);
  navList.classList.toggle("nav-active", isList);
  navList.classList.toggle("text-slate-500", !isList);
  if (isList) {
    navList.setAttribute("aria-current", "page");
    navInput.removeAttribute("aria-current");
    renderShoppingList();
    maybeAutoSync();
  } else {
    navInput.setAttribute("aria-current", "page");
    navList.removeAttribute("aria-current");
    renderRecentList();
  }
  window.scrollTo(0, 0);
  updateListPolling();
}

function toggleClearInputBtn() {
  $("clear-input-btn").classList.toggle("hidden", $("item-input").value.length === 0);
}

/* ---------- 数量のボタン（− 数 ＋） ---------- */
function setQty(targetId, value) {
  const input = $(targetId);
  const n = Math.max(0, Math.min(QTY_MAX, Number(value) || 0));
  input.value = n > 0 ? String(n) : "";
  const stepper = document.querySelector(`.qty-stepper[data-qty-target="${targetId}"]`);
  if (stepper) {
    stepper.querySelector("output").textContent = n > 0 ? `${n}` : "指定なし";
    stepper.querySelector(".qty-minus").disabled = n === 0;
    stepper.querySelector(".qty-minus").classList.toggle("opacity-40", n === 0);
  }
  if (targetId === "qty-input") updateDetailsSummary();
}

function setDetailsOpen(open) {
  $("details-panel").classList.toggle("hidden", !open);
  $("details-toggle").setAttribute("aria-expanded", String(open));
  $("details-chevron").classList.toggle("rotate-180", open);
  updateDetailsSummary();
}

function setAuthorPanelOpen(open) {
  $("author-panel").classList.toggle("hidden", !open);
  $("author-chip").setAttribute("aria-expanded", String(open));
}

/** たたんでいるときに、選んだ数量・期限・メモを 1 行で見せる */
function updateDetailsSummary() {
  const el = $("details-summary");
  if (!el) return;
  const parts = [];
  const qty = $("qty-input").value;
  if (qty) parts.push(`数量 ${qty}`);
  const due = getDueDateFromMode(state.selectedDueMode, $("custom-date-input").value);
  if (due) parts.push(`${formatShortMD(due)}まで`);
  if ($("note-input").value.trim()) parts.push("メモあり");
  const panelOpen = !$("details-panel").classList.contains("hidden");
  el.textContent = parts.length ? `選択中：${parts.join("・")}` : "";
  el.classList.toggle("hidden", panelOpen || parts.length === 0);
}

function updateDueButtonsUI() {
  const wrap = $("custom-date-wrap");
  const dateInput = $("custom-date-input");
  if (state.selectedDueMode === "custom") {
    wrap.classList.remove("hidden");
    if (!dateInput.value) dateInput.value = formatYMD(new Date());
  } else {
    wrap.classList.add("hidden");
  }
  document.querySelectorAll(".due-mode-btn").forEach((btn) => {
    const isActive = btn.getAttribute("data-due-mode") === state.selectedDueMode;
    btn.setAttribute("aria-pressed", String(isActive));
    btn.classList.toggle("chip-active", isActive);
    btn.classList.toggle("chip-inactive", !isActive);
  });
  updateDetailsSummary();
}

function updateAuthorButtonsUI() {
  const names = [state.config.authors[0] || "自分", state.config.authors[1] || "パートナー"];
  [0, 1].forEach((i) => {
    $(`author-label-${i}`).textContent = names[i];
    const btn = $(`author-btn-${i}`);
    const isActive = state.selectedAuthorIdx === i;
    btn.setAttribute("aria-pressed", String(isActive));
    btn.classList.toggle("chip-active", isActive);
    btn.classList.toggle("chip-inactive", !isActive);
  });
  $("author-chip-name").textContent = names[state.selectedAuthorIdx] || names[0];
}

function updateSettingsUI() {
  document.querySelectorAll(".theme-btn").forEach((btn) => {
    const isActive = btn.getAttribute("data-theme") === state.config.theme;
    btn.setAttribute("aria-pressed", String(isActive));
    btn.classList.toggle("chip-active", isActive);
    btn.classList.toggle("chip-inactive", !isActive);
  });
  const autoBtn = document.querySelector('.theme-btn[data-theme="auto"]');
  if (autoBtn) autoBtn.textContent = `自動(${SEASON_THEMES[resolveSeasonKey("auto")].label})`;
  const motion = $("motion-toggle");
  if (motion) motion.checked = state.config.motion !== false;
}

function updateSyncStatusIndicator() {
  const hasGas = Boolean((state.config.gasUrl || "").trim());
  const hasSheet = Boolean((state.config.sheetUrl || "").trim());
  const pendingCount = state.pendingOps.length;

  const badge = $("sync-badge");
  const dot = $("sync-badge-dot");
  if (hasGas) {
    badge.classList.remove("hidden");
    const warn = pendingCount > 0;
    badge.className = `inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold border ${
      warn ? "bg-amber-50 text-amber-800 border-amber-200" : "bg-emerald-50 text-emerald-800 border-emerald-200"
    }`;
    dot.className = `w-1.5 h-1.5 rounded-full ${warn ? "bg-amber-500" : "bg-emerald-500"}`;
    $("sync-badge-text").textContent = warn ? `未送信 ${pendingCount}` : "同期済み";
    $("list-sync-btn").classList.remove("hidden");
    $("admin-sync-status").textContent = warn
      ? `連携設定済み（未送信の変更が ${pendingCount} 件あります）`
      : "Google スプレッドシートと双方向に連携中";
  } else {
    // 未連携は目立たせる（入れた品物がほかの端末に届かないことに気づけるように。2026-12-20）
    badge.className = "inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold border bg-rose-50 text-rose-800 border-rose-200";
    dot.className = "w-1.5 h-1.5 rounded-full bg-rose-600";
    $("sync-badge-text").textContent = "未連携（この端末だけ）";
    $("list-sync-btn").classList.add("hidden");
    $("admin-sync-status").textContent = "未連携（端末内保存モードで動作中）";
  }

  const sheetLink = $("list-sheet-link");
  if (hasSheet) {
    sheetLink.href = state.config.sheetUrl;
    sheetLink.classList.remove("hidden");
  } else {
    sheetLink.classList.add("hidden");
  }

  $("pending-ops-box").classList.toggle("hidden", pendingCount === 0);
  $("pending-ops-count").textContent = String(pendingCount);
}

function updateNavBadges() {
  const pendingItems = state.items.filter((i) => !i.completed);
  const pendingCount = pendingItems.length;
  const completedCount = state.items.length - pendingCount;

  const navBadge = $("nav-pending-badge");
  navBadge.textContent = pendingCount > 99 ? "99+" : String(pendingCount);
  navBadge.classList.toggle("hidden", pendingCount === 0);

  $("list-stat-pending").textContent = String(pendingCount);
  $("list-stat-completed").textContent = String(completedCount);

  const todayYmd = formatYMD(new Date());
  const urgentCount = pendingItems.filter((i) => i.dueDate && i.dueDate <= todayYmd).length;
  $("list-urgent-count").textContent = String(urgentCount);
  $("list-urgent-badge").classList.toggle("hidden", urgentCount === 0);

  const progressWrap = $("shopping-progress-wrap");
  if (state.items.length > 0) {
    const pct = Math.round((completedCount / state.items.length) * 100);
    $("shopping-progress-bar").style.width = `${pct}%`;
    $("shopping-progress-text").textContent = `${completedCount}/${state.items.length} 済み`;
    progressWrap.classList.remove("hidden");
  } else {
    progressWrap.classList.add("hidden");
  }

  $("clear-completed-text").textContent = `買物済 ${completedCount} 件を整理`;
  $("clear-completed-btn").classList.toggle("hidden", completedCount === 0);
}

/** 重複買い防止：入力中の品物がすでに未購入にあれば知らせる */
function checkDuplicateItemWarning() {
  const box = $("duplicate-warning");
  const raw = ($("item-input").value || "").trim();
  if (!raw) {
    box.classList.add("hidden");
    return;
  }
  const normInput = normalizeForMatch(raw);
  const matches = state.items.filter((item) => {
    if (item.completed) return false;
    const normExisting = normalizeForMatch(item.text);
    if (!normExisting) return false;
    return normExisting === normInput || (normInput.length >= 2 && (normExisting.includes(normInput) || normInput.includes(normExisting)));
  });
  if (matches.length === 0) {
    box.classList.add("hidden");
    return;
  }
  const labels = matches.slice(0, 2).map((m) => `「${m.text}${m.quantity ? `（数量 ${m.quantity}）` : ""}」`);
  const more = matches.length > 2 ? ` ほか${matches.length - 2}件` : "";
  $("duplicate-warning-text").textContent = `未購入にもう ${labels.join("・")}${more} があります`;
  box.classList.remove("hidden");
}

/** 未購入リストを LINE などに貼れる文にしてコピー */
async function handleCopyListText() {
  const pending = state.items
    .filter((i) => !i.completed)
    .sort((a, b) => {
      const da = a.dueDate || "9999-99-99";
      const db = b.dueDate || "9999-99-99";
      if (da !== db) return da.localeCompare(db);
      return parseTimeMs(b.createdAt) - parseTimeMs(a.createdAt);
    });
  if (pending.length === 0) {
    showToast("コピーできる未購入の品物がありません");
    return;
  }
  const lines = ["【買い物リスト】"];
  pending.forEach((item) => {
    let line = `・${item.text}`;
    if (item.quantity) line += ` ×${item.quantity}`;
    const dueInfo = getDueBadgeInfo(item.dueDate);
    if (dueInfo) line += ` [${dueInfo.label}]`;
    lines.push(line);
    if (item.note) lines.push(`　└ ${item.note.replace(/\n+/g, " / ")}`);
  });
  const ok = await copyText(lines.join("\n"));
  showToast(ok ? `未購入 ${pending.length} 件をコピーしました（LINE などに貼れます）` : "コピーできませんでした");
}

function renderRecentList() {
  const container = $("recent-list-container");
  container.innerHTML = "";
  const recent = [...state.items].sort((a, b) => parseTimeMs(b.createdAt) - parseTimeMs(a.createdAt)).slice(0, 4);
  if (recent.length === 0) {
    container.innerHTML = `<p class="text-sm text-slate-500 text-center py-3">まだ登録がありません</p>`;
    return;
  }
  recent.forEach((item) => {
    const row = document.createElement("div");
    row.className = "flex items-center justify-between gap-2 bg-slate-50/85 rounded-2xl pl-3.5 pr-2 py-2 border border-slate-100";

    const left = document.createElement("div");
    left.className = "min-w-0 flex-1";
    const name = document.createElement("p");
    name.className = `text-base font-semibold truncate ${item.completed ? "line-through text-slate-500" : "text-slate-800"}`;
    name.textContent = item.quantity ? `${item.text} ×${item.quantity}` : item.text;
    left.appendChild(name);

    const meta = document.createElement("p");
    meta.className = "text-xs text-slate-500 truncate";
    const dueInfo = getDueBadgeInfo(item.dueDate);
    meta.textContent = [dueInfo ? dueInfo.label : "", item.author || ""].filter(Boolean).join("・");
    if (meta.textContent) left.appendChild(meta);

    const statusBtn = document.createElement("button");
    statusBtn.type = "button";
    statusBtn.className = `shrink-0 min-h-[40px] text-sm font-bold px-3 rounded-xl border transition-colors ${
      item.completed ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-white border-slate-200 text-slate-600"
    }`;
    statusBtn.textContent = item.completed ? "買物済" : "未購入";
    statusBtn.setAttribute("aria-label", `${item.text}：${item.completed ? "未購入に戻す" : "買物済にする"}`);
    statusBtn.addEventListener("click", () => toggleItemCompleted(item.id));

    row.appendChild(left);
    row.appendChild(statusBtn);
    container.appendChild(row);
  });
}

function updateFilterButtonsUI() {
  document.querySelectorAll(".filter-btn").forEach((btn) => {
    const isActive = btn.getAttribute("data-filter") === state.filterStatus;
    btn.setAttribute("aria-pressed", String(isActive));
    btn.className = `filter-btn rounded-xl min-h-[40px] text-sm font-bold transition-all ${
      isActive ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-800"
    }`;
  });
}

function setSearchOpen(open) {
  $("search-row").classList.toggle("hidden", !open);
  $("search-toggle-btn").setAttribute("aria-expanded", String(open));
  $("search-toggle-btn").classList.toggle("bg-slate-100", open);
  if (open) setTimeout(() => $("list-search-input").focus(), 30);
}

function renderShoppingList() {
  updateFilterButtonsUI();
  const container = $("shopping-list-container");
  const emptyEl = $("list-empty-state");
  container.innerHTML = "";

  const q = normalizeForMatch(state.searchQuery);
  const filtered = state.items.filter((item) => {
    if (state.filterStatus === "pending" && item.completed) return false;
    if (state.filterStatus === "completed" && !item.completed) return false;
    if (q) {
      const hay = normalizeForMatch(`${item.text} ${item.quantity || ""} ${item.note || ""} ${item.author || ""}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (state.filterStatus === "all" && a.completed !== b.completed) return a.completed ? 1 : -1;
    if (state.sortBy === "due") {
      const da = a.dueDate || "9999-99-99";
      const db = b.dueDate || "9999-99-99";
      if (da !== db) return da.localeCompare(db);
      return parseTimeMs(b.createdAt) - parseTimeMs(a.createdAt);
    }
    if (state.sortBy === "oldest") return parseTimeMs(a.createdAt) - parseTimeMs(b.createdAt);
    return parseTimeMs(b.createdAt) - parseTimeMs(a.createdAt);
  });

  if (filtered.length === 0) {
    emptyEl.classList.remove("hidden");
    const goInputBtn = $("empty-go-input-btn");
    const allCompleted = state.items.length > 0 && state.items.every((i) => i.completed);
    if (state.items.length === 0) {
      $("empty-state-icon").textContent = "🧺";
      $("empty-state-title").textContent = "買い物リストは空です";
      $("empty-state-sub").textContent = "「入力する」から買いたいものを追加できます";
      goInputBtn.classList.remove("hidden");
    } else if (state.filterStatus === "pending" && !state.searchQuery && allCompleted) {
      $("empty-state-icon").textContent = "🎉";
      $("empty-state-title").textContent = "お買い物完了！お疲れさまでした";
      $("empty-state-sub").textContent = "買物済の品物は「買物済」で確認・整理できます";
      goInputBtn.classList.remove("hidden");
    } else {
      $("empty-state-icon").textContent = "🔍";
      $("empty-state-title").textContent = "条件に合う品物がありません";
      $("empty-state-sub").textContent = "絞り込みや検索の言葉を変えてみてください";
      goInputBtn.classList.add("hidden");
    }
    return;
  }
  emptyEl.classList.add("hidden");

  filtered.forEach((item) => container.appendChild(buildItemCard(item)));
}

/** 品物のカード：左の丸で買物済、ほかの部分で編集 */
function buildItemCard(item) {
  const li = document.createElement("li");
  li.className = `bg-white/90 backdrop-blur-md rounded-3xl border shadow-sm flex items-stretch transition-all ${
    item.completed ? "border-slate-100 opacity-80" : "border-white"
  }`;

  const checkBtn = document.createElement("button");
  checkBtn.type = "button";
  checkBtn.className = "shrink-0 w-14 flex items-center justify-center rounded-l-3xl active:scale-90 transition-transform";
  checkBtn.setAttribute("role", "checkbox");
  checkBtn.setAttribute("aria-checked", String(Boolean(item.completed)));
  checkBtn.setAttribute("aria-label", `${item.text}を${item.completed ? "未購入に戻す" : "買物済にする"}`);
  const circle = document.createElement("span");
  circle.className = `w-8 h-8 rounded-full border-2 flex items-center justify-center ${
    item.completed ? "bg-emerald-500 border-emerald-500 text-white" : "border-slate-400 bg-white"
  }`;
  if (item.completed) {
    circle.innerHTML = `<svg class="w-5 h-5" fill="none" stroke="currentColor" stroke-width="3" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M4.5 12.75l6 6 9-13.5"/></svg>`;
  }
  checkBtn.appendChild(circle);
  checkBtn.addEventListener("click", () => toggleItemCompleted(item.id));

  const body = document.createElement("button");
  body.type = "button";
  body.className = "min-w-0 flex-1 text-left py-3 pr-3 flex items-center gap-2 rounded-r-3xl";
  body.setAttribute("aria-label", `${item.text}を編集`);
  body.addEventListener("click", () => openEditItemModal(item.id));

  const content = document.createElement("span");
  content.className = "min-w-0 flex-1 block";

  const titleRow = document.createElement("span");
  titleRow.className = "flex items-baseline flex-wrap gap-x-2 gap-y-1";
  const textEl = document.createElement("span");
  textEl.className = `text-base font-bold break-words leading-snug ${item.completed ? "line-through text-slate-500" : "text-slate-900"}`;
  textEl.textContent = item.text;
  titleRow.appendChild(textEl);
  if (item.quantity) {
    const qty = document.createElement("span");
    qty.className = `px-2 py-0.5 rounded-lg text-sm font-bold shrink-0 ${item.completed ? "bg-slate-100 text-slate-500" : "bg-slate-100 text-slate-800"}`;
    qty.textContent = `×${item.quantity}`;
    titleRow.appendChild(qty);
  }
  content.appendChild(titleRow);

  if (item.note) {
    const note = document.createElement("span");
    note.className = `block mt-1 text-sm leading-relaxed whitespace-pre-wrap break-words ${item.completed ? "text-slate-500" : "text-slate-700"}`;
    note.textContent = item.note;
    content.appendChild(note);
  }

  const dueInfo = getDueBadgeInfo(item.dueDate);
  if (dueInfo || item.author) {
    const meta = document.createElement("span");
    meta.className = "flex flex-wrap items-center gap-1.5 mt-1.5";
    if (dueInfo) {
      const due = document.createElement("span");
      due.className = `px-2 py-0.5 rounded-lg text-xs font-bold ${item.completed ? "bg-slate-100 text-slate-500" : dueInfo.cls}`;
      due.textContent = dueInfo.label;
      meta.appendChild(due);
    }
    if (item.author) {
      const author = document.createElement("span");
      author.className = "text-xs font-semibold text-slate-500";
      author.textContent = item.author;
      meta.appendChild(author);
    }
    content.appendChild(meta);
  }

  const chevron = document.createElement("span");
  chevron.className = "shrink-0 text-slate-400";
  chevron.setAttribute("aria-hidden", "true");
  chevron.innerHTML = `<svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5"/></svg>`;

  body.appendChild(content);
  body.appendChild(chevron);
  li.appendChild(checkBtn);
  li.appendChild(body);
  return li;
}

function renderAllViews() {
  updateAuthorButtonsUI();
  updateDueButtonsUI();
  updateSyncStatusIndicator();
  updateNavBadges();
  renderRecentList();
  renderShoppingList();
}

/* =====================================================================
 * 追加・買物済・編集・削除
 * ===================================================================== */
async function handleAddItem(e) {
  if (e) e.preventDefault();
  if (state.isSubmitting) return;

  const inputEl = $("item-input");
  const noteEl = $("note-input");
  const rawText = inputEl.value.trim();
  if (!rawText) {
    if (Date.now() - state.lastAddAt < 800) return; // 追加ボタンの二度押しは黙って無視
    showToast("買いたいものを入力してください");
    inputEl.focus();
    return;
  }

  // 二重送信の防止は「リストに入れるまで」だけ。保存やシートへの送信を待っている間も次の品物を入れられる
  state.isSubmitting = true;
  let newItem;
  try {
    const nowIso = new Date().toISOString();
    newItem = {
      id: generateId(),
      text: rawText,
      quantity: $("qty-input").value,
      note: noteEl.value.trim(),
      dueDate: getDueDateFromMode(state.selectedDueMode, $("custom-date-input").value),
      author: state.config.authors[state.selectedAuthorIdx] || "自分",
      completed: false,
      createdAt: nowIso,
      updatedAt: nowIso,
      synced: false
    };
    state.items.unshift(newItem);
    markTouched(newItem.id);

    // 続けて入れられるよう、品名とメモ・数量だけ消して入力欄に戻る（期限と入力者は残す）
    inputEl.value = "";
    noteEl.value = "";
    setQty("qty-input", 0);
    toggleClearInputBtn();
    checkDuplicateItemWarning();
    inputEl.focus({ preventScroll: true });

    renderAllViews();
  } finally {
    state.isSubmitting = false;
    state.lastAddAt = Date.now();
  }
  await persistItems();

  const label = newItem.quantity ? `${newItem.text}（数量 ${newItem.quantity}）` : newItem.text;
  if (state.config.gasUrl) {
    const res = await sendToGAS("add", newItem);
    if (res.ok) {
      newItem.synced = true;
      await persistItems();
      renderAllViews();
      showToast(`「${label}」を追加しました`);
    } else {
      showToast(`「${label}」を端末に保存しました（つながったら自動で送ります）`);
    }
  } else {
    showToast(`「${label}」を追加しました`, { actionLabel: "リストを見る", onAction: () => switchTab("list") });
  }
}

async function sendItemUpdate(target) {
  if (!state.config.gasUrl) return { ok: false, skipped: true };
  const res = await sendToGAS("update", target);
  if (res.ok && !(res.data && res.data.deleted) && state.items.includes(target)) {
    target.synced = true;
    await persistItems();
    renderAllViews();
  }
  return res;
}

async function toggleItemCompleted(id, { silentUndo = false } = {}) {
  const target = state.items.find((i) => i.id === id);
  if (!target) return;

  target.completed = !target.completed;
  target.updatedAt = new Date().toISOString();
  target.synced = false;
  markTouched(id);
  await persistItems();
  renderAllViews();

  if (!silentUndo) {
    showToast(target.completed ? `「${target.text}」を買物済にしました` : `「${target.text}」を未購入に戻しました`, {
      actionLabel: "元に戻す",
      duration: 4000,
      onAction: () => toggleItemCompleted(id, { silentUndo: true })
    });
  }
  await sendItemUpdate(target);
}

function openEditItemModal(id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) return;
  $("edit-item-id").value = item.id;
  $("edit-item-text").value = item.text;
  setQty("edit-item-qty", Number(normalizeNumericQuantity(item.quantity || "")) || 0);
  $("edit-item-note").value = item.note || "";
  $("edit-item-due").value = item.dueDate || "";
  $("edit-item-completed").checked = Boolean(item.completed);

  const authorSelect = $("edit-item-author");
  authorSelect.innerHTML = "";
  const options = [...state.config.authors];
  if (item.author && !options.includes(item.author)) options.push(item.author);
  options.forEach((name) => {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    if (name === item.author) opt.selected = true;
    authorSelect.appendChild(opt);
  });
  openModal("edit-item-modal", $("edit-item-text"));
}

function closeEditItemModal() {
  closeModal("edit-item-modal");
}

async function handleSaveEditItem(e) {
  e.preventDefault();
  const id = $("edit-item-id").value;
  const text = $("edit-item-text").value.trim();
  if (!text) return;
  const target = state.items.find((i) => i.id === id);
  if (!target) return;

  target.text = text;
  target.quantity = $("edit-item-qty").value;
  target.note = $("edit-item-note").value.trim();
  target.dueDate = $("edit-item-due").value;
  target.author = $("edit-item-author").value;
  target.completed = $("edit-item-completed").checked;
  target.updatedAt = new Date().toISOString();
  target.synced = false;
  markTouched(id);

  closeEditItemModal();
  await persistItems();
  renderAllViews();

  if (state.config.gasUrl) {
    const res = await sendItemUpdate(target);
    if (res.ok && !(res.data && res.data.deleted)) showToast("変更を保存しました");
    else if (!res.ok) showToast("変更を端末に保存しました（つながったら自動で送ります）");
  } else {
    showToast("変更を保存しました");
  }
}

async function deleteItem(id) {
  const idx = state.items.findIndex((i) => i.id === id);
  if (idx === -1) return;

  const removed = { ...state.items[idx] };
  state.items.splice(idx, 1);
  markTouched(id);
  await persistItems();
  renderAllViews();

  // 削除の送信は先に始め、「元に戻す」はその完了を待ってから追加し直す（順番が逆になると行が消えるため）
  const deleteSent = state.config.gasUrl ? sendToGAS("delete", removed) : Promise.resolve(null);

  const label = removed.quantity ? `${removed.text}（数量 ${removed.quantity}）` : removed.text;
  showToast(`「${label}」を削除しました`, {
    actionLabel: "元に戻す",
    onAction: async () => {
      await deleteSent;
      removed.updatedAt = new Date().toISOString();
      removed.synced = false;
      state.items.splice(Math.min(idx, state.items.length), 0, removed);
      markTouched(id);
      await persistItems();
      renderAllViews();
      if (state.config.gasUrl) {
        const res = await sendToGAS("add", removed);
        if (res.ok) {
          removed.synced = true;
          await persistItems();
          renderAllViews();
        }
      }
      showToast("削除を取り消しました");
    }
  });
  await deleteSent;
}

async function handleClearCompleted() {
  const completedItems = state.items.filter((i) => i.completed);
  if (completedItems.length === 0) return;
  const ok = await showConfirmModal("買物済をまとめて整理", `買物済の品物 ${completedItems.length} 件を削除します。よろしいですか？`, "削除する");
  if (!ok) return;

  const ids = completedItems.map((i) => i.id);
  ids.forEach(markTouched);
  state.items = state.items.filter((i) => !i.completed);
  await persistItems();
  renderAllViews();
  showToast(`買物済 ${completedItems.length} 件を整理しました`);
  if (state.config.gasUrl) await sendToGAS("bulk_delete", null, { ids });
}

/* =====================================================================
 * 設定（季節・背景の動き・入力者の名前）
 * ===================================================================== */
function openSettingsModal() {
  $("author-name-0").value = state.config.authors[0] || "自分";
  $("author-name-1").value = state.config.authors[1] || "パートナー";
  updateSettingsUI();
  openModal("settings-modal", $("close-settings-modal-btn"));
}

async function handleSaveAuthors(e) {
  e.preventDefault();
  const n0 = $("author-name-0").value.trim();
  const n1 = $("author-name-1").value.trim();
  if (!n0 || !n1) {
    showToast("名前を 2 人分入れてください");
    return;
  }
  state.config.authors = [n0, n1];
  updateAuthorButtonsUI();
  closeModal("settings-modal");
  showToast("入力者の名前を保存しました");
  await persistConfig();
}

/* =====================================================================
 * 連携・管理（管理する人向け）
 * ===================================================================== */
function openAdminModal() {
  $("gas-url-input").value = state.config.gasUrl || "";
  $("sheet-url-input").value = state.config.sheetUrl || "";
  updateSyncStatusIndicator();
  openModal("admin-modal", $("close-admin-modal-btn"));
}

function closeAdminModal() {
  closeModal("admin-modal");
}

let gasSourceCache = null;
async function loadGasSource() {
  if (gasSourceCache) return gasSourceCache;
  try {
    const res = await fetch("gas/Code.gs", { cache: "no-cache" });
    if (!res.ok) throw new Error(String(res.status));
    gasSourceCache = await res.text();
  } catch (_) {
    gasSourceCache = null;
  }
  return gasSourceCache;
}

function isSpreadsheetUrlMistake(url) {
  return url.includes("docs.google.com/spreadsheets");
}

async function handleSaveAdminConfig() {
  const rawGasUrl = $("gas-url-input").value.trim();
  if (rawGasUrl && isSpreadsheetUrlMistake(rawGasUrl)) {
    $("admin-sync-status").textContent = "⚠️ ここにはスプレッドシートの URL ではなく、Apps Script のデプロイ URL（/exec）を入れてください";
    showToast("GAS のウェブアプリ URL（/exec）を入れてください");
    return;
  }
  state.config.gasUrl = rawGasUrl;
  state.config.sheetUrl = $("sheet-url-input").value.trim();
  await persistConfig();
  updateSyncStatusIndicator();
  updateListPolling();
  showToast("連携設定を保存しました");
}

async function handleTestAndSyncGas() {
  const gasUrl = $("gas-url-input").value.trim();
  const statusEl = $("admin-sync-status");
  if (!gasUrl) {
    showToast("GAS ウェブアプリ URL を入れてください");
    return;
  }
  if (isSpreadsheetUrlMistake(gasUrl)) {
    statusEl.textContent = "⚠️ ここにはスプレッドシートの URL ではなく、Apps Script で発行した /exec の URL を入れてください";
    showToast("GAS のウェブアプリ URL（/exec）を入れてください");
    return;
  }
  state.config.gasUrl = gasUrl;
  state.config.sheetUrl = $("sheet-url-input").value.trim();
  await persistConfig();
  statusEl.textContent = "接続テスト中...";

  const pingRes = await sendToGAS("ping", null, {}, { enqueueOnFail: false });
  if (!pingRes.ok) {
    statusEl.textContent = "接続できませんでした：URL と「全員」へのデプロイ設定を確認してください";
    showToast("接続テストに失敗しました");
    updateSyncStatusIndicator();
    return;
  }
  const d = pingRes.data || {};
  if (d.spreadsheetUrl) {
    state.config.sheetUrl = d.spreadsheetUrl;
    $("sheet-url-input").value = state.config.sheetUrl;
    await persistConfig();
  }

  // シートが空で、端末内に品物があるときは、どちらに合わせるか聞く
  if (Number(d.rowCount) === 0 && state.items.length > 0) {
    const pushNow = await showConfirmModal(
      "スプレッドシートが空です",
      `端末内に ${state.items.length} 件の品物があります。スプレッドシートへ送りますか？（キャンセルすると端末内を空のシートに合わせます）`,
      "シートへ送る"
    );
    if (pushNow) {
      const pushRes = await pushAllItemsToGAS({ silent: true });
      if (pushRes.ok) {
        statusEl.textContent = `接続＆送信できました（シート：${d.sheetName || "1枚目"} / ${pushRes.pushed}件${d.migrated ? ` / ${d.migrated}` : ""}）`;
        showToast("スプレッドシートへ送ってつなぎました");
        updateSyncStatusIndicator();
        updateListPolling();
        return;
      }
    } else {
      state.items = [];
      state.pendingOps = [];
      await persistItems();
      await persistPendingOps();
    }
  }

  const syncRes = await syncFromGAS({ silent: true });
  if (syncRes.ok) {
    const migNote = d.migrated || syncRes.migrated ? ` / ${d.migrated || syncRes.migrated}` : "";
    const ver = d.version || syncRes.version || "";
    const verNote = ver ? ` v${ver}` : "";
    const oldNote = ver && ver !== GAS_EXPECTED_VERSION ? `（最新は v${GAS_EXPECTED_VERSION}。下のコードで再デプロイしてください）` : "";
    statusEl.textContent = `接続できました${verNote}（シート：${syncRes.sheetName || "1枚目"} / ${syncRes.count}件${migNote}）${oldNote}`;
    showToast("スプレッドシートとつなぎました");
  } else {
    statusEl.textContent = "送信はできましたが、一覧の取得でエラーになりました";
  }
  updateSyncStatusIndicator();
  updateListPolling();
}

/** 実データの転送テスト（送る → 読み戻して 6 項目を比べる → テスト行を消す） */
async function handleVerifyTransferToSheet() {
  const verifyBtn = $("verify-transfer-btn");
  const gasUrl = $("gas-url-input").value.trim();
  const resultBox = $("transfer-verify-result");
  const showBox = (type, htmlText) => {
    resultBox.className = "rounded-2xl border px-3.5 py-2.5 text-sm leading-relaxed space-y-1";
    const cls = {
      ok: ["bg-emerald-50", "border-emerald-200", "text-emerald-900"],
      warn: ["bg-amber-50", "border-amber-200", "text-amber-900"],
      err: ["bg-rose-50", "border-rose-200", "text-rose-900"],
      info: ["bg-slate-50", "border-slate-200", "text-slate-700"]
    }[type] || [];
    resultBox.classList.add(...cls);
    resultBox.innerHTML = htmlText;
  };

  if (!gasUrl) {
    showToast("先に GAS ウェブアプリ URL を入れてください");
    return;
  }
  if (isSpreadsheetUrlMistake(gasUrl)) {
    showBox("err", "<strong>URL の形が違います：</strong>スプレッドシートの URL ではなく、Apps Script のデプロイ URL（末尾 <code>/exec</code>）を入れてください。");
    return;
  }
  state.config.gasUrl = gasUrl;
  await persistConfig();
  verifyBtn.disabled = true;
  verifyBtn.classList.add("opacity-60", "pointer-events-none");

  try {
    showBox("info", "転送テスト中...（1/3 テストの品物をシートへ送っています）");
    const nowIso = new Date().toISOString();
    const testItem = {
      id: "shiki_verify_" + Date.now().toString(36),
      text: "【転送テスト】りんご",
      quantity: "3",
      note: "Shiki自動検証メモ",
      dueDate: formatYMD(new Date()),
      author: state.config.authors[0] || "自分",
      completed: false,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    const addRes = await sendToGAS("add", testItem, {}, { enqueueOnFail: false });
    if (!addRes.ok) {
      showBox("err", "<strong>❌ 送れませんでした：</strong>ウェブアプリのアクセス権が「全員」になっているか確認してください。");
      showToast("転送テスト（送信）に失敗しました");
      return;
    }

    showBox("info", "転送テスト中...（2/3 シートから読み戻しています）");
    let readItem = null;
    let gasVersion = "";
    try {
      const res = await fetch(gasGetUrl(gasUrl), { method: "GET", redirect: "follow" });
      const data = JSON.parse(await res.text());
      gasVersion = data.version || "";
      if (Array.isArray(data.items)) readItem = data.items.find((it) => String(it.id) === testItem.id) || null;
    } catch (_) {
      readItem = null;
    }

    showBox("info", "転送テスト中...（3/3 テスト行を消しています）");
    await sendToGAS("delete", testItem, {}, { enqueueOnFail: false });

    if (!readItem) {
      showBox("err", `<strong>❌ 読み戻せませんでした：</strong>送信はできましたが、シートの一覧にテスト行がありません。開発者向けの最新コード（<strong>v${GAS_EXPECTED_VERSION}</strong>）で「新バージョン」として再デプロイしてください。`);
      showToast("最新の GAS コードで再デプロイしてください");
      return;
    }

    const checks = [
      { label: "買いたいもの", ok: String(readItem.text || readItem.item || "") === testItem.text },
      { label: "数量", ok: normalizeNumericQuantity(readItem.quantity || readItem.qty || "") === testItem.quantity },
      { label: "備考", ok: String(readItem.note || readItem.memo || "") === testItem.note },
      { label: "期限", ok: String(readItem.dueDate || "") === testItem.dueDate },
      { label: "入力者", ok: String(readItem.author || "") === testItem.author },
      { label: "ステータス", ok: readItem.completed === false || readItem.status === "未購入" }
    ];
    const failed = checks.filter((c) => !c.ok);
    const badges = checks.map((c) => `<span class="inline-block mr-1.5">${c.ok ? "✅" : "⚠️"}${c.label}</span>`).join("");
    const oldVersion = gasVersion && gasVersion !== GAS_EXPECTED_VERSION;

    if (failed.length === 0) {
      showBox(
        oldVersion ? "warn" : "ok",
        `<div><strong>✅ 6 項目とも届きました</strong>${gasVersion ? `（GAS v${gasVersion}）` : ""}</div><div class="mt-1">${badges}</div>` +
          (oldVersion ? `<div class="mt-1">シート側のコードが古い版です。v${GAS_EXPECTED_VERSION} で再デプロイすると、同じ品名の別の行を消す問題が直ります。</div>` : "") +
          `<div class="text-xs opacity-80 mt-1">テスト行はシートから消してあります。</div>`
      );
      showToast("スプレッドシートへの転送を確認しました");
    } else {
      showBox(
        "warn",
        `<div><strong>⚠️ 届いていない項目があります（${failed.map((f) => f.label).join("・")}）</strong></div><div class="mt-1">${badges}</div>` +
          `<div class="mt-1">開発者向けの最新コード（<strong>v${GAS_EXPECTED_VERSION}</strong>）を Apps Script に貼り、「デプロイを管理 → 新バージョン」で更新してください。</div>`
      );
      showToast(`GAS の更新（v${GAS_EXPECTED_VERSION}）が必要です`);
    }
  } finally {
    verifyBtn.disabled = false;
    verifyBtn.classList.remove("opacity-60", "pointer-events-none");
  }
}

async function handleCopyShareUrl() {
  try {
    const base = window.location.href.split("?")[0].split("#")[0];
    const params = new URLSearchParams();
    if (state.config.gasUrl) params.set("gas", state.config.gasUrl);
    if (state.config.sheetUrl) params.set("sheet", state.config.sheetUrl);
    if (state.config.authors[0]) params.set("a1", state.config.authors[0]);
    if (state.config.authors[1]) params.set("a2", state.config.authors[1]);
    if (state.config.theme) params.set("theme", state.config.theme);
    const ok = await copyText(`${base}?${params.toString()}`);
    showToast(ok ? "設定入りの URL をコピーしました" : "コピーできませんでした");
  } catch (_) {
    showToast("URL を作れませんでした");
  }
}

/** 設定入り HTML：CSS と JS を中に埋め込み、1 ファイルで開けるようにする */
async function buildFixedHtml() {
  const [tailwindCss, appCss, appJs] = await Promise.all(
    ["css/tailwind.css", "css/app.css", "js/app.js"].map((p) => fetch(p).then((r) => (r.ok ? r.text() : Promise.reject(new Error(p)))))
  );
  const clone = document.documentElement.cloneNode(true);
  const cfgEl = clone.querySelector("#shiki-embedded-config");
  if (cfgEl) {
    cfgEl.textContent = JSON.stringify({
      gasUrl: state.config.gasUrl || "",
      sheetUrl: state.config.sheetUrl || "",
      authors: state.config.authors,
      theme: state.config.theme,
      motion: state.config.motion,
      selectedAuthorIdx: state.selectedAuthorIdx
    });
  }
  ["#floating-layer", "#toast-container", "#shopping-list-container", "#recent-list-container"].forEach((sel) => {
    const el = clone.querySelector(sel);
    if (el) el.innerHTML = "";
  });
  clone.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
  const body = clone.querySelector("body");
  if (body) body.classList.remove("modal-open");
  clone.querySelectorAll('link[rel="manifest"], link[rel="icon"], link[rel="apple-touch-icon"]').forEach((l) => l.remove());
  clone.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
    const style = document.createElement("style");
    style.textContent = link.getAttribute("href").includes("tailwind") ? tailwindCss : appCss;
    link.replaceWith(style);
  });
  const scriptEl = clone.querySelector('script[src="js/app.js"]');
  if (scriptEl) {
    const inline = document.createElement("script");
    inline.textContent = appJs.replace(/<\/script/gi, "<\\/script");
    scriptEl.replaceWith(inline);
  }
  return "<!DOCTYPE html>\n" + clone.outerHTML;
}

async function handleExportFixedHtml() {
  try {
    const html = await buildFixedHtml();
    const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "shiki-configured.html";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("設定入りの HTML を保存しました");
  } catch (_) {
    showToast("HTML を保存できませんでした（インターネットにつないでからもう一度）");
  }
}

/* =====================================================================
 * 操作の受け付け
 * ===================================================================== */
function bindEvents() {
  $("add-item-form").addEventListener("submit", handleAddItem);

  // 追加ボタンを押してもキーボードが閉じないよう、入力欄のフォーカスを保つ
  $("submit-btn").addEventListener("pointerdown", (e) => {
    if (document.activeElement === $("item-input")) e.preventDefault();
  });

  const itemInput = $("item-input");
  itemInput.addEventListener("input", () => {
    toggleClearInputBtn();
    checkDuplicateItemWarning();
  });
  $("note-input").addEventListener("input", updateDetailsSummary);
  $("clear-input-btn").addEventListener("click", () => {
    itemInput.value = "";
    toggleClearInputBtn();
    checkDuplicateItemWarning();
    itemInput.focus();
  });

  $("details-toggle").addEventListener("click", () => setDetailsOpen($("details-panel").classList.contains("hidden")));
  $("author-chip").addEventListener("click", () => setAuthorPanelOpen($("author-panel").classList.contains("hidden")));

  document.querySelectorAll(".qty-stepper").forEach((stepper) => {
    const targetId = stepper.getAttribute("data-qty-target");
    stepper.querySelector(".qty-minus").addEventListener("click", () => setQty(targetId, (Number($(targetId).value) || 0) - 1));
    stepper.querySelector(".qty-plus").addEventListener("click", () => setQty(targetId, (Number($(targetId).value) || 0) + 1));
  });

  document.querySelectorAll(".due-mode-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedDueMode = btn.getAttribute("data-due-mode");
      updateDueButtonsUI();
    });
  });
  $("custom-date-input").addEventListener("input", updateDueButtonsUI);
  $("custom-date-input").addEventListener("change", updateDueButtonsUI);

  [0, 1].forEach((i) => {
    $(`author-btn-${i}`).addEventListener("click", async () => {
      state.selectedAuthorIdx = i;
      state.config.selectedAuthorIdx = i;
      updateAuthorButtonsUI();
      setAuthorPanelOpen(false);
      await persistConfig();
    });
  });
  $("edit-authors-btn").addEventListener("click", openSettingsModal);

  // タブ・絞り込み・検索
  $("nav-tab-input").addEventListener("click", () => switchTab("input"));
  $("nav-tab-list").addEventListener("click", () => switchTab("list"));
  $("recent-to-list-btn").addEventListener("click", () => switchTab("list"));
  document.querySelectorAll(".filter-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filterStatus = btn.getAttribute("data-filter");
      renderShoppingList();
    });
  });
  $("search-toggle-btn").addEventListener("click", () => {
    const open = $("search-row").classList.contains("hidden");
    if (!open && state.searchQuery) {
      $("list-search-input").value = "";
      state.searchQuery = "";
      $("list-search-clear-btn").classList.add("hidden");
      renderShoppingList();
    }
    setSearchOpen(open);
  });
  const searchInput = $("list-search-input");
  searchInput.addEventListener("input", (e) => {
    state.searchQuery = e.target.value.trim();
    $("list-search-clear-btn").classList.toggle("hidden", state.searchQuery.length === 0);
    renderShoppingList();
  });
  $("list-search-clear-btn").addEventListener("click", () => {
    searchInput.value = "";
    state.searchQuery = "";
    $("list-search-clear-btn").classList.add("hidden");
    renderShoppingList();
    searchInput.focus();
  });
  $("list-sort-select").addEventListener("change", (e) => {
    state.sortBy = e.target.value;
    renderShoppingList();
  });

  $("copy-list-btn").addEventListener("click", handleCopyListText);
  $("list-sync-btn").addEventListener("click", () => syncFromGAS({ silent: false }));
  $("clear-completed-btn").addEventListener("click", handleClearCompleted);
  $("empty-go-input-btn").addEventListener("click", () => {
    switchTab("input");
    setTimeout(() => $("item-input").focus(), 60);
  });

  // 設定
  $("settings-btn").addEventListener("click", openSettingsModal);
  $("close-settings-modal-btn").addEventListener("click", () => closeModal("settings-modal"));
  $("authors-form").addEventListener("submit", handleSaveAuthors);
  document.querySelectorAll(".theme-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      state.config.theme = btn.getAttribute("data-theme");
      applyTheme();
      await persistConfig();
    });
  });
  $("motion-toggle").addEventListener("change", async (e) => {
    state.config.motion = e.target.checked;
    applyTheme();
    await persistConfig();
  });

  // ロゴを 3 回タップで連携・管理
  $("logo-trigger").addEventListener("click", () => {
    state.logoTapCount++;
    if (state.logoTapTimer) clearTimeout(state.logoTapTimer);
    if (state.logoTapCount >= 3) {
      state.logoTapCount = 0;
      openAdminModal();
    } else {
      state.logoTapTimer = setTimeout(() => {
        state.logoTapCount = 0;
      }, 1200);
    }
  });

  // 編集
  $("edit-item-form").addEventListener("submit", handleSaveEditItem);
  $("close-edit-modal-btn").addEventListener("click", closeEditItemModal);
  $("cancel-edit-modal-btn").addEventListener("click", closeEditItemModal);
  $("edit-clear-due-btn").addEventListener("click", () => {
    $("edit-item-due").value = "";
  });
  $("delete-item-btn").addEventListener("click", () => {
    const id = $("edit-item-id").value;
    closeEditItemModal();
    deleteItem(id);
  });

  // 確認
  $("confirm-modal-ok").addEventListener("click", () => closeConfirmModal(true));
  $("confirm-modal-cancel").addEventListener("click", () => closeConfirmModal(false));

  // 連携・管理
  $("close-admin-modal-btn").addEventListener("click", closeAdminModal);
  $("save-admin-btn").addEventListener("click", handleSaveAdminConfig);
  $("test-gas-btn").addEventListener("click", handleTestAndSyncGas);
  $("verify-transfer-btn").addEventListener("click", handleVerifyTransferToSheet);
  $("push-all-to-sheet-btn").addEventListener("click", () => pushAllItemsToGAS({ silent: false }));
  $("retry-pending-btn").addEventListener("click", async () => {
    const res = await flushPendingOps();
    renderAllViews();
    showToast(res.flushed > 0 ? `${res.flushed}件を送り直しました` : "送り直せませんでした");
  });
  $("copy-share-url-btn").addEventListener("click", handleCopyShareUrl);
  $("export-fixed-html-btn").addEventListener("click", handleExportFixedHtml);
  document.querySelector("#admin-modal details").addEventListener("toggle", async (e) => {
    if (!e.target.open) return;
    const src = await loadGasSource();
    $("gas-template-code").textContent = src || "コードを読み込めませんでした（インターネットにつないで開き直してください）";
  });
  $("copy-gas-code-btn").addEventListener("click", async () => {
    const src = await loadGasSource();
    const ok = src ? await copyText(src) : false;
    showToast(ok ? "GAS のコードをコピーしました" : "コピーできませんでした");
  });

  // 背景タップ・Esc で閉じる（いちばん上の小窓から）
  const closers = {
    "confirm-modal": () => closeConfirmModal(false),
    "edit-item-modal": closeEditItemModal,
    "settings-modal": () => closeModal("settings-modal"),
    "admin-modal": closeAdminModal
  };
  Object.entries(closers).forEach(([id, closer]) => {
    $(id).addEventListener("click", (ev) => {
      if (ev.target === ev.currentTarget) closer();
    });
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "Escape") return;
    const openId = ["confirm-modal", "edit-item-modal", "settings-modal", "admin-modal"].find((id) => !$(id).classList.contains("hidden"));
    if (openId) closers[openId]();
  });

  // つながったら未送信を送る・画面に戻ったら同期する
  window.addEventListener("online", () => {
    if (state.config.gasUrl && state.pendingOps.length > 0) {
      flushPendingOps().then((res) => {
        if (res.flushed > 0) {
          renderAllViews();
          showToast(`未送信の${res.flushed}件をスプレッドシートへ送りました`);
        }
      });
    }
  });
  document.addEventListener("visibilitychange", () => {
    updateListPolling();
    maybeAutoSync();
  });
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) maybeAutoSync();
  });
}

/* =====================================================================
 * 圏外でも開けるようにする（Service Worker）
 * ===================================================================== */
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (!/^https?:$/.test(window.location.protocol)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}

/* =====================================================================
 * 起動
 * ===================================================================== */
let initialized = false;
async function initApp() {
  if (initialized) return;
  initialized = true;
  try {
    bindEvents();
    await loadPersistedState();
    // 保存した設定・品物をブラウザに消されにくくする（対応していない端末では何もしない）
    try {
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch (_) {}
    applyTheme();
    setQty("qty-input", 0);
    renderAllViews();
    if (state.config.gasUrl) syncFromGAS({ silent: true });
  } catch (err) {
    console.error("Shiki init error:", err);
    showToast("起動中に一部エラーが出ましたが続けます");
  }
}

registerServiceWorker();
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initApp);
} else {
  initApp();
}
