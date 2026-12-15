import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync } from "node:fs";
import { resolve, join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { createApp } from "../../server/app.mjs";
import { digest, storeImage } from "../../server/documents/edition.mjs";
import { hash } from "../../server/security.mjs";
export function png(width = 160, height = 90) {
  const chunk = (name, data) => {
    const b = Buffer.alloc(data.length + 12);
    b.writeUInt32BE(data.length);
    b.write(name, 4);
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4);
    return b;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * (width * 3 + 1) + 1 + x * 3;
      const line =
        (Math.abs(y - height / 2) < 2 && x > 15 && x < width - 15) ||
        (Math.abs(x - width / 3) < 2 && y > 15 && y < height - 15);
      pixels[i] = line ? 20 : 242;
      pixels[i + 1] = line ? 100 : 247;
      pixels[i + 2] = line ? 85 : 244;
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
export function edition(output, label = "完整图文正文 电路分析 欧姆定律") {
  const a = storeImage(output, png());
  const pages = [
    {
      page_number: 1,
      text: label + "\n\n$$V=IR$$",
      blocks: [
        { id: "p1-b1", type: "text", text: label },
        { id: "p1-b2", type: "image", text: "", asset_id: a.id },
        { id: "p1-b3", type: "equation", text: "$$V=IR$$" },
      ],
    },
    {
      page_number: 2,
      text: "第二页内容 电路分析 用于完整版本校验和检索。",
      blocks: [
        {
          id: "p2-b1",
          type: "text",
          text: "第二页内容 电路分析 用于完整版本校验和检索。",
        },
      ],
    },
  ];
  return {
    schema_version: 2,
    parser: "isolated-fixture/not-real-OCR",
    pages,
    assets: [a],
  };
}
export async function pdfBytes() {
  const pdf = await PDFDocument.create();
  pdf
    .addPage([480, 640])
    .drawText("Document v2 ORIGINAL - V = I R", { x: 32, y: 560, size: 16 });
  pdf
    .addPage([480, 640])
    .drawText("Original page 2 - range and page test", {
      x: 32,
      y: 560,
      size: 16,
    });
  return Buffer.from(await pdf.save());
}
export async function fixture(t, { parser, relay, distPath, origins = ["http://localhost:3200"] } = {}) {
  const root = resolve("artifacts/document-v2/tests");
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, "app-"));
  const sys = createApp({
    dbPath: join(dir, "study.db"),
    documentsDir: join(dir, "documents"),
    masterKey: randomBytes(32),
    origins,
    documentParser: parser || (async ({ output }) => edition(output)),
    relayRequest: relay,
    distPath,
  });
  for (const uid of ["alice", "bob"]) {
    sys.db
      .prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)")
      .run(
        uid,
        uid + "@fixture.invalid",
        uid,
        "not-a-login",
        "user",
        "fixture",
      );
    sys.db
      .prepare("INSERT INTO sessions VALUES(?,?,?)")
      .run(hash(uid), uid, Date.now() + 3600000);
    sys.documents.settings.save(uid, "fixture-mineru-token");
  }
  const server = sys.app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = async () => {
    await sys.documents.stop();
    await sys.vectors.stop();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    sys.db.close();
  };
  t?.after(close);
  const request = async (
    path,
    method = "GET",
    body,
    uid = "alice",
    headers = {},
  ) => {
    const bin = Buffer.isBuffer(body);
    const r = await fetch(base + "/api" + path, {
      method,
      headers: {
        Cookie: `study_session=${uid}`,
        "Content-Type": bin ? "application/octet-stream" : "application/json",
        "X-Study-CSRF": "1",
        Origin: "http://localhost:3200",
        ...headers,
      },
      body: body === undefined ? undefined : bin ? body : JSON.stringify(body),
    });
    return {
      status: r.status,
      headers: r.headers,
      data: r.headers.get("content-type")?.includes("application/json")
        ? await r.json()
        : Buffer.from(await r.arrayBuffer()),
    };
  };
  const upload = async (bytes, filename = "图文测试.pdf") => {
    bytes = bytes || (await pdfBytes());
    const r = await request("/document-jobs", "POST", {
      filename,
      size: bytes.length,
      fingerprint: digest(bytes),
      cloudConsent: true,
    });
    if (r.status !== 201) throw new Error(JSON.stringify(r));
    const id = r.data.id;
    const up = await request(
      `/document-jobs/${id}/content?offset=0`,
      "PUT",
      bytes,
    );
    if (up.status !== 200) throw new Error(JSON.stringify(up));
    const submit = await request(`/document-jobs/${id}/complete`, "POST", {});
    if (submit.status !== 200) throw new Error(JSON.stringify(submit));
    return { id, bytes };
  };
  return { ...sys, dir, base, server, request, upload, close };
}
