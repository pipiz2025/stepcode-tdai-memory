import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const serverPath = fileURLToPath(new URL("../mcp/server.mjs", import.meta.url));
const mockServicePath = fileURLToPath(new URL("./fixtures/mock-service.mjs", import.meta.url));
const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../step.plugin.json", import.meta.url)), "utf8"));
const expectedTools = [
  "tdai_capture",
  "tdai_health",
  "tdai_recall",
  "tdai_search_conversations",
  "tdai_search_memories",
  "tdai_seed",
  "tdai_self_apply",
  "tdai_self_propose",
  "tdai_self_rollback",
  "tdai_self_status",
  "tdai_session_end",
];

async function startGateway(t) {
  const requests = [];
  const gateway = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({ method: request.method, url: request.url, headers: request.headers, body });
    response.setHeader("content-type", "application/json");
    if (request.method === "GET" && request.url === "/health") {
      response.end(JSON.stringify({ status: "ok", stores: { embeddingService: true } }));
      return;
    }
    if (request.method === "POST" && request.url === "/capture") {
      response.end(JSON.stringify({ l0_recorded: 1, scheduler_notified: true }));
      return;
    }
    if (request.method === "POST" && request.url === "/search/memories") {
      response.end(JSON.stringify({ results: "memory-result", total: 1, strategy: "hybrid" }));
      return;
    }
    if (request.method === "POST" && request.url === "/seed") {
      response.end(JSON.stringify({
        sessions_processed: 1,
        rounds_processed: 1,
        messages_processed: 2,
        l0_recorded: 2,
        duration_ms: 5,
        output_dir: "seed-test",
      }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not found" }));
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => new Promise((resolve) => gateway.close(resolve)));
  return { url: `http://127.0.0.1:${gateway.address().port}`, requests };
}

async function startClient(t, gatewayUrl, extraEnv = {}) {
  const child = spawn(process.execPath, [serverPath], {
    env: {
      ...process.env,
      TDAI_MEMORY_GATEWAY_URL: gatewayUrl,
      TDAI_MEMORY_GATEWAY_API_KEY: "test-token",
      TDAI_MEMORY_TIMEOUT_MS: "3000",
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  const pending = new Map();
  let nextId = 1;
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    while (buffer.includes("\n")) {
      const index = buffer.indexOf("\n");
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.id && pending.has(message.id)) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        message.error ? reject(new Error(message.error.message)) : resolve(message.result);
      }
    }
  });
  child.stderr.on("data", () => {});
  const failPending = (error) => {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  child.once("error", failPending);
  child.once("exit", (code) => failPending(new Error(`MCP server exited with code ${code}`)));
  return {
    send(method, params = {}) {
      const id = nextId++;
      const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return result;
    },
    notify(method, params = {}) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
  };
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function textResult(result) {
  assert.equal(result.isError, undefined);
  assert.equal(result.content[0].type, "text");
  return JSON.parse(result.content[0].text);
}

test("MCP handshake exposes the TDAI tools", async (t) => {
  const gateway = await startGateway(t);
  const client = await startClient(t, gateway.url);
  const initialized = await client.send("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "tdai-test", version: "1.0.0" },
  });
  assert.equal(initialized.protocolVersion, "2025-11-25");
  assert.equal(initialized.serverInfo.name, "tdai-memory");
  assert.equal(initialized.serverInfo.version, manifest.version);
  await client.notify("notifications/initialized");
  const listed = await client.send("tools/list");
  assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), expectedTools);
});

test("health and capture calls map to the TDAI Gateway", async (t) => {
  const gateway = await startGateway(t);
  const client = await startClient(t, gateway.url);
  await client.send("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const health = textResult(await client.send("tools/call", { name: "tdai_health", arguments: {} }));
  assert.equal(health.status, "ok");
  const captured = textResult(await client.send("tools/call", {
    name: "tdai_capture",
    arguments: {
      userContent: "Remember my preference",
      assistantContent: "I will remember it",
      sessionKey: "workspace:demo",
      sessionId: "session-1",
    },
  }));
  assert.equal(captured.l0_recorded, 1);
  const captureRequest = gateway.requests.find((request) => request.url === "/capture");
  assert.equal(captureRequest.headers.authorization, "Bearer test-token");
  assert.deepEqual(captureRequest.body, {
    user_content: "Remember my preference",
    assistant_content: "I will remember it",
    session_key: "workspace:demo",
    session_id: "session-1",
    messages: [
      { role: "user", content: "Remember my preference" },
      { role: "assistant", content: "I will remember it" },
    ],
  });
});

test("memory search maps filters and unknown tools return MCP errors", async (t) => {
  const gateway = await startGateway(t);
  const client = await startClient(t, gateway.url);
  await client.send("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const found = textResult(await client.send("tools/call", {
    name: "tdai_search_memories",
    arguments: { query: "project conventions", limit: 3, scene: "work" },
  }));
  assert.equal(found.results, "memory-result");
  const searchRequest = gateway.requests.find((request) => request.url === "/search/memories");
  assert.deepEqual(searchRequest.body, { query: "project conventions", limit: 3, scene: "work" });
  const invalid = await client.send("tools/call", { name: "missing_tool", arguments: {} });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /Unknown tool/);
});

