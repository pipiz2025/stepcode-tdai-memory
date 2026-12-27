import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const HEALTH_TIMEOUT_MS = 2_000;
const POLL_INTERVAL_MS = 500;
const WATCHDOG_INTERVAL_MS = 10_000;
const MAX_LOG_CHARS = 16_000;
const DEFAULT_LOG_FILE = path.join(homedir(), ".memory-tencentdb", "tdai-memory.log");

function appendLog(message) {
  try {
    appendFileSync(process.env.TDAI_MEMORY_LOG_FILE || DEFAULT_LOG_FILE, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // 日志写入失败不能影响记忆服务。
  }
}

function expandHome(value) {
  if (!value) return undefined;
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return path.join(homedir(), value.slice(2));
  }
  return value;
}

function resolveEnv(env) {
  return Object.fromEntries(Object.entries(env).map(([key, value]) => [
    key,
    /(?:_PATH|_DIR|_CONFIG)$/i.test(key) ? expandHome(value) : value,
  ]));
}

function secretValues(env) {
  return Object.entries(env)
    .filter(([key]) => /(?:KEY|TOKEN|SECRET|PASSWORD)/i.test(key))
    .map(([, value]) => value)
    .filter(Boolean);
}

function sanitize(text, secrets) {
  let result = String(text).slice(-MAX_LOG_CHARS);
  for (const secret of secrets) result = result.split(secret).join("[redacted]");
  return result;
}

function attachLogs(child, env) {
  const secrets = secretValues(env);
  const state = { stdout: "", stderr: "", spawnError: undefined };
  child.stdout?.on("data", (chunk) => {
    const text = sanitize(state.stdout + chunk.toString(), secrets);
    state.stdout = text;
    appendLog(`[service stdout] ${text.slice(-2000)}`);
  });
  child.stderr?.on("data", (chunk) => {
    const text = sanitize(state.stderr + chunk.toString(), secrets);
    state.stderr = text;
    appendLog(`[service stderr] ${text.slice(-2000)}`);
  });
  child.once("error", (error) => {
    state.spawnError = error;
  });
  return state;
}

async function isHealthy(service) {
  try {
    const response = await fetch(service.healthUrl, {
      method: "GET",
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function spawnService(service) {
  const env = { ...process.env, ...resolveEnv(service.env) };
  appendLog(`[spawn] ${service.command} ${service.args.join(" ")}`);
  const child = spawn(service.command, service.args, {
    cwd: expandHome(service.cwd),
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  child.unref();
  child.once("exit", (code, signal) => appendLog(`[exit] code=${code} signal=${signal}`));
  return { child, logs: attachLogs(child, env) };
}

function startupError(name, service, logs) {
  const detail = logs.stderr || logs.stdout || "服务进程没有输出日志";
  return new Error(`${name} 自动启动失败：${detail}`);
}

async function waitForService(name, service, child, logs) {
  const deadline = Date.now() + service.startupTimeoutMs;
  while (Date.now() < deadline) {
    if (logs.spawnError) throw logs.spawnError;
    if (child.exitCode !== null) throw startupError(name, service, logs);
    if (await isHealthy(service)) {
      child.stdout?.destroy();
      child.stderr?.destroy();
      appendLog(`[ready] ${name}`);
      return;
    }
    await delay(POLL_INTERVAL_MS);
  }
  throw new Error(`${name} 自动启动超时（${service.startupTimeoutMs}ms）：${logs.stderr || logs.stdout}`);
}

export class ServiceSupervisor {
  constructor(services = {}) {
    this.services = services;
    this.readiness = null;
    this.timer = null;
    this.restarting = new Set();
    this.starting = false;
  }

  start() {
    if (!this.readiness) {
      this.readiness = this.startAll().catch((error) => {
        this.readiness = null;
        throw error;
      });
      this.readiness.catch(() => {});
    }
    if (!this.timer && Object.keys(this.services).length > 0) {
      this.timer = setInterval(() => this.watchdog(), WATCHDOG_INTERVAL_MS);
      this.timer.unref();
    }
    return this.readiness;
  }

  async startAll() {
    this.starting = true;
    try {
      for (const [name, service] of Object.entries(this.services)) {
        await this.ensureService(name, service);
      }
    } finally {
      this.starting = false;
    }
  }

  async ensureService(name, service) {
    if (await isHealthy(service)) return;
    const { child, logs } = spawnService(service);
    await waitForService(name, service, child, logs);
  }

  async watchdog() {
    if (this.starting) return;
    for (const [name, service] of Object.entries(this.services)) {
      if (this.restarting.has(name)) continue;
      this.restarting.add(name);
      try {
        if (!(await isHealthy(service))) {
          appendLog(`[watchdog] restarting ${name}`);
          await this.ensureService(name, service);
        }
      } catch (error) {
        appendLog(`[watchdog:error] ${name}: ${error.message}`);
        console.error(`[tdai-memory] ${name} watchdog restart failed: ${error.message}`);
      } finally {
        this.restarting.delete(name);
      }
    }
  }
}
