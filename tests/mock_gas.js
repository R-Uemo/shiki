/* テスト用：gas/Code.gs を偽のスプレッドシートの上で動かし、アプリの fetch をそこへつなぐ。
 * tests/run_tests.py が作るテストページでだけ読み込む（本番の index.html には入らない）。 */
(function () {
  const MOCK_URL = "https://mock-gas.example/exec";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const sheetData = [];
  const props = {};

  const chain = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : () => chain(target)) });
  const blank = (v) => v === undefined || v === null || v === "";

  function makeRange(r, c, nr = 1, nc = 1) {
    const api = {
      getValues() {
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = [];
          for (let j = 0; j < nc; j++) {
            const v = (sheetData[r - 1 + i] || [])[c - 1 + j];
            row.push(blank(v) ? "" : v);
          }
          out.push(row);
        }
        return out;
      },
      getValue() {
        return api.getValues()[0][0];
      },
      setValues(vals) {
        for (let i = 0; i < vals.length; i++) {
          while (sheetData.length < r + i) sheetData.push([]);
          for (let j = 0; j < vals[i].length; j++) sheetData[r - 1 + i][c - 1 + j] = vals[i][j];
        }
        return proxy;
      },
      setValue(v) {
        return api.setValues([[v]]);
      }
    };
    const proxy = chain(api);
    return proxy;
  }

  const sheet = chain({
    getRange: makeRange,
    getLastRow() {
      for (let i = sheetData.length; i > 0; i--) if ((sheetData[i - 1] || []).some((v) => !blank(v))) return i;
      return 0;
    },
    getLastColumn() {
      return Math.max(0, ...sheetData.map((row) => row.length));
    },
    getDataRange() {
      return makeRange(1, 1, Math.max(sheet.getLastRow(), 1), Math.max(sheet.getLastColumn(), 1));
    },
    deleteRow(n) {
      sheetData.splice(n - 1, 1);
    },
    appendRow(vals) {
      sheetData.splice(sheet.getLastRow(), 0, [...vals]);
    },
    getName: () => "シート1",
    getMaxRows: () => 1000,
    getConditionalFormatRules: () => []
  });

  const ss = chain({ getSheets: () => [sheet], getUrl: () => "https://docs.google.com/spreadsheets/d/MOCK/edit", getNumSheets: () => 1 });
  const pad = (n) => String(n).padStart(2, "0");
  const services = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      newDataValidation: () => chain({}),
      newConditionalFormatRule: () => chain({}),
      BooleanCriteria: { CUSTOM_FORMULA: "CUSTOM_FORMULA" }
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: {
      createTextOutput: (s) => ({ content: s, setMimeType() { return this; } }),
      MimeType: { JSON: "json" }
    },
    Utilities: {
      formatDate(d, tz, fmt) {
        const j = new Date(d.getTime() + 9 * 3600 * 1000);
        return fmt
          .replace("yyyy", j.getUTCFullYear()).replace("MM", pad(j.getUTCMonth() + 1)).replace("dd", pad(j.getUTCDate()))
          .replace("HH", pad(j.getUTCHours())).replace("mm", pad(j.getUTCMinutes())).replace("ss", pad(j.getUTCSeconds()));
      },
      getUuid: () => crypto.randomUUID()
    },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); } })
    },
    Logger: { log() {} }
  };

  const origFetch = window.fetch.bind(window);
  let gas = null;
  const ready = origFetch("gas/Code.gs")
    .then((r) => r.text())
    .then((code) => {
      const names = Object.keys(services);
      gas = new Function(...names, code + "\nreturn { doGet: doGet, doPost: doPost };")(...names.map((n) => services[n]));
    });

  const MockGas = {
    URL: MOCK_URL,
    ready,
    offline: false,
    getDelay: 0,
    postDelay: 0,
    calls: [],
    sheetData,
    props,
    reset() {
      sheetData.length = 0;
      Object.keys(props).forEach((k) => delete props[k]);
    },
    post(obj) {
      return JSON.parse(gas.doPost({ postData: { contents: JSON.stringify(obj) } }).content);
    },
    get() {
      return JSON.parse(gas.doGet({}).content);
    },
    rows() {
      return sheetData.slice(1).map((r) => ({ id: r[0], text: r[1], quantity: r[2], note: r[3], dueDate: r[4], author: r[5], status: r[6] }));
    }
  };
  window.MockGas = MockGas;

  window.fetch = async (url, opts = {}) => {
    if (!String(url).startsWith(MOCK_URL)) return origFetch(url, opts);
    await ready;
    const method = (opts.method || "GET").toUpperCase();
    MockGas.calls.push({ method, body: opts.body ? JSON.parse(opts.body) : null });
    if (MockGas.offline) throw new TypeError("Failed to fetch");
    let out;
    if (method === "GET") {
      out = gas.doGet({}); // 一覧は頼んだ時点の内容。返事だけ遅らせる（行き違いの再現）
      await sleep(MockGas.getDelay);
    } else {
      await sleep(MockGas.postDelay);
      out = gas.doPost({ postData: { contents: opts.body } });
    }
    return new Response(out.content, { status: 200, headers: { "Content-Type": "application/json" } });
  };
})();
