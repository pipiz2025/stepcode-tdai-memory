import { spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    "repo-path": { type: "string" },
    "config-path": { type: "string" },
    "step-exe": { type: "string" },
    provider: { type: "string", default: "step" },
    port: { type: "string", default: "8420" },
  },
});

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} exited with ${code}: ${stderr.slice(-4000)}`));
    });
  });
}

async function readToken(stepExe, provider) {
  const stdout = await run(stepExe, [
    "auth",
    "print-bearer-token",
    "--provider",
    provider,
    "--min-expiry",
    "1h",
  ]);
  const token = stdout.trim().split(/\r?\n/, 1)[0];
  if (!token) throw new Error("StepCode returned an empty bearer token.");
  return token;
}

function startGateway(repoPath, configPath, token, port) {
  const env = {
    ...process.env,
    TDAI_LLM_API_KEY: token,
    TDAI_GATEWAY_CONFIG: configPath,
    TDAI_GATEWAY_HOST: "127.0.0.1",
    TDAI_GATEWAY_PORT: port,
    TDAI_DATA_DIR: path.dirname(configPath),
  };
  const logFile = process.env.TDAI_GATEWAY_LOG_FILE
    || path.join(process.env.USERPROFILE || process.env.HOME, ".memory-tencentdb", "tdai-gateway.log");
  const logFd = openSync(logFile, "a");
  const child = spawn(process.execPath, ["--import", "tsx", "src/gateway/server.ts"], {
    cwd: repoPath,
    env,
    stdio: ["ignore", logFd, logFd],
    windowsHide: true,
  });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => child.kill(signal));
  }
  child.once("error", (error) => {
    closeSync(logFd);
    console.error(`[tdai-memory] Gateway launch failed: ${error.message}`);
    process.exitCode = 1;
  });
  child.once("exit", (code) => {
    closeSync(logFd);
    process.exit(code ?? 0);
  });
}

async function main() {
  const repoPath = values["repo-path"];
  const configPath = values["config-path"];
  const stepExe = values["step-exe"] || path.join(process.env.USERPROFILE || process.env.HOME, ".stepcode", "bin", "step.exe");
  if (!repoPath || !configPath) throw new Error("--repo-path and --config-path are required.");
  const token = await readToken(stepExe, values.provider);
  startGateway(repoPath, configPath, token, values.port);
}

main().catch((error) => {
  console.error(`[tdai-memory] ${error.message}`);
  process.exitCode = 1;
});
