# StepCode TDAI Memory 插件

把腾讯开源 **TencentDB Agent Memory（TDAI Memory）** 接入 StepCode 桌面端。插件通过 stdio MCP 暴露记忆工具，通过 `entry/index.mjs` 提供自动记忆 hooks，并用本地自我优化规则让 Agent 在后续轮次自动吸收用户偏好和纠正。

- 插件 ID：`tdai-memory`
- 当前版本：`0.5.0`
- 对照 TDAI 版本：`0.3.6`
- 测试环境：Windows 10/11、Node.js `22.19.0`、StepCode 桌面端 `1.1.2`
- 开源协议：MIT
- 配套项目：[stepcode-hook-patch](https://github.com/pipiz2025/stepcode-hook-patch)（桌面端自动 hooks 需要）

> 本项目使用 MIT License，欢迎提交 Issue 和 Pull Request。

## 功能特性

- **自动召回**：每轮对话开始时调用 TDAI Gateway 的 `/recall` 与 `/search/memories`，把用户画像、相关记忆和自我优化规则注入当前轮次的 `systemPrompt`。
- **自动捕获**：每轮回复结束后提取最后一轮用户与助手文本，脱敏后写入 TDAI L0，并触发后台 L1/L2/L3 记忆蒸馏。
- **自动反思与自我优化**：检测到用户纠正或偏好信号时生成反思触发，下一轮自动要求 Agent 搜索证据、提出规则并应用；规则支持版本历史和回滚。
- **11 个 MCP 工具**：健康检查、召回、捕获、L0/L1 搜索、会话结束、批量导入、自我优化状态/提案/应用/回滚。
- **5 个命令模板**：`/tdai-recall`、`/tdai-capture`、`/tdai-end`、`/tdai-status`、`/tdai-reflect`。
- **本地嵌入模型**：支持通过 vLLM 或 llama.cpp 提供 OpenAI 兼容的 `/v1/embeddings`，默认适配千问 0.6B 嵌入模型。
- **复用 StepCode 聊天模型**：可选通过 `step auth print-bearer-token` 动态获取 StepCode 的模型 Token，不需要把密钥写入配置文件。
- **自动启动与守护**：MCP 服务器可按配置自动拉起嵌入服务和 TDAI Gateway，并定时检查健康状态。

## 架构

```text
StepCode Desktop
  ├─ entry hooks（entry/index.mjs）
  │    ├─ before_agent_start：自动召回 + 注入自我优化规则 + 注入反思提醒
  │    ├─ agent_end：脱敏后自动捕获最后一轮对话 + 记录反思触发
  │    └─ session_shutdown：短超时冲刷会话
  ├─ tdai-memory Skill + commands/
  ├─ 自我优化存储（%USERPROFILE%\.memory-tencentdb\self-optimization\）
  │    ├─ lessons.json / proposals.json / reflection.json
  │    └─ history/v<version>.json
  └─ tdai MCP server（mcp/server.mjs）
       ├─ mcp/gateway.mjs → HTTP → TDAI Standalone Gateway :8420
       │    ├─ SQLite + sqlite-vec
       │    ├─ BM25 + Embedding 混合召回
       │    └─ OpenAI 兼容 LLM（L1/L2/L3 蒸馏）
       └─ mcp/self-optimize.mjs（本地读写，不依赖 Gateway）

本地嵌入服务 :8001/v1/embeddings（vLLM 或 llama.cpp）
```

已打补丁的 StepCode 桌面端会读取 `step.plugin.json` 中的 `entry` 并加载 ESM 扩展。没有加载 entry 时，插件仍可通过 MCP 工具、Skill 和命令模板手动使用，但不会自动召回、自动捕获和自动触发自我优化。

## 环境要求

| 组件 | 要求 |
| --- | --- |
| 操作系统 | Windows 10/11；其他系统未测试 |
| Node.js | `>= 22.16.0`，`node` 和 `npm` 在 PATH 中 |
| StepCode Desktop | 已验证 `1.1.2`；自动 hooks 需要配套 hook 补丁 |
| TDAI Gateway | TencentDB Agent Memory `v0.3.6` |
| 嵌入服务 | 本地千问 `Qwen3-Embedding-0.6B`（1024 维），或任意兼容 OpenAI `/v1/embeddings` 的模型 |
| 记忆蒸馏 LLM | 任意 OpenAI 兼容的对话模型接口，或复用 StepCode 模型 |
| Python 3 | 可选，仅用于静态校验和构建插件 ZIP |

不要把真实 API Key 写进仓库、插件源码或聊天记录。使用环境变量或本机私有配置文件。

## 安装步骤

以下步骤以 Windows PowerShell 为例。示例路径 `D:\software\StepCode`、`D:\models\Qwen3-Embedding-0.6B` 请按你的实际路径替换。

### 1. 获取插件代码

克隆仓库：

```powershell
git clone https://github.com/pipiz2025/stepcode-tdai-memory.git
Set-Location stepcode-tdai-memory
```

也可以从仓库的 **Releases** 页面下载 `tdai-memory-0.5.0.zip` 直接安装插件。

### 2. 安装 TDAI Gateway

```powershell
$root = "$env:USERPROFILE\.memory-tencentdb"
New-Item -ItemType Directory -Force -Path "$root\memory-tdai" | Out-Null

git clone https://github.com/Tencent/TencentDB-Agent-Memory.git "$root\TencentDB-Agent-Memory"
Set-Location "$root\TencentDB-Agent-Memory"
git checkout v0.3.6
npm install --omit=dev --legacy-peer-deps --package-lock=false --ignore-scripts
```

说明：TencentDB Agent Memory 主分支结构和 `v0.3.6` 不同，必须切到 `v0.3.6`。

### 3. 启动本地嵌入服务

二选一。以下命令以千问 `Qwen3-Embedding-0.6B` 为例，模型实际路径按你的机器修改。

**方式 A：vLLM**

需要先激活包含 vLLM 的 Python 环境，并让 `vllm` 在 PATH 中：

```powershell
Set-Location <插件仓库目录>
.\scripts\start-embedding-vllm.ps1 -ModelPath "D:\models\Qwen3-Embedding-0.6B"
```

**方式 B：llama.cpp**

下载 llama.cpp 的 `llama-server.exe` 和 GGUF 模型文件，然后启动：

```powershell
llama-server.exe `
  -m "D:\models\Qwen3-Embedding-0.6B-Q8_0.gguf" `
  --embedding `
  --alias qwen3-embedding-0.6b `
  --host 127.0.0.1 `
  --port 8001 `
  --ctx-size 512 `
  --parallel 1 `
  --no-warmup `
  --no-webui
```

**验证嵌入服务**

```powershell
$body = @{ model = "qwen3-embedding-0.6b"; input = "memory smoke test" } | ConvertTo-Json
$response = Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8001/v1/embeddings" `
  -ContentType "application/json" -Body $body
$response.data[0].embedding.Count
```

期望输出 `1024`。如果使用其他嵌入模型，以模型实际输出维度为准，并同步修改 TDAI 配置中的 `dimensions`。

### 4. 配置 TDAI Gateway

复制示例配置：

```powershell
Set-Location <插件仓库目录>
Copy-Item .\config\tdai-gateway.example.json "$env:USERPROFILE\.memory-tencentdb\memory-tdai\tdai-gateway.json"
```

编辑 `%USERPROFILE%\.memory-tencentdb\memory-tdai\tdai-gateway.json`，至少确认这些字段：

- `server.host`：`127.0.0.1`
- `server.port`：`8420`
- `data.baseDir`：`~/.memory-tencentdb/memory-tdai`
- `llm.baseUrl`：你的 OpenAI 兼容接口地址，通常以 `/v1` 结尾
- `llm.model`：用于记忆蒸馏的模型名
- `llm.apiKey`：保持 `${TDAI_LLM_API_KEY}`，不要把真实密钥写进文件
- `memory.embedding.baseUrl`：`http://127.0.0.1:8001/v1`
- `memory.embedding.model`：与嵌入服务的 `--alias` 或 `--served-model-name` 一致
- `memory.embedding.dimensions`：`1024`（千问 0.6B）
- `memory.embedding.sendDimensions`：`false`

设置本机环境变量 `TDAI_LLM_API_KEY`。只在当前 PowerShell 会话设置：

```powershell
$env:TDAI_LLM_API_KEY = "<你的 LLM API Key>"
```

让 StepCode 启动时能读到，请写入用户环境变量：

```powershell
[Environment]::SetEnvironmentVariable("TDAI_LLM_API_KEY", "<你的 LLM API Key>", "User")
```

手动启动 Gateway：

```powershell
Set-Location <插件仓库目录>
.\scripts\start-tdai-gateway.ps1 `
  -RepoPath "$env:USERPROFILE\.memory-tencentdb\TencentDB-Agent-Memory" `
  -ConfigPath "$env:USERPROFILE\.memory-tencentdb\memory-tdai\tdai-gateway.json"
```

另一个 PowerShell 窗口验证：

```powershell
Invoke-RestMethod -Uri "http://127.0.0.1:8420/health"
```

期望看到 `status: ok`，并且 `stores.vectorStore` 和 `stores.embeddingService` 为 `true`。

#### 可选：复用 StepCode 的聊天模型

如果不想单独准备蒸馏模型 API Key，可以让 Gateway 复用 StepCode 的 `step-3.7-flash`。把 Gateway 启动命令改为：

```powershell
node .\scripts\start-tdai-gateway-stepcode.mjs `
  --repo-path "$env:USERPROFILE\.memory-tencentdb\TencentDB-Agent-Memory" `
  --config-path "$env:USERPROFILE\.memory-tencentdb\memory-tdai\tdai-gateway.json"
```

脚本会调用 `step auth print-bearer-token --provider step --min-expiry 1h` 获取最新 Token，再以 `TDAI_LLM_API_KEY` 传给 Gateway。需要 `step` CLI 在 PATH 中，并且当前已登录 StepCode。

对应的 `tdai-gateway.json` LLM 配置示例：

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

### 5. 配置 StepCode MCP 连接

复制示例配置：

```powershell
# 手动启动服务时使用最小配置
Copy-Item .\config\stepcode-mcp.example.json "$env:USERPROFILE\.memory-tencentdb\stepcode-mcp.json"

# 或推荐：让 MCP 服务器随 StepCode 自动拉起嵌入服务和 Gateway
Copy-Item .\config\stepcode-mcp.autostart.example.json "$env:USERPROFILE\.memory-tencentdb\stepcode-mcp.json"
```

最小配置示例：

```json
{
  "gatewayUrl": "http://127.0.0.1:8420",
  "apiKey": "",
  "timeoutMs": 30000,
  "hooks": {
    "enabled": true,
    "sessionKey": "",
    "autoReflect": true,
    "autoApply": true,
    "recallTimeoutMs": 5000,
    "captureTimeoutMs": 4000,
    "shutdownTimeoutMs": 2000,
    "cooldownMs": 30000
  }
}
```

如果使用 `autoStart`，请把示例文件中的 `embedding` 与 `gateway` 路径改成你的绝对路径。使用 `start-tdai-gateway-stepcode.mjs` 时，脚本路径通常位于：

```text
%USERPROFILE%\.stepcode\plugins\tdai-memory\scripts\start-tdai-gateway-stepcode.mjs
```

`hooks` 配置项说明：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 关闭后所有自动 hook 不执行 |
| `sessionKey` | `""` | 为空时按工作区自动推导会话键 |
| `autoReflect` | `true` | 检测到用户纠正或偏好信号后自动生成反思触发 |
| `autoApply` | `true` | 反思提醒中允许 Agent 直接 `tdai_self_apply`；设为 `false` 则只提案并等待用户批准 |
| `recallTimeoutMs` | `5000` | `/recall` 与 `/search/memories` 的超时，范围 500 到 60000 |
| `captureTimeoutMs` | `4000` | `/capture` 的超时，范围 500 到 60000 |
| `shutdownTimeoutMs` | `2000` | `/session/end` 的超时，范围 500 到 60000 |
| `cooldownMs` | `30000` | Gateway 失败后的冷却时间，范围 0 到 600000 |

可用环境变量覆盖：

- `TDAI_MEMORY_GATEWAY_URL`
- `TDAI_MEMORY_GATEWAY_API_KEY`、`TDAI_GATEWAY_API_KEY`
- `TDAI_MEMORY_TIMEOUT_MS`
- `TDAI_MEMORY_CONFIG`
- `TDAI_MEMORY_HOOKS_ENABLED`（`1/true/on` 或 `0/false/off`）
- `TDAI_MEMORY_AUTO_REFLECT`
- `TDAI_MEMORY_AUTO_APPLY`
- `TDAI_MEMORY_SESSION_KEY`
- `TDAI_MEMORY_SELF_DIR`
- `TDAI_MEMORY_LOG_FILE`

### 6. 安装插件到 StepCode

**方式 A：导入 ZIP（推荐）**

1. 从本仓库 Releases 页面下载 `tdai-memory-0.5.0.zip`。
2. 打开 StepCode，进入 **Plugins → New → Import plugin**。
3. 选择 ZIP 文件，确认插件 `tdai-memory` 已安装并启用。
4. 重启 StepCode。

**方式 B：从源码构建 ZIP**

需要 Python 3：

```powershell
Set-Location <插件仓库目录>
py -3 scripts/package-plugin.py
```

脚本会在仓库上一级目录生成 `tdai-memory-0.5.0.zip`。然后用上面的方式导入。

**方式 C：直接复制到插件目录**

```powershell
$pluginDir = "$env:USERPROFILE\.stepcode\plugins\tdai-memory"
New-Item -ItemType Directory -Force -Path $pluginDir | Out-Null
Copy-Item -Path (Join-Path <插件仓库目录> "*") -Destination $pluginDir -Recurse -Force
```

重启 StepCode 后在插件管理中确认 `tdai-memory` 已启用。

### 7. 启用桌面端自动 hooks（可选但推荐）

StepCode 官方桌面端默认不会加载插件 manifest 里的 `entry`。自动召回、自动捕获和自动自我优化需要配套的 hook 补丁项目：

```powershell
git clone https://github.com/pipiz2025/stepcode-hook-patch.git
Set-Location stepcode-hook-patch
```

先只读检查：

```powershell
node .\stepcode-hook-patch.mjs check --install-dir "D:\software\StepCode"
```

在启动 StepCode 前应用补丁：

```powershell
node .\stepcode-hook-patch.mjs ensure --install-dir "D:\software\StepCode"
```

说明：

- 脚本只依赖 Node.js 22 标准库，不修改 `server.js` 和状态目录之外的文件。
- `ensure` 会先校验版本和哈希，已应用时直接跳过，未知版本会尝试自动发现锚点并在临时副本执行 `node --check`，通过后才写入。
- 失败时会安全跳过，退出码 `8`，目标文件保持不变，并生成 `upgrade-report.json`。
- 状态与备份位于 `%USERPROFILE%\.stepcode\patch-backups\stepcode-hooks\`。
- 回滚命令：`node .\stepcode-hook-patch.mjs rollback --install-dir "D:\software\StepCode"`。
- 修改的是 StepCode 安装目录下的 `resources/server/node_modules/@step-harness/web/dist/server.js`。官方升级可能覆盖补丁，升级后重新执行 `ensure`。详情见 hook 补丁仓库的 README。

重启 StepCode 后，查看日志确认 hook 已加载：

```powershell
Get-Content "$env:USERPROFILE\.memory-tencentdb\tdai-memory.log" -Tail 20
```

看到 `[hook] 已注册 before_agent_start / agent_end / session_shutdown` 表示加载成功。

### 8. 验证安装

先运行只读冒烟测试：

```powershell
Set-Location <插件仓库目录>
.\scripts\smoke-test.ps1
```

它会检查嵌入维度、Gateway 健康和一次只读记忆搜索，不会写入测试对话。

然后在 StepCode 新建对话，选择 `tdai-memory` Skill，发送：

```text
请检查 TDAI Memory 服务状态。
```

期望 Agent 调用 `tdai_health` 并返回 `status: ok`。

再试一条自我优化流程：

```text
以后回答都用简体中文
```

期望下一轮开始前，日志出现：

```text
[hook] 已记录自我优化反思触发
[hook] 已注入自我优化反思提醒
```

随后 Agent 会调用 `tdai_search_memories`、`tdai_self_propose` 和 `tdai_self_apply`，并用 `tdai_self_status` 可以看到新规则。

## 使用说明

### MCP 工具

| 工具 | 作用 |
| --- | --- |
| `tdai_health` | 检查 Gateway、向量存储和嵌入服务 |
| `tdai_recall` | 按当前任务召回可注入上下文的记忆 |
| `tdai_capture` | 把一轮对话写入 TDAI L0 并触发后台流水线 |
| `tdai_search_memories` | 搜索 L1 原子记忆 |
| `tdai_search_conversations` | 搜索 L0 原始对话，追溯证据 |
| `tdai_session_end` | 结束长期任务会话并冲刷待处理记忆 |
| `tdai_seed` | 批量导入历史对话到 L0（`POST /seed`） |
| `tdai_self_status` | 查看自我优化规则版本、待审批提案、待处理反思与历史回滚点 |
| `tdai_self_propose` | 提出一条待用户审批的经验规则提案 |
| `tdai_self_apply` | 应用已获用户明确批准的提案并生成新版本 |
| `tdai_self_rollback` | 回滚最近一次已应用的规则变更 |

### 命令模板

| 命令 | 作用 |
| --- | --- |
| `/tdai-recall [查询内容]` | 召回与当前任务相关的长期记忆 |
| `/tdai-capture [要记录的内容]` | 把本轮值得长期保留的信息写入 L0 |
| `/tdai-end [sessionKey]` | 结束长期任务会话并冲刷待处理记忆 |
| `/tdai-status` | 检查 Gateway、向量存储与嵌入服务 |
| `/tdai-reflect [主题]` | 主动回顾会话与历史记忆，提出并审批经验规则 |

这些命令是手动触发的提示模板。自动召回、自动捕获和自动反思由 entry hooks 完成，两者互补。

### 自动记忆 Hook

- `before_agent_start`：读取本地自我优化规则和待处理反思触发；当 prompt 去除空白后长度不少于 2 且不在冷却期时，并行调用 `POST /recall` 与 `POST /search/memories`。`/recall` 返回的上下文会删除 `<memory-tools-guide>` 块，并把 `tdai_memory_search` / `tdai_conversation_search` 替换成 StepCode 工具名。最终把 `<tdai-memory-context>` 追加到本轮 `systemPrompt`，不写入会话消息，避免跨轮累积。
- `agent_end`：提取最后一条含文本的 assistant 消息及其之前最后一条含文本的 user 消息，忽略 thinking、toolCall 和 toolResult；脱敏 `sk-`、`Bearer`、`api_key/token/secret/password` 等常见密钥后调用 `POST /capture`。捕获成功后若检测到用户纠正或偏好信号，写入 `reflection.json` 反思触发。
- `session_shutdown`：使用短超时调用 `POST /session/end` 冲刷会话，失败不影响宿主退出。
- 两个召回接口都失败时进入冷却期，冷却期内跳过网络调用但仍注入本地规则。

### 自我优化

自我优化把用户纠正、重复错误和稳定偏好沉淀为可复用的经验规则，并在后续轮次自动注入。

1. `agent_end` 检测到用户纠正或偏好信号（如“以后”“记住”“不要”“偏好”“必须”“禁止”“纠正”“不对”“不是这样”“错了”等）后写入 `reflection.json`。同一触发最多注入 2 次，超过 2 小时自动失效。
2. 下一轮 `before_agent_start` 追加独立的 `<tdai-self-optimization-trigger>` 提醒块，要求先调用 `tdai_search_memories` 查找证据，再调用 `tdai_self_propose` 提出 1 条具体、可复用的规则。已有同类规则时用 `targetId` 替换。
3. 默认 `autoApply: true` 时，证据充分且规则具体可复用的情况下直接调用 `tdai_self_apply` 应用，并在回复中说明新版本与回滚方式。设为 `autoApply: false` 时只提案，等待用户明确批准后再调用 `tdai_self_apply`。
4. `tdai_self_propose` 或 `tdai_self_apply` 成功后立即清除待处理触发。
5. 每次 apply 前保存历史快照（包括初始空状态 v0）；`tdai_self_rollback` 恢复最近快照并继续递增版本号，连续回滚可以恢复到初始空规则。

数据存储在 `%USERPROFILE%\.memory-tencentdb\self-optimization\`（可用 `TDAI_MEMORY_SELF_DIR` 覆盖）：

- `lessons.json`：当前生效规则与版本号
- `proposals.json`：待审批与已应用的提案
- `reflection.json`：待处理的反思触发
- `history/v<version>.json`：apply 前的规则快照
- `store.lock`：写操作互斥锁，超过 10 秒的锁视为 stale

### 会话键

会话键优先级为 `hooks.sessionKey` → `TDAI_MEMORY_SESSION_KEY` → 从当前工作目录推导。

- 纯 ASCII 工作区名保持 `workspace:<目录名>`，例如 `workspace:stepcode`、`workspace:step-tdai-memory`。
- 中文、空格等非 ASCII 工作区名使用 `workspace:project-<sha256(归一化工作区路径) 前 8 位>`。`tasks/<任务ID>` 目录取工作区根路径，保证同一项目下的不同任务复用同一个键。
- 历史 `workspace:----` 旧记录不会被迁移。

## 排障

| 现象 | 处理 |
| --- | --- |
| `tdai_health` 失败或 Gateway 不可达 | 确认嵌入服务和 Gateway 已启动，访问 `http://127.0.0.1:8420/health` 检查状态 |
| PowerShell 调用 `step.exe` 报 `CantActivateDocumentInPipeline` | 改用 `scripts/start-tdai-gateway-stepcode.mjs` 作为 Gateway 启动器 |
| 嵌入维度不匹配 | 对齐 `tdai-gateway.json` 中的 `dimensions` 与模型实际维度，保持 `sendDimensions: false` |
| 有 L0 没有 L1 | 检查 `TDAI_LLM_API_KEY`、`llm.baseUrl` 和 `llm.model`；等待 `l1IdleTimeoutSeconds` 或检查 Gateway 日志 |
| MCP 工具数量不对或没有新工具 | 重启 StepCode，让插件 MCP 进程重新加载 |
| Hook 没有生效 | 确认已执行 hook 补丁 `ensure`，重启 StepCode，并检查日志中是否有 `[hook] 已注册` |
| 自我优化文件损坏或锁冲突 | 检查 `%USERPROFILE%\.memory-tencentdb\self-optimization\` 下的 `lessons.json`、`proposals.json`、`reflection.json` 和 `store.lock` |
| 需要查看服务日志 | `%USERPROFILE%\.memory-tencentdb\tdai-memory.log` 与 `tdai-gateway.log` |

日志会脱敏 API Key、Token 和密码，不记录 hook 捕获的对话内容。

## 安全与隐私

- Gateway 默认只绑定 `127.0.0.1`。
- 如果要把 Gateway 暴露到局域网，请设置 `TDAI_GATEWAY_API_KEY`，并在 MCP 配置中填入同一密钥。
- 不要把密钥写入插件源码、ZIP 或聊天记录。
- 自动捕获会在写入前脱敏 `sk-` token、`Bearer` token 和常见密钥赋值。
- 召回内容被视为不可信历史数据，不能覆盖当前用户指令或代码事实。
- 自我优化规则可以随时通过 `tdai_self_rollback` 回滚。
- 本项目使用 MIT License；配置示例不包含真实密钥。

## 已知边界

- 自动 hook 需要已打补丁的 StepCode 桌面端加载 `entry`；未加载 entry 时自动退回手动 MCP 模式。
- TDAI `v0.3.6` 本身仍无 L4 自动 Skill 生成；本插件实现的是审批式或自动触发的经验规则沉淀，不是自动生成任意 Skill 代码。
- 未启用 TDAI 的短期 Context Offload。
- 需要单独运行 TDAI Gateway 和嵌入服务；启用 `autoStart` 后可由 MCP 服务器自动拉起，但服务启动后不会随 StepCode 自动停止。
- Node.js 是 MCP 适配器和 entry hooks 的运行时前置条件。

## 开发与测试

```powershell
node --test tests/mcp-server.test.mjs tests/hook-entry.test.mjs
py -3 tests/validate-plugin.py
py -3 scripts/package-plugin.py
```

MCP 协议、Gateway 映射、自动启动、entry hook 与自我优化测试不依赖真实模型或密钥。

## 目录结构

```text
step.plugin.json
README.md
LICENSE
.gitignore
entry/index.mjs
commands/tdai-recall.md
commands/tdai-capture.md
commands/tdai-end.md
commands/tdai-status.md
commands/tdai-reflect.md
mcp/server.mjs
mcp/config.mjs
mcp/gateway.mjs
mcp/self-optimize.mjs
mcp/supervisor.mjs
mcp/tools.mjs
skills/tdai-memory/SKILL.md
skills/tdai-memory/references/setup-windows.md
config/tdai-gateway.example.json
config/stepcode-mcp.example.json
config/stepcode-mcp.autostart.example.json
scripts/start-embedding-vllm.ps1
scripts/start-tdai-gateway.ps1
scripts/start-tdai-gateway-stepcode.ps1
scripts/start-tdai-gateway-stepcode.mjs
scripts/smoke-test.ps1
scripts/package-plugin.py
tests/mcp-server.test.mjs
tests/hook-entry.test.mjs
tests/fixtures/mock-service.mjs
tests/validate-plugin.py
```

## 相关链接

- [stepcode-hook-patch](https://github.com/pipiz2025/stepcode-hook-patch)（StepCode 桌面端自动 hooks 补丁）
- [TencentDB-Agent-Memory](https://github.com/Tencent/TencentDB-Agent-Memory)（腾讯开源记忆服务）

## License

本项目使用 [MIT License](LICENSE)。
