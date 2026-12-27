import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const DEFAULT_GATEWAY_URL = "http://127.0.0.1:8420";
const DEFAULT_CONFIG_PATH = path.join(homedir(), ".memory-tencentdb", "stepcode-mcp.json");
const DEFAULT_TIMEOUT_MS = 30_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 120_000;
const MIN_STARTUP_TIMEOUT_MS = 5_000;
const MAX_STARTUP_TIMEOUT_MS = 600_000;
const MAX_SESSION_KEY_CHARS = 256;
const MIN_HOOK_TIMEOUT_MS = 500;
const MAX_HOOK_TIMEOUT_MS = 60_000;
const MAX_COOLDOWN_MS = 600_000;
const DEFAULT_HOOKS = Object.freeze({
  enabled: true,
  sessionKey: "",
  autoReflect: true,
  autoApply: true,
  recallTimeoutMs: 5_000,
  captureTimeoutMs: 4_000,
  shutdownTimeoutMs: 2_000,
  cooldownMs: 30_000,
});
const HOOKS_ENABLED_VALUES = new Map([
  ["0", false],
  ["false", false],
  ["off", false],
  ["1", true],
  ["true", true],
  ["on", true],
]);

function readFileConfig(configPath) {
  try {
    return JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw new Error(`无法读取 TDAI Memory 配置 ${configPath}: ${error.message}`);
  }
}

function resolveGatewayUrl(fileConfig, env) {
  const gatewayUrl = env.TDAI_MEMORY_GATEWAY_URL?.trim()
    || fileConfig.gatewayUrl
    || DEFAULT_GATEWAY_URL;
  const parsedUrl = new URL(gatewayUrl);
  if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
    throw new Error("TDAI Gateway URL 必须是无需内嵌凭证的 http/https 地址");
  }
  return gatewayUrl.replace(/\/+$/, "");
}

function resolveTimeout(fileConfig, env) {
  const timeoutMs = Number(env.TDAI_MEMORY_TIMEOUT_MS || fileConfig.timeoutMs || DEFAULT_TIMEOUT_MS);
  if (!Number.isFinite(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(`TDAI Memory 超时必须在 ${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS}ms 之间`);
  }
  return timeoutMs;
}

function resolveHookTimeout(raw, name) {
  if (raw[name] === undefined) return DEFAULT_HOOKS[name];
  const value = raw[name];
  if (!Number.isInteger(value) || value < MIN_HOOK_TIMEOUT_MS || value > MAX_HOOK_TIMEOUT_MS) {
    throw new Error(`hooks.${name} 必须是 ${MIN_HOOK_TIMEOUT_MS}-${MAX_HOOK_TIMEOUT_MS} 之间的整数`);
  }
  return value;
}

function resolveHookBooleanEnv(env, name) {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  const parsed = HOOKS_ENABLED_VALUES.get(raw.toLowerCase());
  if (parsed === undefined) {
    throw new Error(`${name} 只能是 1/true/on 或 0/false/off`);
  }
  return parsed;
}

function resolveHooks(fileConfig, env) {
  const raw = fileConfig.hooks === undefined ? {} : fileConfig.hooks;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("hooks 必须是对象");
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    throw new Error("hooks.enabled 必须是布尔值");
  }
  for (const name of ["autoReflect", "autoApply"]) {
    if (raw[name] !== undefined && typeof raw[name] !== "boolean") {
      throw new Error(`hooks.${name} 必须是布尔值`);
    }
  }
  if (raw.sessionKey !== undefined) {
    if (typeof raw.sessionKey !== "string") throw new Error("hooks.sessionKey 必须是字符串");
    if (raw.sessionKey.length > MAX_SESSION_KEY_CHARS) {
      throw new Error(`hooks.sessionKey 不能超过 ${MAX_SESSION_KEY_CHARS} 字符`);
    }
  }
  const hooks = {
    enabled: raw.enabled ?? DEFAULT_HOOKS.enabled,
    sessionKey: (raw.sessionKey ?? DEFAULT_HOOKS.sessionKey).trim(),
    autoReflect: raw.autoReflect ?? DEFAULT_HOOKS.autoReflect,
    autoApply: raw.autoApply ?? DEFAULT_HOOKS.autoApply,
    recallTimeoutMs: resolveHookTimeout(raw, "recallTimeoutMs"),
    captureTimeoutMs: resolveHookTimeout(raw, "captureTimeoutMs"),
    shutdownTimeoutMs: resolveHookTimeout(raw, "shutdownTimeoutMs"),
    cooldownMs: DEFAULT_HOOKS.cooldownMs,
  };
  if (raw.cooldownMs !== undefined) {
    if (!Number.isInteger(raw.cooldownMs) || raw.cooldownMs < 0 || raw.cooldownMs > MAX_COOLDOWN_MS) {
      throw new Error(`hooks.cooldownMs 必须是 0-${MAX_COOLDOWN_MS} 之间的整数`);
    }
    hooks.cooldownMs = raw.cooldownMs;
  }
  const enabledEnv = resolveHookBooleanEnv(env, "TDAI_MEMORY_HOOKS_ENABLED");
  if (enabledEnv !== undefined) hooks.enabled = enabledEnv;
  const autoReflectEnv = resolveHookBooleanEnv(env, "TDAI_MEMORY_AUTO_REFLECT");
  if (autoReflectEnv !== undefined) hooks.autoReflect = autoReflectEnv;
  const autoApplyEnv = resolveHookBooleanEnv(env, "TDAI_MEMORY_AUTO_APPLY");
  if (autoApplyEnv !== undefined) hooks.autoApply = autoApplyEnv;
  const sessionKeyEnv = env.TDAI_MEMORY_SESSION_KEY?.trim();
  if (sessionKeyEnv) {
    if (sessionKeyEnv.length > MAX_SESSION_KEY_CHARS) {
      throw new Error(`TDAI_MEMORY_SESSION_KEY 不能超过 ${MAX_SESSION_KEY_CHARS} 字符`);
    }
    hooks.sessionKey = sessionKeyEnv;
  }
  return hooks;
}

