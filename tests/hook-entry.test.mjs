import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createExtension } from "../entry/index.mjs";
import { loadConfig } from "../mcp/config.mjs";
import { applyProposal, proposeLesson, queueReflection } from "../mcp/self-optimize.mjs";

const TASKS_CWD = "C:\\Users\\example\\Documents\\StepCode\\tasks\\demo-task";
const WORKSPACE_CWD = "E:\\work\\step-tdai-memory";

async function startGateway(t) {
  const requests = [];
  const gateway = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({ method: request.method, url: request.url, headers: request.headers, body });
    response.setHeader("content-type", "application/json");
    if (request.method === "POST" && request.url === "/recall") {
      response.end(JSON.stringify({
        context: [
          "<user-persona>偏好简体中文</user-persona>",
          "<memory-tools-guide>调用 tdai_memory_search 或 tdai_conversation_search</memory-tools-guide>",
          "<scene-navigation>场景：StepCode 开发，可调用 tdai_memory_search 或 tdai_conversation_search</scene-navigation>",
        ].join("\n"),
        strategy: "hybrid",
        memory_count: 2,
      }));
      return;
    }
    if (request.method === "POST" && request.url === "/search/memories") {
      response.end(JSON.stringify({ results: "用户偏好结论先行", total: 1, strategy: "hybrid" }));
      return;
    }
    if (request.method === "POST" && request.url === "/capture") {
      response.end(JSON.stringify({ l0_recorded: 1, scheduler_notified: true }));
      return;
    }
    if (request.method === "POST" && request.url === "/session/end") {
      response.end(JSON.stringify({ flushed: true }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not found" }));
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => new Promise((resolve) => {
    gateway.closeAllConnections?.();
    gateway.close(resolve);
  }));
  return { url: `http://127.0.0.1:${gateway.address().port}`, requests };
}

function createHookEnv(t, gatewayUrl, configOverrides = {}, envOverrides = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "tdai-hook-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, "stepcode-mcp.json");
  const logPath = path.join(directory, "hook.log");
  const selfDir = path.join(directory, "self");
  const config = {
    gatewayUrl,
    timeoutMs: 3000,
    ...configOverrides,
    hooks: {
      recallTimeoutMs: 1000,
      captureTimeoutMs: 1000,
      shutdownTimeoutMs: 1000,
      cooldownMs: 60000,
      ...(configOverrides.hooks || {}),
    },
  };
  writeFileSync(configPath, JSON.stringify(config));
  const env = {
    TDAI_MEMORY_CONFIG: configPath,
    TDAI_MEMORY_LOG_FILE: logPath,
    TDAI_MEMORY_SELF_DIR: selfDir,
    ...envOverrides,
  };
  return { env, directory, configPath, logPath, selfDir };
}

function createContext(cwd, sessionId = "session-1") {
  return { cwd, sessionManager: { getSessionId: () => sessionId } };
}

async function loadHandlers(env) {
  const handlers = {};
  const extension = createExtension({ env });
  await extension({ on: (event, handler) => { handlers[event] = handler; } });
  return handlers;
}

function addLesson(selfDir, { title, rule, evidence, scope } = {}) {
  const proposal = proposeLesson(selfDir, {
    title: title ?? "先读代码",
    rule: rule ?? "修改前先阅读相关文件",
    evidence: evidence ?? "用户纠正",
    scope: scope ?? "workflow",
  });
  return applyProposal(selfDir, proposal.id, "已批准");
}

test("before_agent_start injects lessons, search results and cleaned recall context", async (t) => {
  const gateway = await startGateway(t);
  const fixture = createHookEnv(t, gateway.url);
  addLesson(fixture.selfDir, { title: "先读代码", rule: "修改前先阅读相关文件", scope: "workflow" });
  const handlers = await loadHandlers(fixture.env);
  const result = await handlers.before_agent_start(
    { type: "before_agent_start", prompt: "请帮我重构模块", images: [], systemPrompt: "BASE PROMPT", systemPromptOptions: {} },
    createContext(TASKS_CWD),
  );
  assert.equal(result.message, undefined);
  const text = result.systemPrompt;
  assert.match(text, /^BASE PROMPT\n\n<tdai-memory-context>/);
  assert.match(text, /<tdai-memory-context>/);
  assert.match(text, /<\/tdai-memory-context>/);
  assert.match(text, /## 自我优化规则（v1）/);
  assert.match(text, /- \[workflow\] 先读代码：修改前先阅读相关文件/);
  assert.match(text, /## 相关记忆/);
  assert.match(text, /用户偏好结论先行/);
  assert.match(text, /## 用户画像与场景/);
  assert.match(text, /<user-persona>偏好简体中文<\/user-persona>/);
  assert.match(text, /<scene-navigation>场景：StepCode 开发，可调用 tdai_search_memories 或 tdai_search_conversations<\/scene-navigation>/);
  assert.doesNotMatch(text, /<memory-tools-guide>/);
  assert.doesNotMatch(text, /tdai_memory_search/);
  assert.doesNotMatch(text, /tdai_conversation_search/);
  const recallRequest = gateway.requests.find((request) => request.url === "/recall");
  assert.deepEqual(recallRequest.body, { query: "请帮我重构模块", session_key: "workspace:stepcode" });
  const searchRequest = gateway.requests.find((request) => request.url === "/search/memories");
  assert.deepEqual(searchRequest.body, { query: "请帮我重构模块", limit: 5 });
});

test("agent_end captures the sanitized last turn once", async (t) => {
  const gateway = await startGateway(t);
  const fixture = createHookEnv(t, gateway.url);
  const handlers = await loadHandlers(fixture.env);
  const messages = [
    { role: "user", content: [{ type: "text", text: "第一轮问题" }] },
    { role: "assistant", content: [{ type: "text", text: "第一轮回答" }] },
    {
      role: "user",
      content: [{
        type: "text",
        text: "请记住 api_key=sk-abcdefghijklmnop 以及 password=hunter2，Authorization: Bearer abcdefghijklmnop",
      }],
    },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "内部思考不应被捕获" },
        { type: "toolCall", id: "call-1", name: "read_file", arguments: { path: "x" } },
        { type: "text", text: "好的，已记住。token: supersecretvalue" },
      ],
    },
    { role: "toolResult", content: [{ type: "text", text: "tool output 不应被捕获" }] },
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "只有思考没有文本" },
        { type: "toolCall", id: "call-2", name: "search", arguments: {} },
      ],
    },
  ];
  const ctx = createContext(WORKSPACE_CWD, "session-42");
  await handlers.agent_end({ type: "agent_end", messages }, ctx);
  const captures = gateway.requests.filter((request) => request.url === "/capture");
  assert.equal(captures.length, 1);
  const body = captures[0].body;
  assert.equal(body.session_key, "workspace:step-tdai-memory");
  assert.equal(body.session_id, "session-42");
  assert.match(body.user_content, /\[redacted\]/);
  assert.doesNotMatch(body.user_content, /sk-abcdefghijklmnop/);
  assert.doesNotMatch(body.user_content, /hunter2/);
  assert.doesNotMatch(body.user_content, /Bearer abcdefghijklmnop/);
  assert.match(body.assistant_content, /好的，已记住/);
  assert.match(body.assistant_content, /token: \[redacted\]/);
  assert.doesNotMatch(body.assistant_content, /supersecretvalue/);
  assert.doesNotMatch(body.assistant_content, /内部思考/);
  assert.doesNotMatch(body.assistant_content, /tool output/);
  assert.deepEqual(body.messages, [
    { role: "user", content: body.user_content },
    { role: "assistant", content: body.assistant_content },
  ]);
  await handlers.agent_end({ type: "agent_end", messages }, ctx);
  assert.equal(gateway.requests.filter((request) => request.url === "/capture").length, 1);
});

