// content.js
// world: MAIN で動作するため、ページの fetch を直接フックできる。
// TweetDetail / TweetResultByRestId レスポンスをキャプチャして bridge.js に渡す。
//
// document_start で X のコードより先に実行されるため、フックは常に最初に入る。
// 後から X 側が fetch をラップしても、そのラッパーはこのフックを呼び出す。
// そのため window.fetch は上書き可能なままにしておく（固定するとページ側の
// 代入が strict mode で TypeError になり、ページを壊すおそれがある）。
// さらに XHR も同時にフックして取りこぼしを防ぐ。

(function () {
  "use strict";

  // ログイン時の投稿ページは TweetDetail、ログアウト時などは TweetResultByRestId が使われる
  const TARGET_URL_PATTERNS = ["TweetDetail", "TweetResultByRestId"];

  function isTargetUrl(url) {
    return TARGET_URL_PATTERNS.some((p) => url.includes(p));
  }

  // fetch の第1引数は string / URL / Request のいずれもあり得る
  function toUrlString(input) {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    return input?.url ?? "";
  }

  // ---- fetch フック ----

  const originalFetch = window.fetch.bind(window);

  async function hookedFetch(...args) {
    const response = await originalFetch(...args);

    const url = toUrlString(args[0]);
    if (isTargetUrl(url)) {
      processResponse(url, response.clone());
    }

    return response;
  }

  window.fetch = hookedFetch;

  // ---- XHR フック（fetch で取れない場合の保険）----
  //
  // コンストラクタ関数で別オブジェクトを return するパターンは
  // prototype の設定が無意味になるため、class 継承で書き直す。
  // open() をオーバーライドして URL を記録し、load イベントで処理する。

  const OriginalXHR = window.XMLHttpRequest;

  class HookedXHR extends OriginalXHR {
    #captureUrl = "";

    open(method, url, ...rest) {
      this.#captureUrl = url;
      return super.open(method, url, ...rest);
    }

    constructor() {
      super();
      this.addEventListener("load", () => {
        if (!isTargetUrl(String(this.#captureUrl))) return;
        try {
          // responseType が "json" のとき responseText は読めないため response を使う
          const data =
            this.responseType === "json"
              ? this.response
              : JSON.parse(this.responseText);
          if (!data) return;
          processData(String(this.#captureUrl), data);
        } catch {
          // レスポンスが JSON でない場合は無視
        }
      });
    }
  }

  window.XMLHttpRequest = HookedXHR;

  // ---- 共通処理 ----

  function processResponse(url, clonedResponse) {
    // processData 内の例外を「解析失敗」と誤表示しないよう、then の第2引数で JSON 解析の失敗だけを拾う
    clonedResponse.json().then(
      (data) => processData(url, data),
      (err) => {
        console.warn("[X Post Capture] レスポンスの解析に失敗しました", err);
      },
    );
  }

  /**
   * リクエスト URL の variables から focalTweetId（TweetDetail）または
   * tweetId（TweetResultByRestId）を取り出す。取れなければ null。
   */
  function getFocalTweetId(url) {
    try {
      const raw = new URL(url, location.href).searchParams.get("variables");
      const v = JSON.parse(raw);
      return v?.focalTweetId ?? v?.tweetId ?? null;
    } catch {
      return null;
    }
  }

  /** TweetWithVisibilityResults などの包みを外して tweet 本体を返す */
  function unwrapTweet(result) {
    return result?.tweet ?? result;
  }

  /**
   * レスポンスから対象の投稿オブジェクトを探す。優先順は次のとおり。
   * 1. data.tweet_result_by_rest_id.result（TweetDetail。開いている投稿そのもの）
   * 2. data.tweetResult.result（旧 TweetResultByRestId）
   * 3. data.threaded_conversation_with_injections_v2.instructions[].entries[] のうち
   *    entry_id が "tweet-<focalTweetId>" のもの（キー名は entryId の場合もある）
   * 4. レスポンス全体から rest_id が一致するものを再帰的に探す
   */
  function findTargetTweet(data, focalId) {
    const direct =
      data?.data?.tweet_result_by_rest_id?.result ??
      data?.data?.tweetResult?.result;
    if (direct) return unwrapTweet(direct);

    if (!focalId) return null;

    const instructions =
      data?.data?.threaded_conversation_with_injections_v2?.instructions ?? [];
    for (const ins of instructions) {
      for (const entry of ins?.entries ?? []) {
        const entryId = entry?.entry_id ?? entry?.entryId;
        if (entryId !== `tweet-${focalId}`) continue;
        const result =
          entry?.content?.content?.tweet_results?.result ??
          entry?.content?.itemContent?.tweet_results?.result;
        if (result) return unwrapTweet(result);
      }
    }

    const stack = [data];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (node.rest_id === focalId && node.core) return unwrapTweet(node);
      for (const v of Object.values(node)) stack.push(v);
    }
    return null;
  }

  function processData(url, data) {
    const focalId = getFocalTweetId(url);
    const result = findTargetTweet(data, focalId);
    if (!result) {
      console.warn("[X Post Capture] 対象の投稿が見つかりませんでした", {
        focalId,
        dataKeys: data?.data ? Object.keys(data.data) : null,
      });
      return;
    }

    const userResult = result?.core?.user_results?.result;
    const screenName =
      userResult?.core?.screen_name ?? userResult?.legacy?.screen_name;
    const tweetId = result?.rest_id ?? result?.legacy?.id_str;

    if (!screenName || !tweetId) {
      console.warn(
        "[X Post Capture] screen_name または id が取得できませんでした",
        {
          screenName,
          tweetId,
          userResultKeys: userResult ? Object.keys(userResult) : null,
        },
      );
      return;
    }

    const fullText =
      result?.details?.full_text ?? result?.legacy?.full_text ?? "";

    const filename = `${screenName}-${tweetId}.json`;

    window.postMessage(
      {
        type: "__X_POST_CAPTURE__",
        payload: {
          filename,
          fullText,
          json: JSON.stringify(data, null, 2),
        },
      },
      "*",
    );

    console.log(`[X Post Capture] キャプチャ完了: ${filename}`);
  }
})();
