import { createServer } from "node:http";

const ipnPath = "/api/payments/vnpay/ipn";
const workerOrigin = "http://127.0.0.1:8787";
const port = Number(process.env.VNPAY_IPN_PROXY_PORT || 8788);

const server = createServer(async (request, response) => {
  const requestUrl = new URL(request.url || "/", "http://127.0.0.1");

  if (request.method !== "GET" || requestUrl.pathname !== ipnPath) {
    response.writeHead(requestUrl.pathname === ipnPath ? 405 : 404, {
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8"
    });
    response.end("Not found");
    return;
  }

  if (request.url.length > 8192) {
    response.writeHead(414, { "cache-control": "no-store" });
    response.end();
    return;
  }

  try {
    const upstream = await fetch(`${workerOrigin}${requestUrl.pathname}${requestUrl.search}`, {
      signal: AbortSignal.timeout(15000)
    });
    response.writeHead(upstream.status, {
      "cache-control": "no-store",
      "content-type": upstream.headers.get("content-type") || "application/json"
    });
    response.end(Buffer.from(await upstream.arrayBuffer()));
  } catch {
    response.writeHead(502, {
      "cache-control": "no-store",
      "content-type": "text/plain; charset=utf-8"
    });
    response.end("VNPAY IPN upstream unavailable");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`VNPAY IPN-only proxy listening on http://127.0.0.1:${port}`);
});
