import { Path, PathValue, SerializableORSAppDataType } from "./game";
import type { TerrainCsgCacheEntry, TerrainCsgCacheSaveData } from "./terrainCsgCache";
import type { GenerateSaveDataProcedureOptions, ProceduralJobState } from "./proceduralRegistry";

// 型推論のために、サーバーで使用するwsライブラリのWebSocketと、クライアントで使用するWebSocketに共通する型を定義する
type SendableCommonSocket = {
  send(data: string | ArrayBuffer): void;
}

export enum MessageCode {
  FROM_SERVER_STATE,
  FROM_SERVER_STATE_OPS,
  FROM_CLIENT_MESSAGES,
  FROM_CLIENT_SET_PROP,
  FROM_CLIENT_DELETE_PROP,
  FROM_CLIENT_SAVE,
  FROM_CLIENT_SWITCH_TRACK,
  FROM_CLIENT_GET_HEIGHTMAP,
  FROM_SERVER_SAVE_COMPLETED,
  FROM_CLIENT_SET_TIME,
  FROM_CLIENT_AUTH,
  FROM_SERVER_AUTH_RESULT,
  FROM_CLIENT_SET_USERNAME,
  FROM_SERVER_USER_LIST,
  FROM_SERVER_ADMIN_PASSWORD_REQUIRED,
  FROM_CLIENT_ADMIN_AUTH,
  FROM_SERVER_ADMIN_AUTH_RESULT,
  FROM_CLIENT_LIST_SAVES,
  FROM_SERVER_SAVE_LIST,
  FROM_CLIENT_LOAD_SAVE,
  FROM_SERVER_LOAD_COMPLETED,
  FROM_CLIENT_DELETE_SAVE,
  FROM_SERVER_CURRENT_SAVE,
  FROM_CLIENT_SAVE_DATA_REQUEST,
  FROM_SERVER_SAVE_DATA_RESPONSE,
  FROM_CLIENT_LOAD_SAVE_URL,
  FROM_SERVER_LOAD_SAVE_URL_RESULT,
  FROM_SERVER_CURRENT_SAVE_URL,
  FROM_CLIENT_TERRAIN_CSG_REQUEST,
  FROM_SERVER_TERRAIN_CSG_RESULT,
  FROM_CLIENT_PROCEDURAL_JOB_REQUEST,
  FROM_SERVER_PROCEDURAL_JOB_STATE,
  FROM_CLIENT_ADMIN_LOGOUT,
}

