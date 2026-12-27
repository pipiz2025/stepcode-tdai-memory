# Windows 安装与配置

## 1. 前置条件

- Node.js `>= 22.16.0`，并且 `node`、`npm` 已在 PATH 中。
- 已安装 vLLM 或 llama.cpp，可提供 OpenAI 兼容的 `/v1/embeddings` 服务。
- 一个 OpenAI 兼容的对话 LLM，用于 L1/L2/L3 记忆蒸馏。
- 腾讯 TencentDB Agent Memory 源码。本文以 `0.3.6` 的 Standalone Gateway 接口为准。

不要把 API Key 写进插件源码或发给 Agent；使用环境变量或用户目录下的私有配置。

## 2. 启动千问嵌入服务

假设本地权重目录为 `D:\models\Qwen3-Embedding-0.6B`：

```powershell
.\scripts\start-embedding-vllm.ps1 -ModelPath "D:\models\Qwen3-Embedding-0.6B"
```

等效命令：

```powershell
vllm serve "D:\models\Qwen3-Embedding-0.6B" `
  --runner pooling `
  --served-model-name qwen3-embedding-0.6b `
  --host 127.0.0.1 `
  --port 8001
```

验证：

```powershell
$body = @{ model = "qwen3-embedding-0.6b"; input = "memory smoke test" } | ConvertTo-Json
$response = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8001/v1/embeddings" `
  -ContentType "application/json" -Body $body
$response.data[0].embedding.Count
```

Qwen3-Embedding-0.6B 应返回 `1024` 维。若使用其他千问嵌入模型，请以模型实际输出维度为准，并同步修改 TDAI 配置。

也可以使用 llama.cpp 启动同一个 GGUF 模型：

```powershell
llama-server.exe `
  -m "D:\models\Qwen3-Embedding-0.6B-Q8_0.gguf" `
  --embedding --alias qwen3-embedding-0.6b `
  --host 127.0.0.1 --port 8001 --ctx-size 512 --parallel 1 --no-warmup --no-webui
```

## 3. 安装 TDAI Standalone Gateway

```powershell
$root = "$env:USERPROFILE\.memory-tencentdb"
New-Item -ItemType Directory -Force -Path $root | Out-Null
git clone https://github.com/Tencent/TencentDB-Agent-Memory.git "$root\TencentDB-Agent-Memory"
Set-Location "$root\TencentDB-Agent-Memory"
git checkout v0.3.6
npm install --omit=dev --legacy-peer-deps --package-lock=false --ignore-scripts
```

复制插件内的 `config/tdai-gateway.example.json` 到：

```text
%USERPROFILE%\.memory-tencentdb\memory-tdai\tdai-gateway.json
```

修改以下字段：

- `llm.baseUrl`：你的 OpenAI 兼容接口，通常以 `/v1` 结尾。
- `llm.model`：用于记忆蒸馏的对话模型名。
- `llm.apiKey`：保留 `${TDAI_LLM_API_KEY}`，不要填真实密钥。
- `embedding.model`：与 vLLM 的 `--served-model-name` 一致。
- `embedding.dimensions`：嵌入向量维度，Qwen3-Embedding-0.6B 为 `1024`。
- `embedding.sendDimensions`：保持 `false`，避免固定维度模型拒绝 `dimensions` 请求字段。

在当前 PowerShell 中设置密钥后启动：

```powershell
$env:TDAI_LLM_API_KEY = "在你的本机填写，不要发到聊天"
.\scripts\start-tdai-gateway.ps1 `
  -RepoPath "$env:USERPROFILE\.memory-tencentdb\TencentDB-Agent-Memory" `
  -ConfigPath "$env:USERPROFILE\.memory-tencentdb\memory-tdai\tdai-gateway.json"
```

另一个终端验证：

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8420/health"
```

期望看到 `status: ok`，且 `stores.embeddingService: true`。

## 4. 配置 StepCode MCP 连接

复制插件内的 `config/stepcode-mcp.example.json` 到：

```text
%USERPROFILE%\.memory-tencentdb\stepcode-mcp.json
```

默认内容即可连接本机 Gateway。若启用了 `TDAI_GATEWAY_API_KEY`，把同一密钥填入此文件的 `apiKey`，或设置环境变量 `TDAI_MEMORY_GATEWAY_API_KEY`。

MCP 服务器按以下优先级读取配置：

1. 环境变量 `TDAI_MEMORY_GATEWAY_URL`、`TDAI_MEMORY_GATEWAY_API_KEY`、`TDAI_MEMORY_TIMEOUT_MS`。
2. `TDAI_MEMORY_CONFIG` 指定的 JSON 文件。
3. `%USERPROFILE%\.memory-tencentdb\stepcode-mcp.json`。

## 5. 自动随 StepCode 启动（推荐）

如果不想每次手动启动服务，复制插件内的 `config/stepcode-mcp.autostart.example.json` 到：

```text
%USERPROFILE%\.memory-tencentdb\stepcode-mcp.json
```

修改以下路径：

- `autoStart.embedding.args` 中的本地模型目录。
- `autoStart.gateway.cwd` 中的 TDAI 源码目录。
- `autoStart.gateway.env.TDAI_GATEWAY_CONFIG` 中的 Gateway 配置文件。

确保 `vllm`、`node` 在 StepCode 进程的 PATH 中，并在启动 StepCode 前设置用户环境变量 `TDAI_LLM_API_KEY`。MCP 服务器会按 `embedding → gateway` 的顺序启动服务，并等待健康检查通过。

已经健康运行的服务会被复用。自动启动不会在关闭 StepCode 时主动停止服务。

### 复用 StepCode 的 step-3.7-flash

把 `autoStart.gateway.command` 改为 `node`，并让 `args` 调用插件内的 `scripts/start-tdai-gateway-stepcode.mjs`。该脚本会通过 `step auth print-bearer-token --provider step` 获取最新 Token，并且兼容 StepCode MCP 的精简环境变量。

`tdai-gateway.json` 使用：

```json
{
  "llm": {
    "baseUrl": "https://api.stepfun.com/step_plan/v1",
    "apiKey": "${TDAI_LLM_API_KEY}",
    "model": "step-3.7-flash",
    "disableThinking": "openai"
  }
}
```

## 6. 导入插件并试用

1. 打开 StepCode：`Plugins → New → Import plugin`。
2. 选择交付的 `tdai-memory-0.5.0.zip`。
3. 在插件管理中确认已安装，并按需启用。
4. 桌面端自动记忆 hook 需要配套的 `stepcode-hook-patch` 补丁。先执行 `node stepcode-hook-patch.mjs ensure --install-dir "D:\software\StepCode"`，再重启 StepCode；未加载 entry 时仍可手动使用 MCP 工具。
5. 新建对话，选择 `tdai-memory` Skill。
6. 发送试用提示：

```text
请记住：我在 StepCode 中偏好简体中文、结论先行，并且不要自动提交 Git。然后告诉我已经记录。
```

期望：Agent 调用 `tdai_capture`，回复已记录。新开会话后再发送：

```text
 recall 一下我在 StepCode 中的偏好。
```

期望：Agent 调用 `tdai_recall` 或 `tdai_search_memories`，返回语言、输出顺序和 Git 提交偏好。
