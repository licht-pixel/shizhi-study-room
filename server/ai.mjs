import https from "node:https";
import { createRelayStream } from "./ai-stream.mjs";
import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { HttpError } from "./security.mjs";
export function publicAddress(address) {
  try {
    const ip = ipaddr.process(address);
    return ip.range() === "unicast";
  } catch {
    return false;
  }
}
export function normalizeBase(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, "请输入有效的 HTTPS API 地址");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new HttpError(
      400,
      "中转站必须使用 HTTPS，不要包含密钥、查询参数或账号信息",
    );
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    (ipaddr.isValid(host) && !publicAddress(host))
  )
    throw new HttpError(400, "中转站需要使用公网地址");
  url.pathname = url.pathname
    .replace(/\/(chat\/completions|responses|models)\/?$/, "")
    .replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}
// Never echo upstream bodies: providers may include credentials or request content.
export function relayHttpError(status, headers, body, path, method = "GET") {
  const operation = `${method} ${path}`;
  const html =
    /text\/html/i.test(String(headers["content-type"] || "")) ||
    /<html/i.test(body);
  const cloudflare =
    /cloudflare/i.test(String(headers.server || "")) ||
    /cloudflare|cf-chl|challenge-platform/i.test(body);
  if (status === 403 && html && cloudflare)
    return new HttpError(
      502,
      `中转站 Cloudflare 防护拒绝了 ${operation}（HTTP 403）。请联系中转站确认服务端 API 访问策略；此结果不足以判断 Key 是否有效。${path.endsWith("/models") ? " 模型列表与聊天接口独立；可手动填写模型 ID 后测试聊天连接。" : ""}`,
    );
  if (status === 401)
    return new HttpError(
      502,
      `中转站身份验证失败（HTTP 401，${operation}），请检查 Key 是否有效及是否属于此接口。`,
    );
  if (status === 429)
    return new HttpError(
      502,
      `中转站限制请求或额度不足（HTTP 429，${operation}），请检查服务商额度和请求限制。`,
    );
  const hint =
    path === "/models" ? " 请按服务商文档检查 Base URL 是否缺少 /v1。" : "";
  return new HttpError(
    502,
    `中转站返回 HTTP ${status}（${operation}），请检查 API 路径、访问权限和接口协议。${hint}${path.endsWith("/models") ? " 模型列表访问失败不等于聊天接口不可用；也可按服务商文档手动填写模型 ID。" : ""}`,
  );
}
// Only the deployment owner may configure this proxy; never take it from a user request.
export function relayAgentOptions(env = process.env) {
  const value = env.AI_HTTPS_PROXY?.trim();
  if (!value)
    return { keepAlive: false, proxyEnv: {}, rejectUnauthorized: true };
  let proxy;
  try {
    proxy = new URL(value);
  } catch {}
  if (
    !proxy ||
    !["http:", "https:"].includes(proxy.protocol) ||
    proxy.pathname !== "/" ||
    proxy.search ||
    proxy.hash
  ) {
    throw new HttpError(
      500,
      "AI_HTTPS_PROXY 配置无效，请管理员填写 HTTP/HTTPS 代理地址",
    );
  }
  return {
    keepAlive: false,
    rejectUnauthorized: true,
    proxyEnv: { HTTPS_PROXY: proxy.href },
  };
}
// Pin the URL itself so both direct sockets and proxy CONNECT use the validated IP.
// Host + TLS servername remain the original origin for routing and certificate checks.
export function pinnedRelayUrl(url, address) {
  if (!publicAddress(address))
    throw new HttpError(400, "中转站地址指向内网或保留地址，已阻止连接");
  const pinned = new URL(url);
  pinned.hostname = address.includes(":") ? `[${address}]` : address;
  return pinned;
}
// Resolve and pin on every call. Never follow redirects or trust ambient proxy settings.
export async function relayRequest(settings, endpoint, payload, options = {}) {
  const { signal, onDelta, onProgress } = options;
  signal?.throwIfAborted();
  const url = new URL(`${normalizeBase(settings.base_url)}/${endpoint}`);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = await Promise.race([
    lookup(host, { all: true }),
    new Promise((_, reject) => {
      const t = setTimeout(
        () => reject(new HttpError(502, "中转站 DNS 解析超时")),
        10000,
      );
      t.unref();
    }),
  ]);
  if (!addresses.length || addresses.some((x) => !publicAddress(x.address)))
    throw new HttpError(400, "中转站地址指向内网或保留地址，已阻止连接");
  signal?.throwIfAborted();
  const chosen = addresses[0];
  const connectUrl = pinnedRelayUrl(url, chosen.address);
  const agent = new https.Agent(relayAgentOptions());
  const bytes = payload ? Buffer.from(JSON.stringify(payload)) : null;
  return new Promise((resolve, reject) => {
    let idleTimer;
    const modelRequest = !!payload;
    // Only trusted server routes supply these; keep the provider-wide 5-minute ceiling.
    const totalMs = modelRequest
      ? Math.min(Math.max(1, options.totalTimeoutMs ?? 300000), 300000)
      : 30000;
    const idleMs = modelRequest
      ? Math.min(Math.max(1, options.idleTimeoutMs ?? 120000), totalMs)
      : 30000;
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(
        () =>
          req.destroy(
            new HttpError(
              504,
              modelRequest
                ? `中转站连续 ${Math.ceil(idleMs / 1000)} 秒没有返回数据，草稿已保留；可重试或检查模型状态`
                : "中转站连接超时，请检查网络",
            ),
          ),
        idleMs,
      );
    };
    const req = https.request(
      connectUrl,
      {
        agent,
        signal,
        servername: ipaddr.isValid(host) ? "" : host,
        rejectUnauthorized: true,
        method: bytes ? "POST" : "GET",
        headers: {
          Host: url.host,
          Authorization: `Bearer ${settings.key}`,
          Accept: payload?.stream
            ? "text/event-stream, application/json"
            : "application/json",
          "User-Agent": "ShumeiStudyRoom/0.1.0",
          ...(bytes
            ? {
                "Content-Type": "application/json",
                "Content-Length": bytes.length,
              }
            : {}),
        },
      },
      (res) => {
        const failed = res.statusCode < 200 || res.statusCode >= 300;
        const streaming =
          !failed &&
          /text\/event-stream/i.test(String(res.headers["content-type"] || ""));
        const stream = streaming
          ? createRelayStream(endpoint, { onDelta, onProgress })
          : null;
        resetIdle();
        const upstreamError = () =>
          relayHttpError(
            res.statusCode,
            res.headers,
            Buffer.concat(parts).toString("utf8"),
            url.pathname,
            bytes ? "POST" : "GET",
          );
        let size = 0;
        const parts = [];
        res.on("data", (part) => {
          size += part.length;
          resetIdle();
          if (failed) {
            const remaining = Math.max(0, 16384 - (size - part.length));
            if (remaining) parts.push(part.subarray(0, remaining));
            if (size > 16384) req.destroy(upstreamError());
          } else if (size > 4 * 1024 * 1024)
            req.destroy(new HttpError(502, "AI 响应过大"));
          else if (stream) {
            try {
              stream.push(part);
              // Terminal SSE events complete the response even if a relay keeps the socket open.
              if (stream.complete) {
                resolve(stream.finish());
                req.destroy();
              }
            } catch (error) {
              req.destroy(error);
            }
          } else parts.push(part);
        });
        res.on("error", () =>
          reject(
            signal?.aborted
              ? new HttpError(499, "请求已停止，草稿保留")
              : new HttpError(502, "中转站响应中断，未保存未完成的回答"),
          ),
        );
        res.on("aborted", () =>
          reject(new HttpError(502, "中转站响应中断，未保存未完成的回答")),
        );
        res.on("end", () => {
          if (failed) return reject(upstreamError());
          try {
            resolve(
              stream
                ? stream.finish()
                : JSON.parse(Buffer.concat(parts).toString("utf8")),
            );
          } catch (error) {
            reject(
              error instanceof HttpError
                ? error
                : new HttpError(502, "中转站未返回有效数据，请检查 API 路径"),
            );
          }
        });
      },
    );
    const deadline = setTimeout(
      () =>
        req.destroy(
          new HttpError(
            504,
            modelRequest
              ? `AI 请求超过总时限（${Math.ceil(totalMs / 1000)} 秒），草稿已保留；请缩小问题或检查模型状态`
              : "中转站连接超时，请检查网络",
          ),
        ),
      totalMs,
    );
    resetIdle();
    req.on("close", () => {
      clearTimeout(deadline);
      clearTimeout(idleTimer);
    });
    req.on("error", (error) =>
      reject(
        signal?.aborted
          ? new HttpError(499, "请求已停止，草稿保留")
          : error instanceof HttpError
            ? error
            : new HttpError(
                502,
                process.env.AI_HTTPS_PROXY?.trim()
                  ? "连接中转站失败：已配置 AI 代理，请检查代理运行状态、网络及证书；未回退到直连"
                  : "连接中转站失败，请检查网络、域名及证书",
              ),
      ),
    );
    if (bytes) req.write(bytes);
    req.end();
  }).finally(() => agent.destroy());
}
export async function generateAnswer(
  settings,
  messages,
  request = relayRequest,
  options = {},
) {
  const responses = settings.protocol === "responses";
  const modern = /^(gpt-5|o[134])(?:[.-]|$)/i.test(settings.model);
  // Reasoning and visible output share the token ceiling; 2200 starves image problems.
  const maxTokens = options.maxOutputTokens ?? (modern ? 8192 : 2200);
  if (!Number.isInteger(maxTokens) || maxTokens < 256 || maxTokens > 16384)
    throw new HttpError(400, "模型输出预算无效");
  const body = responses
    ? {
        model: settings.model,
        input: messages.map((m) => ({
          ...m,
          content: Array.isArray(m.content)
            ? m.content.map((part) =>
                part.type === "image_url"
                  ? { type: "input_image", image_url: part.image_url.url }
                  : { type: "input_text", text: part.text },
              )
            : m.content,
        })),
        max_output_tokens: maxTokens,
        stream: true,
        store: false,
      }
    : {
        model: settings.model,
        messages,
        ...(modern
          ? { max_completion_tokens: maxTokens }
          : { max_tokens: maxTokens }),
        stream: true,
      };
  let emitted = false;
  const data = await request(
    settings,
    responses ? "responses" : "chat/completions",
    body,
    {
      ...options,
      onDelta: (delta) => {
        emitted = true;
        options.onDelta?.(delta);
      },
    },
  );
  options.signal?.throwIfAborted();
  const finishReason = data.choices?.[0]?.finish_reason;
  if (!responses && ["length", "content_filter"].includes(finishReason)) {
    const error = new HttpError(
      502,
      finishReason === "length"
        ? "模型输出达到上限，未保存为正式回答；请缩小问题或调整模型输出预算"
        : "模型输出受到内容过滤，未保存为正式回答；请检查请求内容",
    );
    error.modelFailure = {
      outcome: "incomplete",
      reason: finishReason === "length" ? "max_output_tokens" : "content_filter",
      input: data.usage?.prompt_tokens ?? null,
      output: data.usage?.completion_tokens ?? null,
    };
    throw error;
  }
  if (responses && data.status && data.status !== "completed") {
    // Only interpret known terminal reasons; never expose provider error bodies.
    const reason = ["max_output_tokens", "content_filter"].includes(
      data.incomplete_details?.reason,
    ) ? data.incomplete_details.reason : "unknown";
    const message = data.status === "incomplete"
      ? reason === "max_output_tokens"
        ? "模型输出达到上限（包括推理 token），未保存为正式回答；请缩小问题或调整模型输出预算"
        : reason === "content_filter"
          ? "模型响应因内容过滤未完成，未保存为正式回答；请检查请求内容"
          : "模型响应未完成，原因未识别或未返回；未保存为正式回答，请检查模型和接口状态"
      : "模型尚未成功完成响应，未保存为正式回答；请稍后重试或检查模型支持情况";
    const error = new HttpError(502, message);
    error.modelFailure = {
      outcome: data.status === "incomplete" ? "incomplete" : "failed",
      reason: data.status === "incomplete" ? reason : "unknown",
      input: data.usage?.input_tokens ?? null,
      output: data.usage?.output_tokens ?? null,
    };
    throw error;
  }
  const text = responses
    ? data.output_text ||
      (data.output || [])
        .flatMap((x) => x.content || [])
        .filter((x) => x.type === "output_text")
        .map((x) => x.text)
        .join("\n")
    : data.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim())
    throw new HttpError(502, "模型没有返回文本，请更换模型或接口协议");
  if (!emitted) options.onDelta?.(text);
  return {
    text,
    input: data.usage?.input_tokens ?? data.usage?.prompt_tokens ?? null,
    output: data.usage?.output_tokens ?? data.usage?.completion_tokens ?? null,
  };
}
