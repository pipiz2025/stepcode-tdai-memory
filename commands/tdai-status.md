---
description: 检查 TDAI Gateway 与向量/嵌入服务状态
argument-hint: "[可选说明]"
---

检查 TDAI Memory 服务状态。用户附加说明：

```text
$ARGUMENTS
```

步骤：

1. 调用 MCP 工具 `tdai_health`。
2. 汇报 Gateway、向量存储和嵌入服务是否正常，并列出关键状态字段。
3. 如果检查失败，提示确认 TDAI Gateway 与嵌入服务已启动，默认 Gateway 地址为 `http://127.0.0.1:8420`。
