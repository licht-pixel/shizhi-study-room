import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  extractReferences,
  isApprovedDocumentationLink,
} from "./frontend-references.mjs";

const baseUrl = new URL(
  process.env.FRONTEND_QA_URL || "http://127.0.0.1:3202/",
);
baseUrl.pathname = "/";
baseUrl.search = "";
baseUrl.hash = "";
const rootOrigin = baseUrl.origin;
const reportPath = resolve(
  process.env.FRONTEND_QA_REPORT ||
    "artifacts/upgrade-20261003/frontend-isolation-report.json",
);

function isSkippable(value) {
  return (
    value.startsWith("#") ||
    value.startsWith("data:") ||
    value.startsWith("mailto:") ||
    value.startsWith("javascript:")
  );
}

async function fetchText(url) {
  const response = await fetch(url, { redirect: "error" });
  const body = await response.text();
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return { response, body };
}

function assertHeader(headers, name, expected) {
  const actual = headers.get(name);
  if (actual !== expected)
    throw new Error(
      `${name} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  return actual;
}

const root = await fetchText(baseUrl);
const rootHeaders = {
  contentType: root.response.headers.get("content-type"),
  contentSecurityPolicy: assertHeader(
    root.response.headers,
    "content-security-policy",
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'self'; frame-src https://player.bilibili.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
  ),
  xContentTypeOptions: assertHeader(
    root.response.headers,
    "x-content-type-options",
    "nosniff",
  ),
  xFrameOptions: assertHeader(root.response.headers, "x-frame-options", "DENY"),
  referrerPolicy: assertHeader(
    root.response.headers,
    "referrer-policy",
    "no-referrer",
  ),
  permissionsPolicy: assertHeader(
    root.response.headers,
    "permissions-policy",
    "camera=(), microphone=(), geolocation=()",
  ),
};

const csp = rootHeaders.contentSecurityPolicy;
for (const directive of [
  "default-src 'self'",
  "script-src 'self'",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
]) {
  if (!csp.includes(directive))
    throw new Error(`CSP missing required directive: ${directive}`);
}

const pages = [{ path: "/", body: root.body }];
const licenses = await fetchText(new URL("/licenses.html", rootOrigin));
pages.push({ path: "/licenses.html", body: licenses.body });

const references = pages.flatMap(({ path, body }) =>
  extractReferences(body).map((reference) => ({ page: path, ...reference })),
);
const externalNavigationLinks = [];
const remoteReferences = [];
const fetchedResources = [];
for (const reference of references) {
  if (isSkippable(reference.value)) continue;
  let url;
  try {
    url = new URL(reference.value, baseUrl);
  } catch {
    remoteReferences.push({ ...reference, reason: "invalid URL" });
    continue;
  }
  if (!["http:", "https:"].includes(url.protocol)) continue;
  if (url.origin !== rootOrigin) {
    if (isApprovedDocumentationLink(reference, url)) {
      externalNavigationLinks.push({
        ...reference,
        resolved: url.href,
        fetched: false,
      });
      continue;
    }
    remoteReferences.push({
      ...reference,
      resolved: url.href,
      reason: "cross-origin resource",
    });
    continue;
  }
  if (["src", "href", "poster"].includes(reference.attribute)) {
    const asset = await fetchText(url);
    fetchedResources.push({
      attribute: reference.attribute,
      url: url.href,
      status: asset.response.status,
      contentType: asset.response.headers.get("content-type"),
      bytes: Buffer.byteLength(asset.body),
    });
  }
}
if (remoteReferences.length)
  throw new Error(
    `Found cross-origin frontend references: ${JSON.stringify(remoteReferences)}`,
  );

const health = await fetchText(new URL("/api/health", rootOrigin));
const healthJson = JSON.parse(health.body);
if (healthJson.ok !== true || healthJson.version !== "0.2.0")
  throw new Error(`Unexpected health response: ${health.body}`);

const report = {
  checkedAt: new Date().toISOString(),
  baseUrl: baseUrl.href,
  rootOrigin,
  rootHeaders,
  checks: {
    rootPage: root.response.status === 200,
    licensesPage: licenses.response.status === 200,
    apiHealth: true,
    sameOriginResourceReferences: true,
    cspSelfOnly: false,
    cspSelfWithOfficialVideoFrame: true,
    officialVideoFrameOnly: true,
    mediaSelfOrBlobOnly: true,
    requiredSecurityHeaders: true,
  },
  pages: pages.map(({ path, body }) => ({
    path,
    bytes: Buffer.byteLength(body),
    externalResourceCount: 0,
    externalNavigationCount: externalNavigationLinks.filter(
      (item) => item.page === path,
    ).length,
  })),
  fetchedResources,
  externalNavigationLinks,
  health: healthJson,
  notes: [
    "This check covers the built frontend shell, license page, security headers, and API origin policy.",
    "The exact MinerU documentation anchor and pinned upstream attribution anchors on /licenses.html are allowed as user-initiated navigation, never fetched; remote script/style/media/form references remain rejected.",
    "Parent-page media policy permits only same-origin and blob URLs; it does not prove audio playback or seeking.",
    "The sole approved cross-origin frame is https://player.bilibili.com. Its own media/CDN requests and actual decoded playback are not verified by this HTTP shell check.",
    "Browser interaction evidence is recorded separately; the script itself does not claim browser click coverage.",
  ],
};

mkdirSync(dirname(reportPath), { recursive: true });
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(JSON.stringify(report, null, 2));
console.log(`Wrote ${reportPath}`);
