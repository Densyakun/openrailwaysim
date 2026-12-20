import { useEffect } from "react";
import { proxy, subscribe, useSnapshot } from "valtio";
import type { Snapshot } from "valtio";
import type { ORSAppDataType } from "@/lib/game";
import { store } from "@/lib/game";

export type StoreDataObjectKey = {
  [K in keyof ORSAppDataType]: ORSAppDataType[K] extends object ? K : never;
}[keyof ORSAppDataType];

// ルートプロパティが置き換わったときだけ更新するバージョン。
// 子プロパティの変更（列車位置の毎フレーム更新など）では更新しない。
const rootVersions = proxy<Record<string, number>>({});
let subscribedStore: typeof store.data | undefined;
let unsubscribeRoot: (() => void) | undefined;

function ensureRootListener() {
  if (subscribedStore === store.data && unsubscribeRoot) return;

  unsubscribeRoot?.();
  subscribedStore = store.data;
  unsubscribeRoot = subscribe(store.data, ops => {
    for (const op of ops) {
      if (op[1].length !== 1) continue;
      const key = op[1][0] as string;
      const value = (store.data as Record<string, unknown>)[key];
      if (typeof value !== "object" || value === null) continue;
      rootVersions[key] = (rootVersions[key] ?? 0) + 1;
    }
  });
}

/**
 * store.data の指定したルートプロパティを購読する。
 * 子プロパティの変更では再描画されず、ルートプロパティ自体の置き換え（セーブデータ読み込み等）にも追従する。
 */
export function useStoreData<K extends StoreDataObjectKey>(key: K): Snapshot<ORSAppDataType[K]> {
  useSnapshot(rootVersions);
  useEffect(ensureRootListener, []);
  return useSnapshot(store.data[key] as object) as Snapshot<ORSAppDataType[K]>;
}

export function resetStoreDataListener() {
  unsubscribeRoot?.();
  unsubscribeRoot = undefined;
  subscribedStore = undefined;
}
