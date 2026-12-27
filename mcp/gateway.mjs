function redact(value, secret) {
  if (!secret) return value;
  return String(value).split(secret).join("[redacted]");
}

function errorMessage(data) {
  if (typeof data?.error === "string") return data.error;
  if (typeof data?.message === "string") return data.message;
  return "TDAI Gateway 返回了未知错误";
}

export async function requestGateway(config, { method, route, body, timeoutMs }) {
  if (typeof config.ready === "function") await config.ready();
  const effectiveTimeoutMs = timeoutMs ?? config.timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);
  const headers = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;
  try {
    const response = await fetch(`${config.gatewayUrl}${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const raw = await response.text();
    let data = raw;
    try {
      data = raw ? JSON.parse(raw) : undefined;
    } catch {
      // 保留非 JSON 响应文本，便于定位网关或代理错误。
    }
    if (!response.ok) {
      throw new Error(`TDAI Gateway HTTP ${response.status}: ${redact(errorMessage(data), config.apiKey)}`);
    }
    return data;
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`TDAI Gateway 请求超时（${effectiveTimeoutMs}ms）`);
    throw new Error(redact(error.message, config.apiKey));
  } finally {
    clearTimeout(timer);
  }
}
