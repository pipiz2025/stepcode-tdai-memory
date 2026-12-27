import { createInterface } from "node:readline";
import { loadConfig } from "./config.mjs";
import { requestGateway } from "./gateway.mjs";
import { applyProposal, getSelfStatus, proposeLesson, resolveSelfDir, rollbackLast } from "./self-optimize.mjs";
import { ServiceSupervisor } from "./supervisor.mjs";
import { MAX_LIMIT, tools } from "./tools.mjs";

const SERVER_NAME = "tdai-memory";
const SERVER_VERSION = "0.5.0";
const MAX_TEXT_CHARS = 200_000;
const MAX_QUERY_CHARS = 10_000;
const MAX_SESSION_KEY_CHARS = 256;
const MAX_SEED_CHARS = 2_000_000;
const SUPPORTED_PROTOCOLS = new Set([
  "2024-10-07",
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
]);

function stringArgument(args, key, { required = true, maxChars = MAX_TEXT_CHARS } = {}) {
  const value = args[key];
  if (value === undefined && !required) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new Error(`${key} 必须是非空字符串`);
  if (value.length > maxChars) throw new Error(`${key} 超过 ${maxChars} 字符上限`);
  return value;
}

function optionalInteger(args, key, { min = 1, max = MAX_LIMIT } = {}) {
  if (args[key] === undefined) return undefined;
  const value = args[key];
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} 必须是 ${min}-${max} 之间的整数`);
  }
  return value;
}

function optionalBoolean(args, key) {
  if (args[key] === undefined) return undefined;
  if (typeof args[key] !== "boolean") throw new Error(`${key} 必须是布尔值`);
  return args[key];
}

function seedData(args) {
  const data = args.data;
  if (!data || typeof data !== "object") throw new Error("data 必须是非 null 的对象或数组");
  let serialized;
  try {
    serialized = JSON.stringify(data);
  } catch {
    throw new Error("data 必须是可序列化的 JSON 对象或数组");
  }
  if (typeof serialized !== "string") throw new Error("data 必须是可序列化的 JSON 对象或数组");
  if (serialized.length > MAX_SEED_CHARS) throw new Error(`data 超过 ${MAX_SEED_CHARS} 字符上限`);
  return data;
}

function normalizeMessages(args, userContent, assistantContent) {
  if (args.messages === undefined) {
    return [
      { role: "user", content: userContent },
      { role: "assistant", content: assistantContent },
    ];
  }
  if (!Array.isArray(args.messages) || args.messages.length > 100) throw new Error("messages 必须是最多 100 条的数组");
  return args.messages.map((message, index) => {
    if (!message || typeof message !== "object") throw new Error(`messages[${index}] 必须是对象`);
    const role = stringArgument(message, "role", { maxChars: 32 });
    if (!["system", "user", "assistant", "tool"].includes(role)) {
      throw new Error(`messages[${index}].role 不支持 ${role}`);
    }
    return { role, content: stringArgument(message, "content") };
  });
}

function captureRequest(config, args) {
  const userContent = stringArgument(args, "userContent");
  const assistantContent = stringArgument(args, "assistantContent");
  return requestGateway(config, {
    method: "POST",
    route: "/capture",
    body: {
      user_content: userContent,
      assistant_content: assistantContent,
      session_key: stringArgument(args, "sessionKey", { maxChars: MAX_SESSION_KEY_CHARS }),
      session_id: stringArgument(args, "sessionId", { required: false, maxChars: MAX_SESSION_KEY_CHARS }),
      messages: normalizeMessages(args, userContent, assistantContent),
    },
  });
}

function seedRequest(config, args) {
  return requestGateway(config, {
    method: "POST",
    route: "/seed",
    body: {
      data: seedData(args),
      session_key: stringArgument(args, "sessionKey", { required: false, maxChars: MAX_SESSION_KEY_CHARS }),
      strict_round_role: optionalBoolean(args, "strictRoundRole"),
      auto_fill_timestamps: optionalBoolean(args, "autoFillTimestamps"),
    },
  });
}

async function callTool(config, name, args) {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("arguments 必须是对象");
  switch (name) {
    case "tdai_health":
      return requestGateway(config, { method: "GET", route: "/health" });
    case "tdai_recall":
      return requestGateway(config, {
        method: "POST",
        route: "/recall",
        body: {
          query: stringArgument(args, "query", { maxChars: MAX_QUERY_CHARS }),
          session_key: stringArgument(args, "sessionKey", { maxChars: MAX_SESSION_KEY_CHARS }),
        },
      });
    case "tdai_capture":
      return captureRequest(config, args);
    case "tdai_seed":
      return seedRequest(config, args);
    case "tdai_search_memories":
      return requestGateway(config, {
        method: "POST",
        route: "/search/memories",
        body: {
          query: stringArgument(args, "query", { maxChars: MAX_QUERY_CHARS }),
          limit: optionalInteger(args, "limit"),
          type: stringArgument(args, "type", { required: false, maxChars: 64 }),
          scene: stringArgument(args, "scene", { required: false, maxChars: 256 }),
        },
      });
    case "tdai_search_conversations":
      return requestGateway(config, {
        method: "POST",
        route: "/search/conversations",
        body: {
          query: stringArgument(args, "query", { maxChars: MAX_QUERY_CHARS }),
          limit: optionalInteger(args, "limit"),
          session_key: stringArgument(args, "sessionKey", { required: false, maxChars: MAX_SESSION_KEY_CHARS }),
        },
      });
    case "tdai_session_end":
      return requestGateway(config, {
        method: "POST",
        route: "/session/end",
        body: { session_key: stringArgument(args, "sessionKey", { maxChars: MAX_SESSION_KEY_CHARS }) },
      });
    case "tdai_self_status":
      return getSelfStatus(resolveSelfDir());
    case "tdai_self_propose":
      return proposeLesson(resolveSelfDir(), {
        title: stringArgument(args, "title", { maxChars: 120 }),
        rule: stringArgument(args, "rule", { maxChars: 2_000 }),
        evidence: stringArgument(args, "evidence", { maxChars: 2_000 }),
        scope: stringArgument(args, "scope", { required: false, maxChars: 120 }),
        targetId: stringArgument(args, "targetId", { required: false, maxChars: 128 }),
      });
    case "tdai_self_apply":
      return applyProposal(
        resolveSelfDir(),
        stringArgument(args, "proposalId", { maxChars: 128 }),
        stringArgument(args, "approvalNote", { required: false, maxChars: 500 }),
      );
    case "tdai_self_rollback":
      return rollbackLast(resolveSelfDir());
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function toolResult(data) {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

async function handleMessage(config, message) {
  if (message.method === "notifications/initialized") return undefined;
  if (message.method === "initialize") {
    const requested = message.params?.protocolVersion;
    return {
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: SUPPORTED_PROTOCOLS.has(requested) ? requested : "2024-11-05",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      },
    };
  }
  if (message.method === "ping") return { jsonrpc: "2.0", id: message.id, result: {} };
  if (message.method === "tools/list") {
    return { jsonrpc: "2.0", id: message.id, result: { tools } };
  }
  if (message.method === "tools/call") {
    try {
      const data = await callTool(config, message.params?.name, message.params?.arguments ?? {});
      return { jsonrpc: "2.0", id: message.id, result: toolResult(data) };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: { isError: true, content: [{ type: "text", text: error.message }] },
      };
    }
  }
  if (message.id === undefined) return undefined;
  return rpcError(message.id, -32601, `Method not found: ${message.method}`);
}

async function main() {
  const loaded = loadConfig();
  const supervisor = new ServiceSupervisor(loaded.autoStart.services);
  const config = { ...loaded, ready: () => supervisor.start() };
  supervisor.start();
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of input) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      process.stdout.write(`${JSON.stringify(rpcError(null, -32700, "Parse error"))}\n`);
      continue;
    }
    if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      process.stdout.write(`${JSON.stringify(rpcError(message?.id ?? null, -32600, "Invalid Request"))}\n`);
      continue;
    }
    const response = await handleMessage(config, message);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}

main().catch((error) => {
  console.error(`[tdai-memory] ${error.message}`);
  process.exitCode = 1;
});