test("seed maps camelCase options to the snake_case Gateway body", async (t) => {
  const gateway = await startGateway(t);
  const client = await startClient(t, gateway.url);
  await client.send("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const data = {
    sessions: [
      {
        sessionKey: "workspace:seed",
        conversations: [[
          { role: "user", content: "seed question" },
          { role: "assistant", content: "seed answer" },
        ]],
      },
    ],
  };
  const seeded = textResult(await client.send("tools/call", {
    name: "tdai_seed",
    arguments: {
      data,
      sessionKey: "workspace:demo",
      strictRoundRole: true,
      autoFillTimestamps: false,
    },
  }));
  assert.equal(seeded.sessions_processed, 1);
  const seedRequest = gateway.requests.find((request) => request.url === "/seed");
  assert.deepEqual(seedRequest.body, {
    data,
    session_key: "workspace:demo",
    strict_round_role: true,
    auto_fill_timestamps: false,
  });
  const arrayData = [{ sessionKey: "workspace:array", conversations: [[{ role: "user", content: "hi" }]] }];
  await textResult(await client.send("tools/call", { name: "tdai_seed", arguments: { data: arrayData } }));
  const minimalRequest = gateway.requests.filter((request) => request.url === "/seed")[1];
  assert.deepEqual(minimalRequest.body, { data: arrayData });
});

