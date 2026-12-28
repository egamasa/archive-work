// background.js (Service Worker)
// bridge.js から SAVE_RESPONSE メッセージを受け取り、
// キャプチャを chrome.storage.session に保持する。
// popup.js からの GET_CAPTURES / DOWNLOAD リクエストに応答する。

const MAX_CAPTURES = 50;
const MAX_FULLTEXT_LENGTH = 1000;
// <screen_name>-<tweet_id>.json 以外のファイル名は受け付けない
const FILENAME_PATTERN = /^[A-Za-z0-9_]{1,50}-\d+\.json$/;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "SAVE_RESPONSE") {
    respond(
      enqueue(() => handleSaveResponse(message)),
      sendResponse,
    );
    return true; // 非同期レスポンスを使うため true を返す
  }

  if (message?.type === "GET_CAPTURES") {
    respond(
      getCaptures().then((captures) => ({ ok: true, captures })),
      sendResponse,
    );
    return true;
  }

  if (message?.type === "DOWNLOAD") {
    respond(
      enqueue(() => downloadCapture(message.filename)),
      sendResponse,
    );
    return true;
  }
});

/**
 * 非同期処理の結果を sendResponse に渡す。
 * 例外が起きても必ず応答し、呼び出し側のポートが閉じたまま残らないようにする。
 */
function respond(promise, sendResponse) {
  promise
    .then((result) => sendResponse(result ?? { ok: true }))
    .catch((err) => {
      console.error("[X Post Capture] 処理に失敗しました:", err);
      sendResponse({ ok: false, error: String(err?.message ?? err) });
    });
}

// storage の read-modify-write が並行して走ると更新が失われるため、直列に実行する
let queue = Promise.resolve();
function enqueue(task) {
  const result = queue.then(task);
  queue = result.catch(() => {});
  return result;
}

/**
 * キャプチャを storage.session に保存する（ダウンロードはしない）。
 * fullText は content.js が抽出して渡す（レスポンス構造の解釈を1か所にまとめるため）。
 *
 * 同一ファイル名が既にある場合は、サイズの大きい方を残す。
 * TweetDetail（返信を含む）と TweetResultByRestId（本体のみ）の到着順に
 * 結果が左右されないようにするため。
 */
async function handleSaveResponse({ filename, json, fullText }) {
  if (typeof filename !== "string" || !FILENAME_PATTERN.test(filename)) {
    return { ok: false, error: "invalid filename" };
  }
  if (typeof json !== "string" || json.length === 0) {
    return { ok: false, error: "invalid json" };
  }

  const { captures = [] } = await chrome.storage.session.get("captures");

  const idx = captures.findIndex((c) => c.filename === filename);
  if (idx >= 0) {
    if (captures[idx].json.length > json.length) return { ok: true };
    captures.splice(idx, 1);
  }

  captures.unshift({
    filename,
    json,
    fullText:
      typeof fullText === "string"
        ? fullText.slice(0, MAX_FULLTEXT_LENGTH)
        : "",
    capturedAt: new Date().toISOString(),
    downloaded: false,
  });
  if (captures.length > MAX_CAPTURES) captures.length = MAX_CAPTURES;

  await setCapturesWithinQuota(captures);
  return { ok: true };
}

/**
 * storage.session の容量上限（約 10MB）を超えた場合は、
 * 古いキャプチャから順に捨てて書き込みを再試行する。
 * 先頭（今回のキャプチャ）1 件だけでも入らなければエラーにする。
 */
async function setCapturesWithinQuota(captures) {
  while (true) {
    try {
      await chrome.storage.session.set({ captures });
      return;
    } catch (err) {
      if (captures.length <= 1) throw err;
      captures.pop();
    }
  }
}

/**
 * storage.session のキャプチャ一覧を返す（json 本文は除いてメタ情報のみ）。
 * fullText は保存時に抽出済みのためここでは再パース不要。
 */
async function getCaptures() {
  const { captures = [] } = await chrome.storage.session.get("captures");
  return captures.map(({ filename, capturedAt, fullText, downloaded }) => ({
    filename,
    capturedAt,
    fullText,
    downloaded: Boolean(downloaded),
  }));
}

/**
 * 指定ファイル名のキャプチャを storage.session から取り出してダウンロードする。
 * 成功したらダウンロード済みフラグを立てる。
 */
async function downloadCapture(filename) {
  const { captures = [] } = await chrome.storage.session.get("captures");
  const entry = captures.find((c) => c.filename === filename);
  if (!entry) return { ok: false, error: "capture not found" };

  await triggerDownload(entry.filename, entry.json);

  entry.downloaded = true;
  await setCapturesWithinQuota(captures);
  return { ok: true };
}

/**
 * MV3 Service Worker では URL.createObjectURL() が使えないため、
 * JSON を base64 エンコードした data: URL を使って chrome.downloads.download を実行する。
 * unescape() は非推奨のため TextEncoder で UTF-8 バイト列に変換する。
 *
 * 同名ファイルが既にある場合は上書きせず、連番を付けて保存する（uniquify）。
 */
async function triggerDownload(filename, json) {
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const base64 = btoa(binary);
  const url = `data:application/json;base64,${base64}`;

  await chrome.downloads.download({
    url,
    filename,
    saveAs: false,
    conflictAction: "uniquify",
  });
}