function resolveService(raw, name) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`autoStart.${name} 必须是对象`);
  }
  if (typeof raw.command !== "string" || !raw.command.trim()) {
    throw new Error(`autoStart.${name}.command 必须是非空字符串`);
  }
  if (!Array.isArray(raw.args) || raw.args.some((item) => typeof item !== "string")) {
    throw new Error(`autoStart.${name}.args 必须是字符串数组`);
  }
  const healthUrl = new URL(raw.healthUrl);
  if (!['http:', 'https:'].includes(healthUrl.protocol)) {
    throw new Error(`autoStart.${name}.healthUrl 必须是 http/https 地址`);
  }
  const defaultTimeout = name === "embedding" ? 180_000 : 60_000;
  const startupTimeoutMs = Number(raw.startupTimeoutMs || defaultTimeout);
  if (!Number.isInteger(startupTimeoutMs)
    || startupTimeoutMs < MIN_STARTUP_TIMEOUT_MS
    || startupTimeoutMs > MAX_STARTUP_TIMEOUT_MS) {
    throw new Error(`autoStart.${name}.startupTimeoutMs 必须在 ${MIN_STARTUP_TIMEOUT_MS}-${MAX_STARTUP_TIMEOUT_MS}ms 之间`);
  }
  const env = raw.env ?? {};
  if (!env || typeof env !== "object" || Array.isArray(env)
    || Object.values(env).some((value) => typeof value !== "string")) {
    throw new Error(`autoStart.${name}.env 必须是字符串到字符串的对象`);
  }
  return {
    command: raw.command.trim(),
    args: [...raw.args],
    cwd: typeof raw.cwd === "string" ? raw.cwd : undefined,
    healthUrl: healthUrl.toString(),
    startupTimeoutMs,
    env,
  };
}

function resolveAutoStart(fileConfig) {
  const raw = fileConfig.autoStart;
  if (raw === undefined) return { enabled: false, services: {} };
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof raw.enabled !== "boolean") {
    throw new Error("autoStart.enabled 必须是布尔值");
  }
  if (!raw.enabled) return { enabled: false, services: {} };
  const services = {};
  for (const name of ["embedding", "gateway"]) {
    if (raw[name] !== undefined) services[name] = resolveService(raw[name], name);
  }
  if (Object.keys(services).length === 0) throw new Error("autoStart.enabled=true 时至少配置一个服务");
  return { enabled: true, services };
}

export function loadConfig(env = process.env) {
  const configPath = env.TDAI_MEMORY_CONFIG?.trim() || DEFAULT_CONFIG_PATH;
  const fileConfig = readFileConfig(configPath);
  const apiKey = env.TDAI_MEMORY_GATEWAY_API_KEY?.trim()
    || env.TDAI_GATEWAY_API_KEY?.trim()
    || fileConfig.apiKey
    || "";
  return {
    gatewayUrl: resolveGatewayUrl(fileConfig, env),
    apiKey,
    timeoutMs: resolveTimeout(fileConfig, env),
    autoStart: resolveAutoStart(fileConfig),
    hooks: resolveHooks(fileConfig, env),
  };
}