test("invalid seed data returns MCP errors", async (t) => {
  const gateway = await startGateway(t);
  const client = await startClient(t, gateway.url);
  await client.send("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const nullResult = await client.send("tools/call", { name: "tdai_seed", arguments: { data: null } });
  assert.equal(nullResult.isError, true);
  assert.match(nullResult.content[0].text, /data/);
  const oversizedResult = await client.send("tools/call", {
    name: "tdai_seed",
    arguments: { data: { sessions: "x".repeat(2_000_001) } },
  });
  assert.equal(oversizedResult.isError, true);
  assert.match(oversizedResult.content[0].text, /2000000/);
  assert.equal(gateway.requests.some((request) => request.url === "/seed"), false);
});

test("autoStart launches a configured service before serving tools", async (t) => {
  const port = await freePort();
  const directory = mkdtempSync(path.join(tmpdir(), "tdai-mcp-"));
  const pidFile = path.join(directory, "service.pid");
  const configPath = path.join(directory, "config.json");
  const gatewayUrl = `http://127.0.0.1:${port}`;
  writeFileSync(configPath, JSON.stringify({
    gatewayUrl,
    timeoutMs: 5000,
    autoStart: {
      enabled: true,
      gateway: {
        command: process.execPath,
        args: [mockServicePath, String(port), pidFile],
        healthUrl: `${gatewayUrl}/health`,
        startupTimeoutMs: 10_000,
      },
    },
  }));
  t.after(() => {
    if (existsSync(pidFile)) process.kill(Number(readFileSync(pidFile, "utf8")));
    rmSync(directory, { recursive: true, force: true });
  });
  const client = await startClient(t, gatewayUrl, { TDAI_MEMORY_CONFIG: configPath });
  await client.send("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const health = textResult(await client.send("tools/call", { name: "tdai_health", arguments: {} }));
  assert.equal(health.status, "ok");
  assert.equal(existsSync(pidFile), true);
});

test("watchdog restarts a service that exits after startup", async (t) => {
  const port = await freePort();
  const directory = mkdtempSync(path.join(tmpdir(), "tdai-watchdog-"));
  const pidFile = path.join(directory, "service.pid");
  const configPath = path.join(directory, "config.json");
  const gatewayUrl = `http://127.0.0.1:${port}`;
  writeFileSync(configPath, JSON.stringify({
    gatewayUrl,
    timeoutMs: 5000,
    autoStart: {
      enabled: true,
      gateway: {
        command: process.execPath,
        args: [mockServicePath, String(port), pidFile],
        healthUrl: `${gatewayUrl}/health`,
        startupTimeoutMs: 10_000,
      },
    },
  }));
  t.after(() => {
    if (existsSync(pidFile)) process.kill(Number(readFileSync(pidFile, "utf8")));
    rmSync(directory, { recursive: true, force: true });
  });
  const client = await startClient(t, gatewayUrl, { TDAI_MEMORY_CONFIG: configPath });
  await client.send("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  const first = textResult(await client.send("tools/call", { name: "tdai_health", arguments: {} }));
  assert.equal(first.status, "ok");
  process.kill(Number(readFileSync(pidFile, "utf8")));
  const deadline = Date.now() + 25_000;
  let restarted = false;
  while (Date.now() < deadline && !restarted) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      const health = textResult(await client.send("tools/call", { name: "tdai_health", arguments: {} }));
      restarted = health.status === "ok";
    } catch {
      // 服务重启期间健康检查失败是预期行为。
    }
  }
  assert.equal(restarted, true);
});

test("self-optimization tools manage the lesson lifecycle", async (t) => {
  const gateway = await startGateway(t);
  const directory = mkdtempSync(path.join(tmpdir(), "tdai-self-"));
  const selfDir = path.join(directory, "self");
  const configPath = path.join(directory, "config.json");
  writeFileSync(configPath, JSON.stringify({ gatewayUrl: gateway.url, timeoutMs: 3000 }));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const client = await startClient(t, gateway.url, {
    TDAI_MEMORY_SELF_DIR: selfDir,
    TDAI_MEMORY_CONFIG: configPath,
  });
  await client.send("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } });

  const initial = textResult(await client.send("tools/call", { name: "tdai_self_status", arguments: {} }));
  assert.equal(initial.version, 0);
  assert.deepEqual(initial.lessons, []);
  assert.deepEqual(initial.pendingProposals, []);
  assert.equal(initial.pendingReflection, false);
  assert.equal(initial.historyCount, 0);
  assert.equal(initial.storeDir, selfDir);

  const firstProposal = textResult(await client.send("tools/call", {
    name: "tdai_self_propose",
    arguments: {
      title: "先读代码再修改",
      rule: "修改前先阅读相关文件与调用链",
      evidence: "用户多次纠正未读代码就改",
      scope: "workflow",
    },
  }));
  assert.match(firstProposal.id, /^P-/);
  assert.equal(firstProposal.action, "add");
  assert.equal(firstProposal.status, "pending");

  const pendingStatus = textResult(await client.send("tools/call", { name: "tdai_self_status", arguments: {} }));
  assert.equal(pendingStatus.version, 0);
  assert.equal(pendingStatus.pendingProposals.length, 1);
  assert.equal(pendingStatus.pendingProposals[0].id, firstProposal.id);

  const appliedV1 = textResult(await client.send("tools/call", {
    name: "tdai_self_apply",
    arguments: { proposalId: firstProposal.id, approvalNote: "用户已批准" },
  }));
  assert.equal(appliedV1.version, 1);
  assert.match(appliedV1.lesson.id, /^L-/);
  assert.equal(appliedV1.lesson.title, "先读代码再修改");
  assert.equal(appliedV1.proposalId, firstProposal.id);

  const secondProposal = textResult(await client.send("tools/call", {
    name: "tdai_self_propose",
    arguments: {
      title: "回答用简体中文",
      rule: "默认使用简体中文回答",
      evidence: "用户偏好",
    },
  }));
  const appliedV2 = textResult(await client.send("tools/call", {
    name: "tdai_self_apply",
    arguments: { proposalId: secondProposal.id },
  }));
  assert.equal(appliedV2.version, 2);
  const v2Status = textResult(await client.send("tools/call", { name: "tdai_self_status", arguments: {} }));
  assert.equal(v2Status.lessons.length, 2);
  assert.equal(v2Status.historyCount, 2);

  const rolledBack = textResult(await client.send("tools/call", { name: "tdai_self_rollback", arguments: {} }));
  assert.equal(rolledBack.version, 3);
  assert.equal(rolledBack.restoredFrom, 1);
  assert.equal(rolledBack.lessons, 1);
  const v3Status = textResult(await client.send("tools/call", { name: "tdai_self_status", arguments: {} }));
  assert.equal(v3Status.version, 3);
  assert.equal(v3Status.lessons.length, 1);
  assert.equal(v3Status.lessons[0].title, "先读代码再修改");
  assert.equal(v3Status.historyCount, 1);

  const rolledBackToEmpty = textResult(await client.send("tools/call", { name: "tdai_self_rollback", arguments: {} }));
  assert.equal(rolledBackToEmpty.version, 4);
  assert.equal(rolledBackToEmpty.restoredFrom, 0);
  assert.equal(rolledBackToEmpty.lessons, 0);
  const v4Status = textResult(await client.send("tools/call", { name: "tdai_self_status", arguments: {} }));
  assert.equal(v4Status.version, 4);
  assert.equal(v4Status.lessons.length, 0);
  assert.equal(v4Status.historyCount, 0);

  const invalid = await client.send("tools/call", { name: "tdai_self_apply", arguments: { proposalId: "P-missing" } });
  assert.equal(invalid.isError, true);
  assert.match(invalid.content[0].text, /未找到提案/);
});
