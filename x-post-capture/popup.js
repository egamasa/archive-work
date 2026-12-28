// popup.js
// ポップアップを開いたとき background から captures 一覧を取得して描画する。
// 各行の「保存」ボタンで再ダウンロードが可能。

const badge = document.getElementById("badge");
const empty = document.getElementById("empty");
const list = document.getElementById("list");

/**
 * キャプチャ 1 件分の DOM 要素を生成する。
 * innerHTML を使わず createElement + textContent で組み立てることで XSS を防ぐ。
 * ダウンロード済みかどうかは background が storage.session に保持している。
 */
function createItem(filename, fullText, alreadyDownloaded) {
  // 改行を除去して冒頭 24 文字をプレビュー表示（切り捨てた場合は … を付加）。
  // 絵文字などのサロゲートペアを分断しないよう、コードポイント単位で切る。
  const chars = Array.from((fullText ?? "").replace(/\s+/g, " "));
  const preview =
    chars.length > 24 ? chars.slice(0, 24).join("") + "…" : chars.join("");

  const item = document.createElement("div");
  item.className = "item";

  const info = document.createElement("div");
  info.className = "item-info";

  const filenameEl = document.createElement("div");
  filenameEl.className = "item-filename";
  filenameEl.title = filename;
  filenameEl.textContent = filename;

  const previewEl = document.createElement("div");
  previewEl.className = "item-preview";
  previewEl.textContent = preview;

  info.appendChild(filenameEl);
  info.appendChild(previewEl);

  const btn = document.createElement("button");
  btn.className = "btn-dl";
  btn.textContent = alreadyDownloaded ? "✓" : "保存";
  btn.addEventListener("click", () => {
    btn.textContent = "…";
    btn.disabled = true;

    chrome.runtime.sendMessage({ type: "DOWNLOAD", filename }, (response) => {
      // lastError の確認が必要（応答なしでコールバックが呼ばれることがある）
      const failed = chrome.runtime.lastError || !response?.ok;
      btn.textContent = failed ? "失敗" : "✓";
      btn.title = failed
        ? (chrome.runtime.lastError?.message ?? response?.error ?? "")
        : "";
      btn.disabled = false;
    });
  });

  item.appendChild(info);
  item.appendChild(btn);

  return item;
}

/**
 * キャプチャ一覧を描画する
 */
function render(captures) {
  badge.textContent = captures.length;

  if (captures.length === 0) {
    empty.hidden = false;
    list.hidden = true;
    return;
  }

  empty.hidden = true;
  list.hidden = false;

  // 前回の描画内容をクリア
  list.replaceChildren();

  for (const { filename, fullText, downloaded } of captures) {
    list.appendChild(createItem(filename, fullText, downloaded));
  }
}

// 初期ロード
chrome.runtime.sendMessage({ type: "GET_CAPTURES" }, (response) => {
  render(response?.captures ?? []);
});
