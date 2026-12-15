/** File type is only a hint; local players also check decoded video dimensions. */
export function localMediaKind(job) {
  if (job.source_kind !== "local") return null;
  if (/^audio\//i.test(job.mime || "")) return "audio";
  if (/\.(?:mp3|m4a|wav)$/i.test(job.filename || "")) return "audio";
  return "video";
}

/** Official external player parameters: https://player.bilibili.com/ .
 * Construct a fresh URL; never embed user-supplied hosts, HTML, or query strings.
 * In particular, multi-part videos use `p` (not the obsolete `page` parameter).
 */
export function bilibiliEmbedUrl(value, seconds = 0, autoplay = false) {
  let source;
  try {
    source = new URL(value);
  } catch {
    return null;
  }
  if (
    source.protocol !== "https:" ||
    source.username ||
    source.password ||
    (source.port && source.port !== "443") ||
    !["www.bilibili.com", "bilibili.com", "m.bilibili.com"].includes(
      source.hostname,
    )
  )
    return null;
  const id = /^\/video\/(BV[a-zA-Z0-9]{10}|av\d+)\/?$/.exec(
    source.pathname,
  )?.[1];
  const part = source.searchParams.has("p")
    ? Number(source.searchParams.get("p"))
    : 1;
  if (!id || !Number.isSafeInteger(part) || part < 1 || part > 1000)
    return null;
  const url = new URL("https://player.bilibili.com/player.html");
  url.searchParams.set(
    id.startsWith("BV") ? "bvid" : "aid",
    id.startsWith("BV") ? id : id.slice(2),
  );
  url.searchParams.set("p", String(part));
  url.searchParams.set("autoplay", autoplay ? "1" : "0");
  url.searchParams.set("danmaku", "0");
  url.searchParams.set("poster", "1");
  // No cross-origin player API is assumed: seek by loading its documented start time.
  const start =
    Number.isFinite(seconds) && seconds >= 0 && seconds <= 43200 ? seconds : 0;
  url.searchParams.set("t", String(Math.round(start * 1000) / 1000));
  return url.href;
}
