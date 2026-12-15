import https from "node:https";
import { lookup } from "node:dns/promises";
import { createReadStream, statSync } from "node:fs";
import { publicAddress } from "../ai.mjs";
export function cloudUrl(value, authenticated = false) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("CLOUD_NETWORK");
  }
  if (
    url.protocol !== "https:" ||
    (url.port && url.port !== "443") ||
    url.username ||
    url.password ||
    url.hash ||
    url.href.length > 16000 ||
    (authenticated &&
      (url.hostname !== "mineru.net" ||
        !url.pathname.startsWith("/api/v4/") ||
        url.search))
  )
    throw new Error("CLOUD_NETWORK");
  return url;
}
// DNS-pinned public HTTPS only; no proxy inheritance, redirect following, or raw upstream errors.
export async function cloudRequest({
  url: raw,
  method = "GET",
  token,
  json,
  file,
  signal,
  maxBytes = 2 * 1024 * 1024,
  timeoutMs = 60000,
}) {
  const url = cloudUrl(raw, !!token);
  signal.throwIfAborted();
  let addresses, dnsTimer, onAbort;
  try {
    addresses = await Promise.race([
      lookup(url.hostname, { all: true }),
      new Promise((_, reject) => {
        dnsTimer = setTimeout(() => reject(new Error("CLOUD_NETWORK")), 10000);
        dnsTimer.unref();
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } catch {
    if (signal.aborted) throw signal.reason;
    throw new Error("CLOUD_NETWORK");
  } finally {
    clearTimeout(dnsTimer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
  signal.throwIfAborted();
  if (!addresses.length || addresses.some((a) => !publicAddress(a.address)))
    throw new Error("CLOUD_NETWORK");
  const chosen = addresses[0];
  const bytes = json === undefined ? null : Buffer.from(JSON.stringify(json));
  const headers = {
    Accept: "*/*",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(bytes
      ? { "Content-Type": "application/json", "Content-Length": bytes.length }
      : {}),
    ...(file ? { "Content-Length": statSync(file).size } : {}),
  };
  const agent = new https.Agent({
    keepAlive: false,
    proxyEnv: {},
    rejectUnauthorized: true,
  });
  try {
    return await new Promise((resolve, reject) => {
      let stream,
        finished = false;
      const fail = (code) => {
        if (finished) return;
        finished = true;
        req.destroy();
        stream?.destroy();
        reject(signal.aborted ? signal.reason : new Error(code));
      };
      const req = https.request(
        url,
        {
          method,
          agent,
          headers,
          signal,
          lookup: (_host, opts, cb) =>
            opts.all
              ? cb(null, [chosen])
              : cb(null, chosen.address, chosen.family),
        },
        (response) => {
          // Redirects are deliberately rejected. Tokens never reach an object-store URL.
          if (response.statusCode >= 300 && response.statusCode < 400) {
            response.resume();
            fail("CLOUD_NETWORK");
            return;
          }
          const chunks = [];
          let size = 0;
          response.on("data", (chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
              response.destroy();
              fail("CLOUD_RESULT_TOO_LARGE");
            } else chunks.push(chunk);
          });
          response.on("error", () => fail("CLOUD_NETWORK"));
          response.on("aborted", () => fail("CLOUD_NETWORK"));
          response.on("end", () => {
            if (!finished) {
              finished = true;
              resolve({
                status: response.statusCode,
                body: Buffer.concat(chunks),
              });
            }
          });
        },
      );
      const timer = setTimeout(() => fail("CLOUD_TIMEOUT"), timeoutMs);
      timer.unref();
      req.once("close", () => clearTimeout(timer));
      req.on("error", () => fail("CLOUD_NETWORK"));
      if (file) {
        stream = createReadStream(file, { signal });
        stream.on("error", () => fail("CLOUD_NETWORK"));
        stream.pipe(req);
      } else req.end(bytes);
    });
  } finally {
    agent.destroy();
  }
}
