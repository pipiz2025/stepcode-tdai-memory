export const MAX_LIMIT = 50;

export const tools = [
  {
    name: "tdai_health",
    description: "检查 TDAI Gateway 与向量/嵌入服务状态。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "tdai_recall",
    description: "按当前任务查询并生成可注入 StepCode 上下文的记忆召回结果。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "当前任务或问题的自然语言查询" },
        sessionKey: { type: "string", description: "稳定的会话键，建议使用 workspace:项目名" },
      },
      required: ["query", "sessionKey"],
      additionalProperties: false,
    },
  },
  {
    name: "tdai_capture",
    description: "将一轮用户与助手对话写入 TDAI L0，并触发后台记忆流水线。",
    inputSchema: {
      type: "object",
      properties: {
        userContent: { type: "string", description: "用户消息" },
        assistantContent: { type: "string", description: "助手回复" },
        sessionKey: { type: "string", description: "稳定的会话键" },
        sessionId: { type: "string", description: "可选的宿主会话 ID" },
        messages: { type: "array", description: "可选完整消息列表", items: { type: "object" } },
      },
      required: ["userContent", "assistantContent", "sessionKey"],
      additionalProperties: false,
    },
  },
  {
    name: "tdai_search_memories",
    description: "搜索 TDAI L1 原子记忆，可按类型或场景过滤。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索查询" },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT },
        type: { type: "string", description: "可选记忆类型过滤" },
        scene: { type: "string", description: "可选场景过滤" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "tdai_search_conversations",
    description: "搜索 TDAI L0 原始对话，用于追溯记忆证据。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索查询" },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT },
        sessionKey: { type: "string", description: "可选会话过滤" },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "tdai_session_end",
    description: "结束会话并冲刷待处理的 L1/L2 记忆任务。",
    inputSchema: {
      type: "object",
      properties: { sessionKey: { type: "string", description: "要结束的稳定会话键" } },
      required: ["sessionKey"],
      additionalProperties: false,
    },
  },
  {
    name: "tdai_seed",
    description: "批量导入历史对话到 TDAI 记忆流水线（POST /seed）。",
    inputSchema: {
      type: "object",
      properties: {
        data: {
          type: ["object", "array"],
          description: "种子数据：{ sessions: [...] } 对象或会话数组",
        },
        sessionKey: { type: "string", description: "输入会话缺少会话键时使用的默认会话键" },
        strictRoundRole: { type: "boolean", description: "要求每轮同时包含用户与助手消息" },
        autoFillTimestamps: { type: "boolean", description: "自动补全缺失时间戳（Gateway 默认 true）" },
      },
      required: ["data"],
      additionalProperties: false,
    },
  },
  {
    name: "tdai_self_status",
    description: "查看 TDAI 自我优化规则状态、待审批提案与历史回滚点；不依赖 Gateway 可用。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "tdai_self_propose",
    description: "提出一条待用户审批的自我优化经验规则提案；提案不会立即生效，应用前必须获得用户明确批准。",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "规则标题，最多 120 字符" },
        rule: { type: "string", description: "规则内容，最多 2000 字符" },
        evidence: { type: "string", description: "提出规则的用户纠正、重复错误或偏好证据，最多 2000 字符" },
        scope: { type: "string", description: "可选作用范围，默认 general，最多 120 字符" },
        targetId: { type: "string", description: "可选：要替换的已有规则 ID；提供时提案动作为 replace" },
      },
      required: ["title", "rule", "evidence"],
      additionalProperties: false,
    },
  },
  {
    name: "tdai_self_apply",
    description: "应用一条待审批的自我优化规则提案并生成新版本；调用前必须获得用户明确批准。",
    inputSchema: {
      type: "object",
      properties: {
        proposalId: { type: "string", description: "待审批提案 ID" },
        approvalNote: { type: "string", description: "可选的用户批准说明，最多 500 字符" },
      },
      required: ["proposalId"],
      additionalProperties: false,
    },
  },
  {
    name: "tdai_self_rollback",
    description: "回滚最近一次已应用的自我优化规则变更，恢复到上一个历史版本。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];
