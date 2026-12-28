// bridge.js
// ISOLATED world で動作。
// MAIN world の content.js が window.postMessage で送ってきたデータを受け取り、
// chrome.runtime.sendMessage で background.js に転送する。
//
// MV3 の Service Worker はアイドル時にスリープするため、
// 接続エラーが発生した場合は最大 3 回リトライする。
// リトライ対象は接続エラーのみ。それ以外は即座に報告して終了する。

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.data?.type !== "__X_POST_CAPTURE__") return;

  // ページ内の任意のスクリプトが同じ type で postMessage できるため、型だけ確認する。
  // ファイル名の形式チェックなどの本検証は background.js で行う。
  const { filename, json, fullText } = event.data.payload ?? {};
  if (typeof filename !== "string" || typeof json !== "string" || !json) return;

  sendWithRetry({ type: "SAVE_RESPONSE", filename, json, fullText }, 3);
});

/**
 * chrome.runtime.sendMessage を最大 maxRetries 回リトライする。
 *
 * リトライ対象: Service Worker のスリープに起因する接続エラー
 *   - "Could not establish connection"
 *   - "The message port closed"
 *
 * リトライ対象外: メッセージが大きすぎる場合など、リトライしても解消しないエラー。
 *   background が ok:false を返した場合も同様。
 *   これらは即座に console.error で報告して終了する。
 */
async function sendWithRetry(message, maxRetries, attempt = 1) {
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (response && response.ok === false) {
      // background が処理に失敗した場合（容量超過、不正な入力など）はリトライしても直らない
      console.error(
        "[X Post Capture bridge] 保存に失敗しました:",
        response.error,
      );
    }
  } catch (err) {
    const isConnectionError =
      err.message?.includes("Could not establish connection") ||
      err.message?.includes("The message port closed");

    if (!isConnectionError) {
      // リトライしても回復しないエラーは即座に報告
      console.error(
        "[X Post Capture bridge] sendMessage 失敗（リトライ対象外）:",
        err.message,
      );
      return;
    }

    if (attempt < maxRetries) {
      // Service Worker のウォームアップを待って再試行
      const delay = attempt * 200; // 200ms, 400ms
      console.log(
        `[X Post Capture bridge] Service Worker 復帰待ち (${attempt}/${maxRetries})、${delay}ms 後にリトライ`,
      );
      await sleep(delay);
      return sendWithRetry(message, maxRetries, attempt + 1);
    }

    // リトライ上限を超えた場合も error レベルで記録
    console.error(
      `[X Post Capture bridge] sendMessage 失敗、リトライ上限 (${maxRetries}) 超過:`,
      err.message,
    );
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