// TODO 値に型パラメータを使えないため、直接MessageValueMapを参照する場合に、型推論が詳細に行われないのを修正する
export type MessageValueMap = {
  [MessageCode.FROM_SERVER_STATE]: SerializableORSAppDataType & {
    terrainCsgCache?: TerrainCsgCacheSaveData;
  };
  [MessageCode.FROM_SERVER_STATE_OPS]: ["set" | "delete", Path<SerializableORSAppDataType>, any?][];
  [MessageCode.FROM_CLIENT_MESSAGES]: [MessageCode, unknown][];
  [MessageCode.FROM_CLIENT_SET_PROP]: [Path<SerializableORSAppDataType>, PathValue<SerializableORSAppDataType, Path<SerializableORSAppDataType>>, Path<SerializableORSAppDataType>?];
  [MessageCode.FROM_CLIENT_DELETE_PROP]: Path<SerializableORSAppDataType>;
  [MessageCode.FROM_CLIENT_SAVE]: string | {
    name: string;
    terrainCsgCache?: TerrainCsgCacheSaveData;
  };
  [MessageCode.FROM_CLIENT_SWITCH_TRACK]: [string, number];
  [MessageCode.FROM_CLIENT_GET_HEIGHTMAP]: [number, number];
  [MessageCode.FROM_SERVER_SAVE_COMPLETED]: undefined;
  [MessageCode.FROM_CLIENT_SET_TIME]: number;
  [MessageCode.FROM_CLIENT_AUTH]: string;
  [MessageCode.FROM_SERVER_AUTH_RESULT]: boolean;
  [MessageCode.FROM_CLIENT_SET_USERNAME]: string;
  [MessageCode.FROM_SERVER_USER_LIST]: { id: string; username: string }[];
  [MessageCode.FROM_SERVER_ADMIN_PASSWORD_REQUIRED]: boolean;
  [MessageCode.FROM_CLIENT_ADMIN_AUTH]: string;
  [MessageCode.FROM_SERVER_ADMIN_AUTH_RESULT]: boolean;
  [MessageCode.FROM_CLIENT_LIST_SAVES]: undefined;
  [MessageCode.FROM_SERVER_SAVE_LIST]: string[];
  [MessageCode.FROM_CLIENT_LOAD_SAVE]: string;
  [MessageCode.FROM_SERVER_LOAD_COMPLETED]: undefined;
  [MessageCode.FROM_CLIENT_DELETE_SAVE]: string;
  [MessageCode.FROM_SERVER_CURRENT_SAVE]: string;
  [MessageCode.FROM_CLIENT_LOAD_SAVE_URL]: string;
  [MessageCode.FROM_SERVER_LOAD_SAVE_URL_RESULT]: { ok: boolean; url: string; error?: string };
  [MessageCode.FROM_SERVER_CURRENT_SAVE_URL]: string;
  [MessageCode.FROM_CLIENT_SAVE_DATA_REQUEST]: [number, string, unknown?];
  [MessageCode.FROM_SERVER_SAVE_DATA_RESPONSE]: [
    number,
    { ok: true; result?: unknown } | { ok: false; error: string },
  ];
  [MessageCode.FROM_CLIENT_TERRAIN_CSG_REQUEST]: {
    requestId: number;
    tileX: number;
    tileY: number;
    step: number;
  };
  [MessageCode.FROM_SERVER_TERRAIN_CSG_RESULT]: {
    requestId: number;
    key?: string;
    entry?: TerrainCsgCacheEntry;
    skipped?: boolean;
    error?: string;
    durationMs?: number;
  };
  [MessageCode.FROM_CLIENT_PROCEDURAL_JOB_REQUEST]: {
    procedure: string;
    options?: GenerateSaveDataProcedureOptions;
  };
  [MessageCode.FROM_SERVER_PROCEDURAL_JOB_STATE]: ProceduralJobState;
  [MessageCode.FROM_CLIENT_ADMIN_LOGOUT]: undefined;
};

// valueの子の型パラメータを使って型推論を行う場合のメッセージコードのオーバーロード
// TODO FROM_CLIENT_MESSAGES内でFROM_CLIENT_SET_PROPSなどを使用するとvalueが正しく型推論されない
export function send<
  const T extends readonly [MessageCode, any][]
>(
  socket: SendableCommonSocket,
  code: MessageCode.FROM_CLIENT_MESSAGES,
  value: T & {
    [I in keyof T]: T[I] extends [infer C, infer V]
    ? C extends MessageCode
    ? [C, V & MessageValueMap[C]]
    : never
    : never;
  }
): void;
export function send<P extends Path<SerializableORSAppDataType>>(
  socket: SendableCommonSocket,
  code: MessageCode.FROM_CLIENT_SET_PROP,
  value: [P, PathValue<SerializableORSAppDataType, P>, Path<SerializableORSAppDataType>?]
): void;
export function send<K extends Exclude<
  MessageCode,
  MessageCode.FROM_CLIENT_MESSAGES
  | MessageCode.FROM_CLIENT_SET_PROP
>>(
  socket: SendableCommonSocket,
  code: K,
  value?: MessageValueMap[K]
): void;
export function send<K extends MessageCode>(
  socket: SendableCommonSocket,
  code: K,
  value?: MessageValueMap[K]
): void {
  // Avoid "Expression produces a union type that is too complex to represent."
  // Use an explicit annotation so the compiler doesn't expand complex tuple unions.
  socket.send(JSON.stringify([code, value as unknown]));
}
