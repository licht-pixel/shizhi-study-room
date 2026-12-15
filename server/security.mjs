import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  createHash,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
import { promisify } from "node:util";
const scrypt = promisify(scryptCallback);
export const hash = (value) => createHash("sha256").update(value).digest("hex");
export async function passwordHash(password) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${Buffer.from(await scrypt(password, salt, 64)).toString("hex")}`;
}
export async function passwordMatches(password, stored) {
  const [salt, value] = stored.split(":");
  const actual = Buffer.from(await scrypt(password, salt, 64));
  return timingSafeEqual(Buffer.from(value, "hex"), actual);
}
export function seal(text, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data]
    .map((x) => x.toString("base64"))
    .join(".");
}
export function unseal(text, key) {
  const [iv, tag, data] = text.split(".").map((x) => Buffer.from(x, "base64"));
  const cipher = createDecipheriv("aes-256-gcm", key, iv);
  cipher.setAuthTag(tag);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString("utf8");
}
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function requireText(value, name, max = 300, min = 1) {
  if (
    typeof value !== "string" ||
    value.trim().length < min ||
    value.length > max
  )
    throw new HttpError(400, `${name}需要 ${min}–${max} 个字符`);
  return value.trim();
}
export function dateOnly(value = "") {
  if (value === "") return "";
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new HttpError(400, "日期格式无效");
  return value;
}
export function studyDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}
export function rateLimiter(max, interval) {
  const buckets = new Map();
  let calls = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (++calls % 100 === 0)
      for (const [key, v] of buckets) if (v.end <= now) buckets.delete(key);
    const key = req.user?.id || req.ip;
    const bucket = buckets.get(key);
    if (!bucket || now >= bucket.end) {
      buckets.set(key, { n: 1, end: now + interval });
      return next();
    }
    if (++bucket.n > max)
      return res.status(429).json({ error: "请求频繁，请稍后再试" });
    next();
  };
}
