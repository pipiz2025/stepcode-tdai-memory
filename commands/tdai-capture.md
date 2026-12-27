---
description: 把本轮对话中值得长期保留的信息写入 TDAI 记忆
argument-hint: "[要记录的内容]"
---

把下面内容作为本轮值得长期保留的信息写入 TDAI：

```text
$ARGUMENTS
```

步骤：

1. 若提供了内容，把该内容作为 `userContent`，并用一句忠实摘要作为 `assistantContent`；若内容为空，从当前对话中提炼用户消息与助手回复，去掉寒暄、密钥和敏感信息。
2. 生成稳定的 `sessionKey`，格式为 `workspace:<当前工作区目录名>`；同一工作区保持一致。
3. 调用 MCP 工具 `tdai_capture`，传入 `userContent`、`assistantContent` 和 `sessionKey`。
4. 向用户简要说明已记录的记忆类型；如果调用失败，明确说明本次记忆写入未执行，不要假装已记住。
