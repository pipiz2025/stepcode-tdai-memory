param(
    [string]$EmbeddingUrl = "http://127.0.0.1:8001/v1/embeddings",
    [string]$EmbeddingModel = "qwen3-embedding-0.6b",
    [int]$ExpectedDimensions = 1024,
    [string]$GatewayUrl = "http://127.0.0.1:8420"
)

$ErrorActionPreference = "Stop"

$embeddingBody = @{ model = $EmbeddingModel; input = "TDAI memory smoke test" } | ConvertTo-Json
$embedding = Invoke-RestMethod -Method Post -Uri $EmbeddingUrl `
    -ContentType "application/json" -Body $embeddingBody
$actualDimensions = $embedding.data[0].embedding.Count
if ($actualDimensions -ne $ExpectedDimensions) {
    throw "嵌入维度不匹配：期望 $ExpectedDimensions，实际 $actualDimensions"
}
Write-Host "Embedding OK: $actualDimensions dimensions"

$health = Invoke-RestMethod -Method Get -Uri "$GatewayUrl/health"
if ($health.status -ne "ok") {
    throw "TDAI Gateway 状态异常：$($health | ConvertTo-Json -Compress)"
}
Write-Host "TDAI Gateway OK: $($health | ConvertTo-Json -Compress)"

$searchBody = @{ query = "smoke test"; limit = 1 } | ConvertTo-Json
$search = Invoke-RestMethod -Method Post -Uri "$GatewayUrl/search/memories" `
    -ContentType "application/json" -Body $searchBody
Write-Host "Memory search OK: total=$($search.total), strategy=$($search.strategy)"
