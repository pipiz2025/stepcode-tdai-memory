param(
    [Parameter(Mandatory = $true)]
    [string]$ModelPath,
    [int]$Port = 8001,
    [string]$ModelName = "qwen3-embedding-0.6b",
    [string]$VllmCommand = "vllm"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $ModelPath)) {
    throw "Model directory not found: $ModelPath"
}
if (-not (Get-Command $VllmCommand -ErrorAction SilentlyContinue)) {
    throw "vLLM command not found: $VllmCommand. Activate the Python environment that contains vLLM."
}

& $VllmCommand serve $ModelPath `
    --runner pooling `
    --served-model-name $ModelName `
    --host 127.0.0.1 `
    --port $Port
