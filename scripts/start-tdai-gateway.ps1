param(
    [Parameter(Mandatory = $true)]
    [string]$RepoPath,
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath,
    [int]$Port = 8420
)

$ErrorActionPreference = "Stop"

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    throw "Node.js was not found. Install Node.js >= 22.16.0 and add it to PATH."
}
$version = (& node --version).TrimStart("v")
if ([version]$version -lt [version]"22.16.0") {
    throw "Node.js version is too old: $version. Version >= 22.16.0 is required."
}
if (-not (Test-Path -LiteralPath (Join-Path $RepoPath "src/gateway/server.ts"))) {
    throw "TDAI Gateway source not found: $RepoPath"
}
if (-not (Test-Path -LiteralPath $ConfigPath)) {
    throw "TDAI Gateway config not found: $ConfigPath"
}
if (-not $env:TDAI_LLM_API_KEY) {
    throw "Set the TDAI_LLM_API_KEY environment variable first."
}

$env:TDAI_GATEWAY_CONFIG = $ConfigPath
$env:TDAI_GATEWAY_HOST = "127.0.0.1"
$env:TDAI_GATEWAY_PORT = $Port.ToString()

Push-Location $RepoPath
try {
    & node --import tsx src/gateway/server.ts
} finally {
    Pop-Location
}
