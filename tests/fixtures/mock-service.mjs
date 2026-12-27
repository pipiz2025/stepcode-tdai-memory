import { writeFileSync } from "node:fs";
import { createServer } from "node:http";

const port = Number(process.argv[2]);
const pidFile = process.argv[3];
const server = createServer((request, response) => {
  response.setHeader("content-type", "application/json");
  if (request.method === "GET" && request.url === "/health") {
    response.end(JSON.stringify({ status: "ok", stores: { embeddingService: true } }));
    return;
  }
  response.statusCode = 404;
  response.end(JSON.stringify({ error: "not found" }));
});

server.listen(port, "127.0.0.1", () => {
  writeFileSync(pidFile, String(process.pid));
});

setTimeout(() => process.exit(0), 30_000);
