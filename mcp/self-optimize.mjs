import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const SCHEMA_VERSION = 1;
const MAX_LESSONS = 50;
const MAX_PENDING_PROPOSALS = 100;
const MAX_TITLE_CHARS = 120;
const MAX_RULE_CHARS = 2_000;
const MAX_EVIDENCE_CHARS = 2_000;
const MAX_SCOPE_CHARS = 120;
const MAX_APPROVAL_NOTE_CHARS = 500;
const MAX_REFLECTION_EXCERPT_CHARS = 500;
const MAX_REFLECTION_SESSION_KEY_CHARS = 256;
const MAX_REFLECTION_REASON_CHARS = 64;
const MAX_REFLECTION_DELIVERIES = 2;
const REFLECTION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_ID_CHARS = 128;
const MAX_PROMPT_CHARS = 3_000;
const LOCK_STALE_MS = 10_000;
const DEFAULT_SCOPE = "general";
const TRUNCATED_SUFFIX = "…（已截断）";
const LESSONS_FILE = "lessons.json";
const PROPOSALS_FILE = "proposals.json";
const REFLECTION_FILE = "reflection.json";
const HISTORY_DIR = "history";
const LOCK_FILE = "store.lock";
const LOCK_BUSY_MESSAGE = "自我优化存储正被另一个进程写入，请稍后重试";
const NO_HISTORY_MESSAGE = "没有可回滚的历史版本";

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function defaultLessonsState() {
  return { schemaVersion: SCHEMA_VERSION, version: 0, updatedAt: null, lessons: [] };
}

function defaultProposalsState() {
  return { schemaVersion: SCHEMA_VERSION, proposals: [] };
}