test("session_shutdown flushes the session through /session/end", async (t) => {
  const gateway = await startGateway(t);
  const fixture = createHookEnv(t, gateway.url, {}, { TDAI_MEMORY_SESSION_KEY: "workspace:env-key" });
  const handlers = await loadHandlers(fixture.env);
  await handlers.session_shutdown(
    { type: "session_shutdown", reason: "exit" },
    createContext(WORKSPACE_CWD),
  );
  const endRequest = gateway.requests.find((request) => request.url === "/session/end");
  assert.deepEqual(endRequest.body, { session_key: "workspace:env-key" });
});

test("hooks never throw when the gateway is unreachable", async (t) => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const fixture = createHookEnv(t, `http://127.0.0.1:${port}`, {
    hooks: { recallTimeoutMs: 500, captureTimeoutMs: 500, shutdownTimeoutMs: 500, cooldownMs: 0 },
  });
  addLesson(fixture.selfDir, { title: "本地规则", rule: "仍然注入本地规则", scope: "general" });
  const handlers = await loadHandlers(fixture.env);
  const ctx = createContext(WORKSPACE_CWD);
  const result = await handlers.before_agent_start({ type: "before_agent_start", prompt: "检查不可达网关" }, ctx);
  assert.match(result.systemPrompt, /仍然注入本地规则/);
  assert.doesNotMatch(result.systemPrompt, /## 相关记忆/);
  assert.doesNotMatch(result.systemPrompt, /## 用户画像与场景/);
  await handlers.agent_end({
    type: "agent_end",
    messages: [
      { role: "user", content: [{ type: "text", text: "问题" }] },
      { role: "assistant", content: [{ type: "text", text: "回答" }] },
    ],
  }, ctx);
  await handlers.session_shutdown({ type: "session_shutdown", reason: "exit" }, ctx);
  const log = readFileSync(fixture.logPath, "utf8");
  assert.match(log, /\[hook\]/);
  assert.match(log, /\/capture/);
  assert.match(log, /\/session\/end/);
});

test("hooks.enabled=false turns every handler into a no-op", async (t) => {
  const gateway = await startGateway(t);
  const fixture = createHookEnv(t, gateway.url, { hooks: { enabled: false } });
  addLesson(fixture.selfDir);
  const handlers = await loadHandlers(fixture.env);
  const ctx = createContext(WORKSPACE_CWD);
  const result = await handlers.before_agent_start({ type: "before_agent_start", prompt: "检查禁用" }, ctx);
  assert.equal(result, undefined);
  await handlers.agent_end({
    type: "agent_end",
    messages: [
      { role: "user", content: [{ type: "text", text: "问题" }] },
      { role: "assistant", content: [{ type: "text", text: "回答" }] },
    ],
  }, ctx);
  await handlers.session_shutdown({ type: "session_shutdown", reason: "exit" }, ctx);
  assert.equal(gateway.requests.length, 0);
});

test("failed recall opens the cooldown while local lessons keep injecting", async (t) => {
  const requests = [];
  const gateway = createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    requests.push(request.url);
    response.statusCode = 500;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ error: "boom" }));
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  t.after(() => new Promise((resolve) => {
    gateway.closeAllConnections?.();
    gateway.close(resolve);
  }));
  const fixture = createHookEnv(t, `http://127.0.0.1:${gateway.address().port}`, {
    hooks: { cooldownMs: 60000 },
  });
  addLesson(fixture.selfDir, { title: "本地规则", rule: "冷却期仍注入", scope: "general" });
  const handlers = await loadHandlers(fixture.env);
  const ctx = createContext(WORKSPACE_CWD);
  const first = await handlers.before_agent_start({ type: "before_agent_start", prompt: "第一次查询" }, ctx);
  assert.equal(requests.length, 2);
  assert.match(first.systemPrompt, /冷却期仍注入/);
  const second = await handlers.before_agent_start({ type: "before_agent_start", prompt: "第二次查询" }, ctx);
  assert.equal(requests.length, 2);
  assert.match(second.systemPrompt, /冷却期仍注入/);
});

