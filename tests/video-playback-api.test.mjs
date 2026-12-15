import test from "node:test";
import assert from "node:assert/strict";
import { videoFixture } from "./helpers/video-notes.mjs";

test("本地视频/音频导入保留原分集链接，回看不新增AI调用", async (t) => {
  const f = await videoFixture(t);
  const data = Buffer.from("fixture-media-not-real-decoding");
  const job = await f.create({
    kind: "local",
    filename: "lesson.mp4",
    size: data.length,
    url: "https://www.bilibili.com/video/BV1xZ421M7hd/?p=3&share_source=copy_web",
  });
  assert.equal(
    job.source_url,
    "https://www.bilibili.com/video/BV1xZ421M7hd/?p=3",
  );
  assert.equal(job.mime, "video/mp4");
  const uploaded = await f.request(
    `/video-notes/${job.id}/content?offset=0`,
    "PUT",
    data,
  );
  assert.equal(uploaded.status, 200);
  const head = await f.request(`/video-notes/${job.id}/media`, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-type"), "video/mp4");
  assert.equal(head.headers.get("content-length"), String(data.length));
  const range = await f.request(
    `/video-notes/${job.id}/media`,
    "GET",
    undefined,
    "alice",
    { Range: "bytes=0-7" },
  );
  assert.equal(range.status, 206);
  assert.deepEqual(range.data, data.subarray(0, 8));
  assert.equal(f.state.calls.length, 0);
  assert.equal(f.state.transcriptions, 0);
  const without = await f.create({
    kind: "local",
    filename: "audio.m4a",
    size: 10,
    url: "",
  });
  assert.equal(without.source_url, "");
  assert.equal(without.mime, "audio/mp4");
  const invalid = await f.request("/video-notes", "POST", {
    kind: "local",
    filename: "lesson.mp4",
    size: 100,
    url: "javascript:alert(1)",
  });
  assert.equal(invalid.status, 422);
});

test("B站直嵌：仅放行官方frame来源；多视频回看不下载、不调用ASR或AI", async (t) => {
  const f = await videoFixture(t);
  const urls = [
    "https://www.bilibili.com/video/BV1B7411m7LV/",
    "https://www.bilibili.com/video/BV1GJ411x7h7/?p=2",
    "https://www.bilibili.com/video/av170001/?p=3",
  ];
  for (const url of urls) {
    const job = await f.create({ kind: "url", title: "官方嵌入回看验收", url });
    const detail = await f.request(`/video-notes/${job.id}`);
    assert.equal(detail.data.source_url, url);
    assert.equal(detail.data.expected_bytes, 0);
    assert.equal(detail.data.received_bytes, 0);
    const csp = detail.headers.get("content-security-policy");
    assert.match(csp, /(?:^|; )frame-src https:\/\/player\.bilibili\.com;/);
    assert.match(csp, /connect-src 'self';/);
    assert.match(csp, /script-src 'self' 'wasm-unsafe-eval';/);
    assert.match(csp, /frame-ancestors 'none';/);
    assert.doesNotMatch(csp, /frame-src[^;]*\*/);
    assert.equal(
      (await f.request(`/video-notes/${job.id}`, "GET", undefined, "bob"))
        .status,
      404,
    );
  }
  assert.equal(f.state.calls.length, 0);
  assert.equal(f.state.transcriptions, 0);
});
