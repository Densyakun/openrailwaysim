/**
 * セーブデータの URL がクエリパラメーターに指定されているかどうか。
 * `?save=` または `?saveUrl=` に値がある場合に有効になる。
 */
export function hasSaveUrlQuery() {
  if (typeof location === "undefined")
    return false;

  const search = new URLSearchParams(location.search);
  const url = (search.get("save") ?? search.get("saveUrl"))?.trim();
  return Boolean(url);
}

/**
 * WebSocket サーバーを使わず、ブラウザ内のローカルサーバーで動作するかどうか。
 * `VITE_ORS_LOCAL=1`、URL に `?local`、またはセーブデータの URL (`?save=` / `?saveUrl=`) を付けた場合に有効になる。
 * セーブデータの URL を指定して開いた場合は、`?local=0` が付いていても必ずシングルプレイで開始する。
 */
export function isLocalMode() {
  if (import.meta.env.VITE_ORS_LOCAL === "1")
    return true;

  if (typeof location === "undefined")
    return false;

  if (hasSaveUrlQuery())
    return true;

  const value = new URLSearchParams(location.search).get("local");
  return value !== null && value !== "0" && value !== "false";
}
