import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { store } from "./game";
import {
  generateSaveDataLineChoices,
  getProceduralProcedure,
  initialProceduralJobState,
  proceduralProcedures,
  type GenerateSaveDataProcedureOptions,
  type ProceduralJobState,
} from "./proceduralRegistry";

type JobListener = (state: ProceduralJobState) => void;

let currentJobState: ProceduralJobState = { ...initialProceduralJobState, logs: [] };
let nextJobId = 1;
const listeners = new Set<JobListener>();

function updateJobState(patch: Partial<ProceduralJobState>) {
  currentJobState = { ...currentJobState, ...patch };
  for (const listener of listeners) listener(currentJobState);
}

export function getCurrentProceduralJobState() {
  return currentJobState;
}

export function subscribeProceduralJobState(listener: JobListener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function listProceduralProcedures() {
  return proceduralProcedures;
}

function appendLog(lines: string[], chunk: string) {
  const next = [...lines];
  for (const line of chunk.split(/\r?\n/)) {
    const trimmed = line.trimEnd();
    if (!trimmed) continue;
    next.push(trimmed);
  }
  return next.slice(-100);
}

function normalizeOptions(procedureId: string, rawOptions: unknown): GenerateSaveDataProcedureOptions {
  const source = rawOptions && typeof rawOptions === "object" && !Array.isArray(rawOptions)
    ? rawOptions as Record<string, unknown>
    : {};

  if (procedureId !== "generate-save-data") return {};

  const line = typeof source.line === "string" ? source.line.trim() : "";
  if (line && !generateSaveDataLineChoices.some(choice => choice.value === line))
    throw new Error(`unknown line: ${line}`);

  return {
    line: line || undefined,
    refreshOsm: source.refreshOsm === true,
    saveName: typeof source.saveName === "string" && source.saveName
      ? source.saveName
      : undefined,
  };
}

function resolveTsxCli() {
  return path.resolve(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs");
}

/**
 * 手続き型データ生成を子プロセスで実行する。
 * 実行中に別のジョブが走っている場合はエラーにする。
 */
export function runProceduralJob(procedureId: string, rawOptions?: unknown) {
  const procedure = getProceduralProcedure(procedureId);
  if (!procedure) throw new Error(`unknown procedure: ${procedureId}`);
  if (currentJobState.status === "running") throw new Error("別の手続きが実行中です");

  const options = normalizeOptions(procedureId, rawOptions);
  const scriptPath = path.resolve(process.cwd(), "scripts", "generate-save-data.ts");
  const tsxCli = resolveTsxCli();
  const useNodeCli = fs.existsSync(tsxCli);

  if (procedureId === "generate-save-data") {
    // generate-save-data.ts は CLI 引数（--line=xxx / --refresh-osm / --config=... / --save-name=...）を解釈する
    const id = nextJobId++;
    const configPath = path.join(os.tmpdir(), `ors-generation-${process.pid}-${id}.json`);
    fs.writeFileSync(configPath, JSON.stringify(store.data.proceduralGeneration), "utf8");

    const scriptArgs = [scriptPath];
    if (options.line) scriptArgs.push(`--line=${options.line}`);
    if (options.refreshOsm) scriptArgs.push("--refresh-osm");
    scriptArgs.push(`--config=${configPath}`);
    if (options.saveName) scriptArgs.push(`--save-name=${options.saveName}`);

    const command = useNodeCli ? process.execPath : (process.platform === "win32" ? "npx.cmd" : "npx");
    const commandArgs = useNodeCli ? [tsxCli, ...scriptArgs] : ["tsx", ...scriptArgs];

    const cleanupConfig = () => {
      try {
        fs.rmSync(configPath, { force: true });
      } catch {
        // 一時ファイル削除の失敗は無視する
      }
    };

    updateJobState({
      id,
      procedure: procedureId,
      status: "running",
      message: "データ生成を開始しています...",
      logs: [],
      options,
      startedAt: Date.now(),
      finishedAt: undefined,
      error: undefined,
    });

    const child = spawn(command, commandArgs, {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const handleOutput = (chunk: Buffer) => {
      const logs = appendLog(currentJobState.logs, chunk.toString("utf8"));
      const message = logs.length ? logs[logs.length - 1] : currentJobState.message;
      updateJobState({ logs, message });
    };

    child.stdout.on("data", handleOutput);
    child.stderr.on("data", handleOutput);
    child.on("error", error => {
      cleanupConfig();
      updateJobState({
        status: "failed",
        message: "データ生成の起動に失敗しました",
        error: error.message,
        finishedAt: Date.now(),
      });
    });
    child.on("close", code => {
      cleanupConfig();
      if (currentJobState.status !== "running") return;
      if (code === 0) {
        updateJobState({
          status: "completed",
          message: "データ生成が完了しました",
          finishedAt: Date.now(),
        });
      } else {
        updateJobState({
          status: "failed",
          message: `データ生成が失敗しました（終了コード ${code}）`,
          error: `exit code ${code}`,
          finishedAt: Date.now(),
        });
      }
    });
  }

  return currentJobState;
}
