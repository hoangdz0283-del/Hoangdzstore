import { createServer } from "node:http";

const host = "127.0.0.1";
const port = Number(process.env.FRAUDGUARD_PROXY_PORT || "8790");
const integrationPath = "/api/integration/evaluate";
const backendUrl = `http://127.0.0.1:8000${integrationPath}`;
const maxBodyBytes = 1024 * 1024;

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("FRAUDGUARD_PROXY_PORT must be a valid TCP port.");
}

function respond(response, status, detail) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify({ detail }));
}

const server = createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== integrationPath) {
    respond(response, 404, "Not found");
    return;
  }

  const integrationKey = request.headers["x-integration-key"];
  if (typeof integrationKey !== "string" || !integrationKey.trim()) {
    respond(response, 401, "Authentication required");
    return;
  }

  const contentType = request.headers["content-type"] || "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    respond(response, 415, "JSON required");
    return;
  }

  const chunks = [];
  let bodyBytes = 0;
  for await (const chunk of request) {
    bodyBytes += chunk.length;
    if (bodyBytes > maxBodyBytes) {
      respond(response, 413, "Request too large");
      request.destroy();
      return;
    }
    chunks.push(chunk);
  }

  try {
    const upstream = await fetch(backendUrl, {
      method: "POST",
      headers: {
        "Content-Type": contentType,
        "X-Integration-Key": integrationKey,
      },
      body: Buffer.concat(chunks),
      signal: AbortSignal.timeout(15000),
    });
    response.writeHead(upstream.status, {
      "Cache-Control": "no-store",
      "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
    });
    response.end(Buffer.from(await upstream.arrayBuffer()));
  } catch (error) {
    console.error("FraudGuard integration proxy failed:", error instanceof Error ? error.name : "unknown");
    if (!response.headersSent) respond(response, 502, "Integration backend unavailable");
    else response.destroy();
  }
});

server.listen(port, host, () => {
  console.log(`FraudGuard integration proxy listening on ${host}:${port}`);
});
