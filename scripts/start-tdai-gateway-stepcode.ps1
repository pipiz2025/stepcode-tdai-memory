param(
    [Parameter(Mandatory = $true)]
    [string]$RepoPath,
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath,
    [string]$StepExe = "$env:USERPROFILE\.stepcode\bin\step.exe",
    [string]$Provider = "step",
    [int]$Port = 8420
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $StepExe)) {
    throw "StepCode CLI not found: $StepExe"
}
if (-not (Test-Path -LiteralPath (Join-Path $RepoPath "src/gateway/server.ts"))) {
    throw "TDAI Gateway source not found: $RepoPath"
}
if (-not (Test-Path -LiteralPath $ConfigPath)) {
    throw "TDAI Gateway config not found: $ConfigPath"
}

$token = (& $StepExe auth print-bearer-token --provider $Provider --min-expiry 1h | Select-Object -First 1).Trim()
if (-not $token) {
    throw "Failed to obtain a StepCode bearer token."
}

$env:TDAI_LLM_API_KEY = $token
$env:TDAI_GATEWAY_CONFIG = $ConfigPath
$env:TDAI_GATEWAY_HOST = "127.0.0.1"
$env:TDAI_GATEWAY_PORT = $Port.ToString()
$env:TDAI_DATA_DIR = Split-Path -Parent $ConfigPath

Push-Location $RepoPath
try {
    & node --import tsx src/gateway/server.ts
} finally {
    Pop-Location
}
