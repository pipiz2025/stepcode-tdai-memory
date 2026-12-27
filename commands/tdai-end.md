---
description: 结束当前长期任务会话并冲刷 TDAI 待处理记忆
argument-hint: "[可选 sessionKey]"
---

结束当前长期任务会话并冲刷 TDAI 待处理记忆。

会话键：

```text
$ARGUMENTS
```

步骤：

1. 若上面的会话键为空，使用稳定的默认会话键 `workspace:<当前工作区目录名>`；否则使用用户给出的会话键。
2. 调用 MCP 工具 `tdai_session_end`，传入 `sessionKey`。
3. 简要汇报冲刷结果；如果调用失败，明确说明本次操作未执行。