function readJsonFile(filePath) {
  let raw;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw new Error(`无法读取自我优化文件 ${filePath}：${error.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`自我优化文件损坏 ${filePath}：${error.message}`);
  }
}

function writeJsonAtomic(filePath, data) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      rmSync(tempPath, { force: true });
    } catch {
      // 清理临时文件失败时保留原始错误。
    }
    throw new Error(`无法写入自我优化文件 ${filePath}：${error.message}`);
  }
}

function assertStringFields(record, keys, label) {
  for (const key of keys) {
    if (typeof record[key] !== "string" || !record[key].trim()) {
      throw new Error(`${label}.${key} 必须是非空字符串`);
    }
  }
}

function assertLessonsStateShape(state, filePath) {
  if (!isPlainObject(state)) throw new Error(`自我优化规则文件形状不正确（${filePath}）：根节点必须是对象`);
  if (state.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`自我优化规则文件形状不正确（${filePath}）：schemaVersion 必须为 ${SCHEMA_VERSION}`);
  }
  if (!Number.isInteger(state.version) || state.version < 0) {
    throw new Error(`自我优化规则文件形状不正确（${filePath}）：version 必须是非负整数`);
  }
  if (state.updatedAt !== null && typeof state.updatedAt !== "string") {
    throw new Error(`自我优化规则文件形状不正确（${filePath}）：updatedAt 必须是字符串或 null`);
  }
  if (!Array.isArray(state.lessons)) throw new Error(`自我优化规则文件形状不正确（${filePath}）：lessons 必须是数组`);
  state.lessons.forEach((lesson, index) => {
    const label = `lessons[${index}]`;
    if (!isPlainObject(lesson)) throw new Error(`${label} 必须是对象`);
    assertStringFields(lesson, ["id", "title", "rule", "evidence", "scope", "createdAt", "updatedAt"], label);
    if (lesson.sourceProposalId !== undefined && typeof lesson.sourceProposalId !== "string") {
      throw new Error(`${label}.sourceProposalId 必须是字符串`);
    }
  });
}

function assertProposalsStateShape(state, filePath) {
  if (!isPlainObject(state)) throw new Error(`自我优化提案文件形状不正确（${filePath}）：根节点必须是对象`);
  if (state.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`自我优化提案文件形状不正确（${filePath}）：schemaVersion 必须为 ${SCHEMA_VERSION}`);
  }
  if (!Array.isArray(state.proposals)) throw new Error(`自我优化提案文件形状不正确（${filePath}）：proposals 必须是数组`);
  state.proposals.forEach((proposal, index) => {
    const label = `proposals[${index}]`;
    if (!isPlainObject(proposal)) throw new Error(`${label} 必须是对象`);
    assertStringFields(proposal, ["id", "title", "rule", "evidence", "scope", "createdAt"], label);
    if (!["add", "replace"].includes(proposal.action)) throw new Error(`${label}.action 必须是 add 或 replace`);
    if (!["pending", "applied"].includes(proposal.status)) throw new Error(`${label}.status 必须是 pending 或 applied`);
    const optionalStrings = ["targetId", "resolvedAt", "approvalNote"];
    for (const key of optionalStrings) {
      if (proposal[key] !== undefined && typeof proposal[key] !== "string") {
        throw new Error(`${label}.${key} 必须是字符串`);
      }
    }
    if (proposal.appliedVersion !== undefined
      && (!Number.isInteger(proposal.appliedVersion) || proposal.appliedVersion < 0)) {
      throw new Error(`${label}.appliedVersion 必须是非负整数`);
    }
  });
}

function loadProposalsState(storeDir) {
  const filePath = path.join(storeDir, PROPOSALS_FILE);
  const state = readJsonFile(filePath);
  if (state === undefined) return defaultProposalsState();
  assertProposalsStateShape(state, filePath);
  return state;
}

export function resolveSelfDir(env = process.env) {
  return env.TDAI_MEMORY_SELF_DIR?.trim() || path.join(homedir(), ".memory-tencentdb", "self-optimization");
}

export function loadLessonsState(storeDir) {
  const filePath = path.join(storeDir, LESSONS_FILE);
  const state = readJsonFile(filePath);
  if (state === undefined) return defaultLessonsState();
  assertLessonsStateShape(state, filePath);
  return state;
}

export function renderLessonsPrompt(state) {
  if (!state || !Array.isArray(state.lessons) || state.lessons.length === 0) return "";
  const lines = [`## 自我优化规则（v${state.version}）`];
  for (const lesson of state.lessons) lines.push(`- [${lesson.scope}] ${lesson.title}：${lesson.rule}`);
  const text = lines.join("\n");
  if (text.length <= MAX_PROMPT_CHARS) return text;
  return `${text.slice(0, MAX_PROMPT_CHARS - TRUNCATED_SUFFIX.length)}${TRUNCATED_SUFFIX}`;
}

function listHistoryFiles(storeDir) {
  const historyDir = path.join(storeDir, HISTORY_DIR);
  let entries;
  try {
    entries = readdirSync(historyDir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Error(`无法读取自我优化历史目录 ${historyDir}：${error.message}`);
  }
  return entries
    .map((name) => {
      const match = /^v(\d+)\.json$/.exec(name);
      return match ? { name, version: Number(match[1]), filePath: path.join(historyDir, name) } : undefined;
    })
    .filter(Boolean)
    .sort((left, right) => right.version - left.version);
}

export function getSelfStatus(storeDir) {
  const lessonsState = loadLessonsState(storeDir);
  const proposalsState = loadProposalsState(storeDir);
  return {
    version: lessonsState.version,
    updatedAt: lessonsState.updatedAt,
    lessons: lessonsState.lessons,
    pendingProposals: proposalsState.proposals.filter((proposal) => proposal.status === "pending"),
    pendingReflection: Boolean(getReflectionReminder(storeDir)),
    historyCount: listHistoryFiles(storeDir).length,
    storeDir,
  };
}

function removeStaleLock(lockPath) {
  try {
    const stats = statSync(lockPath);
    if (Date.now() - stats.mtimeMs <= LOCK_STALE_MS) return false;
    unlinkSync(lockPath);
    return true;
  } catch (error) {
    return error.code === "ENOENT";
  }
}

function acquireLock(lockPath) {
  const payload = `${process.pid} ${new Date().toISOString()}\n`;
  try {
    writeFileSync(lockPath, payload, { flag: "wx" });
    return;
  } catch (error) {
    if (error.code !== "EEXIST") throw new Error(`无法创建自我优化存储锁 ${lockPath}：${error.message}`);
  }
  if (!removeStaleLock(lockPath)) throw new Error(LOCK_BUSY_MESSAGE);
  try {
    writeFileSync(lockPath, payload, { flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(LOCK_BUSY_MESSAGE);
    throw new Error(`无法创建自我优化存储锁 ${lockPath}：${error.message}`);
  }
}

function withStoreLock(storeDir, action) {
  mkdirSync(storeDir, { recursive: true });
  const lockPath = path.join(storeDir, LOCK_FILE);
  acquireLock(lockPath);
  try {
    return action();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // 锁文件已被清理时忽略。
    }
  }
}

function normalizeRequiredText(value, name, maxChars) {
  if (typeof value !== "string") throw new Error(`${name} 必须是非空字符串`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${name} 必须是非空字符串`);
  if (trimmed.length > maxChars) throw new Error(`${name} 超过 ${maxChars} 字符上限`);
  return trimmed;
}

function normalizeOptionalText(value, name, maxChars) {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${name} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxChars) throw new Error(`${name} 超过 ${maxChars} 字符上限`);
  return trimmed;
}

function parseReflectionTrigger(raw) {
  if (!isPlainObject(raw)) return undefined;
  if (raw.schemaVersion !== SCHEMA_VERSION) return undefined;
  if (typeof raw.createdAt !== "string" || !raw.createdAt.trim()) return undefined;
  if (typeof raw.sessionKey !== "string" || !raw.sessionKey.trim()) return undefined;
  if (typeof raw.reason !== "string" || !raw.reason.trim()) return undefined;
  if (typeof raw.excerpt !== "string" || !raw.excerpt.trim()) return undefined;
  if (!Number.isInteger(raw.deliverCount) || raw.deliverCount < 0) return undefined;
  if (raw.lastDeliveredAt !== undefined && typeof raw.lastDeliveredAt !== "string") return undefined;
  return raw;
}

function readReflectionTrigger(storeDir) {
  try {
    return parseReflectionTrigger(readJsonFile(path.join(storeDir, REFLECTION_FILE)));
  } catch {
    return undefined;
  }
}

function removeReflectionFile(filePath) {
  try {
    unlinkSync(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function clearReflectionReminder(storeDir) {
  removeReflectionFile(path.join(storeDir, REFLECTION_FILE));
}

export function queueReflection(storeDir, { sessionKey, reason, excerpt } = {}) {
  const normalizedSessionKey = normalizeRequiredText(sessionKey, "sessionKey", MAX_REFLECTION_SESSION_KEY_CHARS);
  const normalizedReason = normalizeRequiredText(reason, "reason", MAX_REFLECTION_REASON_CHARS);
  const normalizedExcerpt = normalizeRequiredText(excerpt, "excerpt", MAX_REFLECTION_EXCERPT_CHARS);
  return withStoreLock(storeDir, () => {
    const trigger = {
      schemaVersion: SCHEMA_VERSION,
      createdAt: new Date().toISOString(),
      sessionKey: normalizedSessionKey,
      reason: normalizedReason,
      excerpt: normalizedExcerpt,
      deliverCount: 0,
    };
    writeJsonAtomic(path.join(storeDir, REFLECTION_FILE), trigger);
    return trigger;
  });
}

export function getReflectionReminder(storeDir) {
  const trigger = readReflectionTrigger(storeDir);
  if (!trigger) return undefined;
  const createdMs = Date.parse(trigger.createdAt);
  if (!Number.isFinite(createdMs) || Date.now() - createdMs > REFLECTION_TTL_MS) return undefined;
  if (trigger.deliverCount >= MAX_REFLECTION_DELIVERIES) return undefined;
  return trigger;
}

export function markReflectionDelivered(storeDir) {
  return withStoreLock(storeDir, () => {
    const filePath = path.join(storeDir, REFLECTION_FILE);
    const trigger = readReflectionTrigger(storeDir);
    if (!trigger) return 0;
    const nextCount = trigger.deliverCount + 1;
    if (nextCount >= MAX_REFLECTION_DELIVERIES) {
      removeReflectionFile(filePath);
      return nextCount;
    }
    writeJsonAtomic(filePath, {
      ...trigger,
      deliverCount: nextCount,
      lastDeliveredAt: new Date().toISOString(),
    });
    return nextCount;
  });
}

function createId(prefix, existingIds) {
  for (;;) {
    const id = `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    if (!existingIds.has(id)) return id;
  }
}

function findDuplicateLesson(lessons, candidate) {
  const titleKey = candidate.title.trim().toLowerCase();
  const ruleKey = candidate.rule.trim();
  return lessons.find((lesson) => lesson.title.trim().toLowerCase() === titleKey
    || lesson.rule.trim() === ruleKey);
}

export function proposeLesson(storeDir, { title, rule, evidence, scope, targetId } = {}) {
  const normalizedTitle = normalizeRequiredText(title, "title", MAX_TITLE_CHARS);
  const normalizedRule = normalizeRequiredText(rule, "rule", MAX_RULE_CHARS);
  const normalizedEvidence = normalizeRequiredText(evidence, "evidence", MAX_EVIDENCE_CHARS);
  const normalizedScope = normalizeOptionalText(scope, "scope", MAX_SCOPE_CHARS) ?? DEFAULT_SCOPE;
  const normalizedTargetId = normalizeOptionalText(targetId, "targetId", MAX_ID_CHARS);
  return withStoreLock(storeDir, () => {
    const lessonsState = loadLessonsState(storeDir);
    const proposalsState = loadProposalsState(storeDir);
    const action = normalizedTargetId ? "replace" : "add";
    if (action === "replace" && !lessonsState.lessons.some((lesson) => lesson.id === normalizedTargetId)) {
      throw new Error(`未找到要替换的规则：${normalizedTargetId}`);
    }
    if (action === "add") {
      const duplicate = findDuplicateLesson(lessonsState.lessons, { title: normalizedTitle, rule: normalizedRule });
      if (duplicate) {
        throw new Error(`已存在同名或相同规则的规则（${duplicate.id}），如需修改请提供 targetId 替换`);
      }
    }
    const existing = proposalsState.proposals.find((proposal) => proposal.status === "pending"
      && proposal.action === action
      && (proposal.targetId ?? "") === (normalizedTargetId ?? "")
      && proposal.title === normalizedTitle
      && proposal.rule === normalizedRule
      && proposal.evidence === normalizedEvidence
      && proposal.scope === normalizedScope);
    if (existing) {
      clearReflectionReminder(storeDir);
      return existing;
    }
    const pendingCount = proposalsState.proposals.filter((proposal) => proposal.status === "pending").length;
    if (pendingCount >= MAX_PENDING_PROPOSALS) {
      throw new Error(`待审批提案已达上限（${MAX_PENDING_PROPOSALS}），请先处理已有提案`);
    }
    const proposal = {
      id: createId("P", new Set(proposalsState.proposals.map((item) => item.id))),
      action,
      title: normalizedTitle,
      rule: normalizedRule,
      evidence: normalizedEvidence,
      scope: normalizedScope,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    if (normalizedTargetId) proposal.targetId = normalizedTargetId;
    proposalsState.proposals.push(proposal);
    writeJsonAtomic(path.join(storeDir, PROPOSALS_FILE), proposalsState);
    clearReflectionReminder(storeDir);
    return proposal;
  });
}

function buildLessonUpdate(lessonsState, proposal, now) {
  if (proposal.action === "add") {
    if (lessonsState.lessons.length >= MAX_LESSONS) {
      throw new Error(`规则数量已达上限（${MAX_LESSONS}），请先回滚或替换已有规则`);
    }
    const duplicate = findDuplicateLesson(lessonsState.lessons, proposal);
    if (duplicate) {
      throw new Error(`已存在同名或相同规则的规则（${duplicate.id}），请改用 targetId 替换`);
    }
    const lesson = {
      id: createId("L", new Set(lessonsState.lessons.map((item) => item.id))),
      title: proposal.title,
      rule: proposal.rule,
      evidence: proposal.evidence,
      scope: proposal.scope,
      createdAt: now,
      updatedAt: now,
      sourceProposalId: proposal.id,
    };
    return { lesson, lessons: [...lessonsState.lessons, lesson] };
  }
  const targetIndex = lessonsState.lessons.findIndex((item) => item.id === proposal.targetId);
  if (targetIndex === -1) throw new Error(`未找到要替换的规则：${proposal.targetId}`);
  const lesson = {
    ...lessonsState.lessons[targetIndex],
    title: proposal.title,
    rule: proposal.rule,
    evidence: proposal.evidence,
    scope: proposal.scope,
    updatedAt: now,
  };
  return {
    lesson,
    lessons: lessonsState.lessons.map((item, index) => (index === targetIndex ? lesson : item)),
  };
}

export function applyProposal(storeDir, proposalId, approvalNote) {
  const normalizedProposalId = normalizeRequiredText(proposalId, "proposalId", MAX_ID_CHARS);
  const normalizedApprovalNote = normalizeOptionalText(approvalNote, "approvalNote", MAX_APPROVAL_NOTE_CHARS);
  return withStoreLock(storeDir, () => {
    const lessonsState = loadLessonsState(storeDir);
    const proposalsState = loadProposalsState(storeDir);
    const proposalIndex = proposalsState.proposals.findIndex((proposal) => proposal.id === normalizedProposalId);
    if (proposalIndex === -1) throw new Error(`未找到提案：${normalizedProposalId}`);
    const proposal = proposalsState.proposals[proposalIndex];
    if (proposal.status !== "pending") throw new Error(`提案 ${normalizedProposalId} 已处理，不能重复应用`);
    const now = new Date().toISOString();
    const { lesson, lessons } = buildLessonUpdate(lessonsState, proposal, now);
    writeJsonAtomic(path.join(storeDir, HISTORY_DIR, `v${lessonsState.version}.json`), lessonsState);
    const nextVersion = lessonsState.version + 1;
    writeJsonAtomic(path.join(storeDir, LESSONS_FILE), {
      schemaVersion: SCHEMA_VERSION,
      version: nextVersion,
      updatedAt: now,
      lessons,
    });
    proposalsState.proposals[proposalIndex] = {
      ...proposal,
      status: "applied",
      resolvedAt: now,
      appliedVersion: nextVersion,
    };
    if (normalizedApprovalNote) proposalsState.proposals[proposalIndex].approvalNote = normalizedApprovalNote;
    writeJsonAtomic(path.join(storeDir, PROPOSALS_FILE), proposalsState);
    clearReflectionReminder(storeDir);
    return { version: nextVersion, lesson, proposalId: proposal.id };
  });
}

export function rollbackLast(storeDir) {
  return withStoreLock(storeDir, () => {
    const lessonsState = loadLessonsState(storeDir);
    const historyFiles = listHistoryFiles(storeDir);
    if (historyFiles.length === 0) throw new Error(NO_HISTORY_MESSAGE);
    const latest = historyFiles[0];
    const snapshot = readJsonFile(latest.filePath);
    if (snapshot === undefined) throw new Error(NO_HISTORY_MESSAGE);
    assertLessonsStateShape(snapshot, latest.filePath);
    const nextVersion = lessonsState.version + 1;
    writeJsonAtomic(path.join(storeDir, LESSONS_FILE), {
      schemaVersion: SCHEMA_VERSION,
      version: nextVersion,
      updatedAt: new Date().toISOString(),
      lessons: snapshot.lessons,
    });
    unlinkSync(latest.filePath);
    return { version: nextVersion, restoredFrom: snapshot.version, lessons: snapshot.lessons.length };
  });
}
