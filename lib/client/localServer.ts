import { MessageCode, send } from "@/lib/ws";
import { Path, SerializableORSAppDataType, createAppData, orsAppDataTypeId, serialize, store } from "@/lib/game";
import { switchTrack } from "@/lib/tracks";
import { fetchHeightmap } from "@/lib/terrain";
import { relocateTrainsForTimeChange } from "@/lib/diagram";
import { ORSAppSaveDataType, normalizeSaveData, storeSaveData } from "@/lib/save";
import { deleteProp, setProp, subscribeStoreDependencies } from "@/lib/storeDependencies";
import {
  clearSharedSaveSource, fetchSaveSource, setSharedSaveSource,
} from "@/lib/saveSource";

export type LocalServerSocket = {
  send(data: string): void;
};

let initializePromise: Promise<void> | undefined;
let unsubscribe: (() => void) | undefined;
let currentSaveUrl = "";
let username = "Anonymous";

const userId = "local";

function applyResolvedSaveData(saveData: ORSAppSaveDataType, baseData: ORSAppSaveDataType, includes: string[]) {
  setSharedSaveSource(baseData, includes);
  storeSaveData(normalizeSaveData(saveData));
}

function serializeState() {
  // ローカルモードではサーバーとクライアントが同じキャッシュを共有しているため、
  // terrainCsgCache をメッセージに含めない（再インポートでキャッシュが上書きされないようにする）
  return serialize(orsAppDataTypeId, store.data);
}

async function loadFromUrl(url: string): Promise<void> {
  try {
    const resolved = await fetchSaveSource(url);
    applyResolvedSaveData(resolved.data, resolved.baseData, resolved.includes);
    currentSaveUrl = url;
  } catch (e) {
    clearSharedSaveSource();
    throw e;
  }
}

function sendUserList(socket: LocalServerSocket) {
  send(socket, MessageCode.FROM_SERVER_USER_LIST, [{ id: userId, username }]);
}

function initialize() {
  if (initializePromise) return initializePromise;

  initializePromise = (async () => {
    unsubscribe = subscribeStoreDependencies();
  })();

  return initializePromise;
}

/**
 * ブラウザ用の WebSocket サーバーの代わりに接続を開始する。
 */
export async function connectLocalServer(socket: LocalServerSocket) {
  await initialize();

  send(socket, MessageCode.FROM_SERVER_ADMIN_PASSWORD_REQUIRED, false);
  send(socket, MessageCode.FROM_SERVER_AUTH_RESULT, true);
  send(socket, MessageCode.FROM_SERVER_STATE, serializeState());
  send(socket, MessageCode.FROM_SERVER_CURRENT_SAVE, "");
  send(socket, MessageCode.FROM_SERVER_CURRENT_SAVE_URL, currentSaveUrl);
  sendUserList(socket);
}

/**
 * クライアントから送信されたメッセージを、サーバーと同じ手順でストアへ反映する。
 */
export function handleLocalServerMessage(
  code: MessageCode,
  value: unknown,
  socket: LocalServerSocket
) {
  try {
    switch (code) {
      case MessageCode.FROM_CLIENT_MESSAGES: {
        if (!Array.isArray(value)) break;
        (value as [MessageCode, unknown][]).forEach(([nestedCode, nestedValue]) =>
          handleLocalServerMessage(nestedCode, nestedValue, socket)
        );
        break;
      }
      case MessageCode.FROM_CLIENT_AUTH:
        send(socket, MessageCode.FROM_SERVER_AUTH_RESULT, true);
        break;
      case MessageCode.FROM_CLIENT_SET_USERNAME:
        username = String(value ?? "Anonymous").slice(0, 32) || "Anonymous";
        sendUserList(socket);
        break;
      case MessageCode.FROM_CLIENT_ADMIN_AUTH:
        send(socket, MessageCode.FROM_SERVER_ADMIN_AUTH_RESULT, true);
        break;
      case MessageCode.FROM_CLIENT_ADMIN_LOGOUT:
        break;
      case MessageCode.FROM_CLIENT_LIST_SAVES:
        send(socket, MessageCode.FROM_SERVER_SAVE_LIST, []);
        break;
      case MessageCode.FROM_CLIENT_LOAD_SAVE_URL: {
        if (typeof value !== "string" || !value) break;
        const url = value.trim();
        if (!url) break;

        void loadFromUrl(url).then(() => {
          send(socket, MessageCode.FROM_SERVER_LOAD_SAVE_URL_RESULT, { ok: true, url });
          send(socket, MessageCode.FROM_SERVER_CURRENT_SAVE, "");
          send(socket, MessageCode.FROM_SERVER_CURRENT_SAVE_URL, currentSaveUrl);
          send(socket, MessageCode.FROM_SERVER_STATE, serializeState());
        }).catch(error => {
          send(socket, MessageCode.FROM_SERVER_LOAD_SAVE_URL_RESULT, {
            ok: false,
            url,
            error: error instanceof Error ? error.message : String(error),
          });
        });
        break;
      }
      case MessageCode.FROM_CLIENT_SWITCH_TRACK: {
        if (!Array.isArray(value)) break;
        const [switchId, newCurrentConnected] = value as [string, number];
        switchTrack(switchId, newCurrentConnected);
        break;
      }
      case MessageCode.FROM_CLIENT_GET_HEIGHTMAP: {
        if (!Array.isArray(value) || value.length < 2) break;
        const [tileX, tileY] = value as [number, number];
        fetchHeightmap(tileX, tileY)
          .then(heightmap => {
            const row = store.data.terrains[tileY] || (store.data.terrains[tileY] = {});
            row[tileX] = heightmap;
          });
        break;
      }
      case MessageCode.FROM_CLIENT_SET_TIME: {
        if (typeof value !== "number") break;
        store.data.nowDate = value;
        relocateTrainsForTimeChange(store.data, value);
        break;
      }
      case MessageCode.FROM_CLIENT_SET_PROP: {
        const [propPath, newValue, oldPath] = value as [Path<SerializableORSAppDataType>, unknown, Path<SerializableORSAppDataType>?];
        setProp(propPath, newValue, oldPath);
        break;
      }
      case MessageCode.FROM_CLIENT_DELETE_PROP:
        deleteProp(value as Path<SerializableORSAppDataType>);
        break;
      default:
        break;
    }
  } catch (e) {
    console.error(e);
  }
}

/**
 * テスト用にローカルサーバーの状態を初期化する。
 */
export function resetLocalServer() {
  unsubscribe?.();
  unsubscribe = undefined;
  initializePromise = undefined;
  currentSaveUrl = "";
  username = "Anonymous";
  clearSharedSaveSource();
  store.data = createAppData();
}
