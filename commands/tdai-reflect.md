---
description: 回顾会话与历史记忆，提出待用户明确批准的自我优化规则
argument-hint: "[可选主题或范围]"
---

回顾并沉淀可复用的经验规则。自动模式下 hook 也会在检测到用户纠正/偏好信号时自动触发反思提醒；本命令用于主动深度整理。用户附加说明：

```text
$ARGUMENTS
```

步骤：

1. 调用 MCP 工具 `tdai_self_status`，查看当前生效的自我优化规则、版本号和待审批提案。
2. 调用 `tdai_search_memories` 与 `tdai_search_conversations`，搜索用户纠正、重复出现的错误和明确偏好，收集可作为规则依据的证据。
3. 基于证据提出 1–3 条具体、可执行的规则，逐条调用 `tdai_self_propose`（传入 `title`、`rule`、`evidence`，可选 `scope`；若要修改已有规则则传 `targetId`）。证据和规则中不得包含密钥、令牌、密码或敏感个人信息。
4. 把提案 ID、标题、规则内容和证据展示给用户，等待用户明确批准；未获批准前不得调用 `tdai_self_apply`。
5. 用户明确批准后，调用 `tdai_self_apply`（可附带 `approvalNote`），并向用户说明新的规则版本号。
6. 如果用户反馈要撤销最近一次规则变更，调用 `tdai_self_rollback` 并说明恢复后的版本。
7. 最后向用户说明：这些规则会在后续轮次的 `before_agent_start` hook 中自动注入。