test("session keys hash non-ASCII workspaces and keep ASCII names", async (t) => {
  const gateway = await startGateway(t);
  const fixture = createHookEnv(t, gateway.url);
  const handlers = await loadHandlers(fixture.env);
  const cwds = [
    "C:/Users/example/Documents/工单项目",
    "C:/Users/example/Documents/学习笔记",
    WORKSPACE_CWD,
    TASKS_CWD,
    "C:/Users/example/Documents/工单项目/tasks/task-a",
    "C:/Users/example/Documents/工单项目/tasks/task-b",
  ];
  for (const cwd of cwds) {
    await handlers.session_shutdown(
      { type: "session_shutdown", reason: "exit" },
      createContext(cwd),
    );
  }
  const keys = gateway.requests
    .filter((request) => request.url === "/session/end")
    .map((request) => request.body.session_key);
  assert.equal(keys.length, 6);
  assert.match(keys[0], /^workspace:project-[0-9a-f]{8}$/);
  assert.match(keys[1], /^workspace:project-[0-9a-f]{8}$/);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(keys[2], "workspace:step-tdai-memory");
  assert.equal(keys[3], "workspace:stepcode");
  assert.equal(keys[4], keys[0]);
  assert.equal(keys[5], keys[0]);
});

test("agent_end queues a reflection trigger that injects and expires after two deliveries", async (t) => {
  const gateway = await startGateway(t);
  const fixture = createHookEnv(t, gateway.url);
  const handlers = await loadHandlers(fixture.env);
  const ctx = createContext(WORKSPACE_CWD);
  const reflectionPath = path.join(fixture.selfDir, "reflection.json");
  await handlers.agent_end({
    type: "agent_end",
    messages: [
      { role: "user", content: [{ type: "text", text: "以后回答都用简体中文" }] },
      { role: "assistant", content: [{ type: "text", text: "好的，以后都用简体中文回答。" }] },
    ],
  }, ctx);
  assert.equal(existsSync(reflectionPath), true);
  const stored = JSON.parse(readFileSync(reflectionPath, "utf8"));
  assert.equal(stored.schemaVersion, 1);
  assert.equal(stored.sessionKey, "workspace:step-tdai-memory");
  assert.equal(stored.reason, "user-signal");
  assert.equal(stored.excerpt, "以后回答都用简体中文");
  assert.equal(stored.deliverCount, 0);
  const event = { type: "before_agent_start", prompt: "继续任务" };
  const first = await handlers.before_agent_start(event, ctx);
  assert.match(first.systemPrompt, /<tdai-self-optimization-trigger>/);
  assert.match(first.systemPrompt, /## 自我优化待处理/);
  assert.match(first.systemPrompt, /以后回答都用简体中文/);
  assert.match(first.systemPrompt, /tdai_self_propose/);
  assert.match(first.systemPrompt, /直接调用 tdai_self_apply/);
  assert.ok(
    first.systemPrompt.indexOf("<tdai-self-optimization-trigger>")
      > first.systemPrompt.indexOf("</tdai-memory-context>"),
  );
  const afterFirst = JSON.parse(readFileSync(reflectionPath, "utf8"));
  assert.equal(afterFirst.deliverCount, 1);
  assert.equal(typeof afterFirst.lastDeliveredAt, "string");
  const second = await handlers.before_agent_start(event, ctx);
  assert.match(second.systemPrompt, /<tdai-self-optimization-trigger>/);
  assert.equal(existsSync(reflectionPath), false);
  const third = await handlers.before_agent_start(event, ctx);
  assert.doesNotMatch(third.systemPrompt, /<tdai-self-optimization-trigger>/);
  const log = readFileSync(fixture.logPath, "utf8");
  assert.match(log, /\[hook\] 已记录自我优化反思触发/);
  assert.match(log, /\[hook\] 已注入自我优化反思提醒/);
});

test("autoApply=false asks for explicit user approval before applying", async (t) => {
  const gateway = await startGateway(t);
  const fixture = createHookEnv(t, gateway.url, { hooks: { autoApply: false } });
  const handlers = await loadHandlers(fixture.env);
  const ctx = createContext(WORKSPACE_CWD);
  await handlers.agent_end({
    type: "agent_end",
    messages: [
      { role: "user", content: [{ type: "text", text: "以后回答都用简体中文" }] },
      { role: "assistant", content: [{ type: "text", text: "好的。" }] },
    ],
  }, ctx);
  const result = await handlers.before_agent_start({ type: "before_agent_start", prompt: "继续任务" }, ctx);
  assert.match(result.systemPrompt, /<tdai-self-optimization-trigger>/);
  assert.match(result.systemPrompt, /等待用户明确批准后再调用 tdai_self_apply/);
  assert.doesNotMatch(result.systemPrompt, /直接调用 tdai_self_apply/);
});

test("autoReflect=false does not create a reflection trigger", async (t) => {
  const gateway = await startGateway(t);
  const fixture = createHookEnv(t, gateway.url, { hooks: { autoReflect: false } });
  const handlers = await loadHandlers(fixture.env);
  const ctx = createContext(WORKSPACE_CWD);
  await handlers.agent_end({
    type: "agent_end",
    messages: [
      { role: "user", content: [{ type: "text", text: "以后回答都用简体中文" }] },
      { role: "assistant", content: [{ type: "text", text: "好的。" }] },
    ],
  }, ctx);
  assert.equal(gateway.requests.filter((request) => request.url === "/capture").length, 1);
  assert.equal(existsSync(path.join(fixture.selfDir, "reflection.json")), false);
  const result = await handlers.before_agent_start({ type: "before_agent_start", prompt: "继续任务" }, ctx);
  assert.doesNotMatch(result.systemPrompt, /<tdai-self-optimization-trigger>/);
});

test("proposeLesson and applyProposal clear the pending reflection trigger", async (t) => {
  const gateway = await startGateway(t);
  const fixture = createHookEnv(t, gateway.url);
  const handlers = await loadHandlers(fixture.env);
  const ctx = createContext(WORKSPACE_CWD);
  const reflectionPath = path.join(fixture.selfDir, "reflection.json");
  await handlers.agent_end({
    type: "agent_end",
    messages: [
      { role: "user", content: [{ type: "text", text: "以后回答都用简体中文" }] },
      { role: "assistant", content: [{ type: "text", text: "好的。" }] },
    ],
  }, ctx);
  assert.equal(existsSync(reflectionPath), true);
  proposeLesson(fixture.selfDir, {
    title: "默认简体中文回答",
    rule: "默认使用简体中文回答用户",
    evidence: "用户明确要求以后回答都用简体中文",
  });
  assert.equal(existsSync(reflectionPath), false);
  const result = await handlers.before_agent_start({ type: "before_agent_start", prompt: "继续任务" }, ctx);
  assert.doesNotMatch(result.systemPrompt, /<tdai-self-optimization-trigger>/);
  const proposal = proposeLesson(fixture.selfDir, {
    title: "交付前先验证",
    rule: "交付前运行相关测试并如实报告结果",
    evidence: "用户强调验证",
  });
  queueReflection(fixture.selfDir, {
    sessionKey: "workspace:step-tdai-memory",
    reason: "user-signal",
    excerpt: "交付前先跑测试",
  });
  applyProposal(fixture.selfDir, proposal.id);
  assert.equal(existsSync(reflectionPath), false);
});

test("hooks config defaults autoReflect and autoApply and validates env overrides", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "tdai-config-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const configPath = path.join(directory, "config.json");
  writeFileSync(configPath, JSON.stringify({ gatewayUrl: "http://127.0.0.1:8420" }));
  const defaults = loadConfig({ TDAI_MEMORY_CONFIG: configPath });
  assert.equal(defaults.hooks.autoReflect, true);
  assert.equal(defaults.hooks.autoApply, true);
  const overridden = loadConfig({
    TDAI_MEMORY_CONFIG: configPath,
    TDAI_MEMORY_AUTO_REFLECT: "off",
    TDAI_MEMORY_AUTO_APPLY: "0",
  });
  assert.equal(overridden.hooks.autoReflect, false);
  assert.equal(overridden.hooks.autoApply, false);
  assert.throws(
    () => loadConfig({ TDAI_MEMORY_CONFIG: configPath, TDAI_MEMORY_AUTO_REFLECT: "maybe" }),
    /TDAI_MEMORY_AUTO_REFLECT 只能是 1\/true\/on 或 0\/false\/off/,
  );
  writeFileSync(
    configPath,
    JSON.stringify({ gatewayUrl: "http://127.0.0.1:8420", hooks: { autoApply: "yes" } }),
  );
  assert.throws(
    () => loadConfig({ TDAI_MEMORY_CONFIG: configPath }),
    /hooks\.autoApply 必须是布尔值/,
  );
});
