import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  bilibiliEmbedUrl,
  localMediaKind,
} from "../src/components/video-playback.js";

const job = {
  id: "playback-fixture",
  source_kind: "local",
  filename: "lesson.mp4",
  mime: "video/mp4",
  expected_bytes: 100,
  received_bytes: 100,
  source_url: "",
};
const sources = [
  [
    "https://www.bilibili.com/video/BV1xZ421M7hd/?p=3&share_source=copy_web",
    "bvid",
    "BV1xZ421M7hd",
    "3",
  ],
  ["https://www.bilibili.com/video/BV1B7411m7LV", "bvid", "BV1B7411m7LV", "1"],
  [
    "https://m.bilibili.com/video/BV1GJ411x7h7/?p=2",
    "bvid",
    "BV1GJ411x7h7",
    "2",
  ],
  [
    "https://bilibili.com/video/av170001?p=7&cid=999&autoplay=1",
    "aid",
    "170001",
    "7",
  ],
];

test("B站官方播放器：多视频、BV/AV、分P和秒级定位通用，不沿用用户的cid或跟踪参数", () => {
  for (const [source, key, id, part] of sources) {
    const first = new URL(bilibiliEmbedUrl(source));
    assert.equal(first.origin, "https://player.bilibili.com");
    assert.equal(first.pathname, "/player.html");
    assert.equal(first.searchParams.get(key), id);
    assert.equal(first.searchParams.get("p"), part);
    assert.equal(first.searchParams.get("autoplay"), "0");
    assert.equal(first.searchParams.get("t"), "0");
    assert.deepEqual(
      [...first.searchParams.keys()].sort(),
      [key, "p", "autoplay", "danmaku", "poster", "t"].sort(),
    );
    const seek = new URL(bilibiliEmbedUrl(source, 288.625, true));
    assert.equal(seek.searchParams.get("t"), "288.625");
    assert.equal(seek.searchParams.get("p"), part);
    assert.equal(seek.searchParams.get("autoplay"), "1");
  }
  for (const seconds of [NaN, Infinity, -1, 43201, "30"])
    assert.equal(
      new URL(bilibiliEmbedUrl(sources[0][0], seconds)).searchParams.get("t"),
      "0",
    );
});

test("嵌入只接受受支持的B站详情页，不接收任意iframe地址、脚本、仿冒域名或错误分P", () => {
  for (const value of [
    undefined,
    "",
    "javascript:alert(1)",
    "http://www.bilibili.com/video/av170001",
    "https://bilibili.com.evil.invalid/video/av170001",
    "https://evil.invalid/?bvid=BV1B7411m7LV",
    "https://player.bilibili.com/player.html?bvid=BV1B7411m7LV",
    "https://name:pass@bilibili.com/video/av170001",
    "https://www.bilibili.com:444/video/av170001",
    "https://www.bilibili.com/video/BV123",
    "https://www.bilibili.com/video/av170001?p=0",
    "https://www.bilibili.com/video/av170001?p=1.5",
    "https://www.bilibili.com/video/av170001?p=1001",
    "https://www.bilibili.com/video/av170001?p=NaN",
    "https://www.youtube.com/watch?v=BaW_jenozKc",
  ])
    assert.equal(bilibiliEmbedUrl(value), null, String(value));
});

test("本地视频回看：区分音频文件、视频容器与非本地来源", () => {
  for (const ext of ["m4a", "MP3", "wav"])
    assert.equal(
      localMediaKind({ ...job, mime: "", filename: `lesson.${ext}` }),
      "audio",
    );
  assert.equal(localMediaKind({ ...job, mime: "audio/mp4" }), "audio");
  assert.equal(localMediaKind(job), "video");
  assert.equal(localMediaKind({ ...job, source_kind: "url" }), null);
  assert.equal(localMediaKind({ ...job, source_kind: "subtitles" }), null);
});

test("视频回看：B站直嵌与本地媒体互斥，放大、回看和时间定位独立于AI任务", async (t) => {
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    plugins: [react()],
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: "custom",
  });
  t.after(() => vite.close());
  const { VideoPlayback } = await vite.ssrLoadModule(
    "/src/components/video-playback.jsx",
  );
  const render = (overrides = {}, expanded = false, seekRequest) =>
    renderToStaticMarkup(
      React.createElement(VideoPlayback, {
        job: { ...job, ...overrides },
        expanded,
        seekRequest,
        onToggleExpanded() {},
        onTimeUpdate() {},
      }),
    );
  const iframeSrc = (html) =>
    /<iframe[^>]+src="([^"]+)"/.exec(html)?.[1].replaceAll("&amp;", "&");
  await t.test(
    "不同B站链接、旧音频任务及字幕任务都直接展示官方画面，不请求本地媒体",
    () => {
      for (const [source] of sources)
        for (const kind of ["url", "local", "subtitles"]) {
          const html = render({
            source_kind: kind,
            source_url: source,
            filename: "source.m4a",
            mime: "audio/mp4",
          });
          assert.equal(iframeSrc(html), bilibiliEmbedUrl(source));
          assert.equal((html.match(/<iframe/g) || []).length, 1);
          assert.match(html, /title="B站原视频播放器"/);
          assert.match(html, /allowfullscreen=""/);
          assert.match(html, /直接在线播放，不下载视频副本/);
          assert.match(html, /放大播放/);
          assert.doesNotMatch(
            html,
            /<video|<audio|\/api\/video-notes\/.*\/media|当前文件只有声音/,
          );
        }
    },
  );
  await t.test("放大和恢复并排不改变iframe地址、不重复创建播放器", () => {
    const base = { source_kind: "url", source_url: sources[2][0] };
    const seek = { jobId: job.id, seconds: 42, revision: 2 };
    const normal = render(base, false, seek),
      large = render(base, true, seek);
    assert.equal(iframeSrc(normal), iframeSrc(large));
    assert.match(normal, /aria-pressed="false"[^>]*>.*放大播放/);
    assert.match(large, /aria-pressed="true"[^>]*>.*恢复并排/);
    assert.equal((large.match(/<iframe/g) || []).length, 1);
  });
  await t.test("时间点击定位当前分P，切换任务不会沿用上个视频的位置", () => {
    const source = sources[0][0];
    const seek = { jobId: job.id, seconds: 288, revision: 1 };
    assert.equal(
      iframeSrc(render({ source_url: source }, true, seek)),
      bilibiliEmbedUrl(source, 288, true),
    );
    assert.equal(
      iframeSrc(
        render({ id: "different-task", source_url: source }, true, seek),
      ),
      bilibiliEmbedUrl(source),
    );
  });
  await t.test("B站画面不依赖AI笔记完成、ASR成功或本地文件上传完成", () => {
    for (const status of [
      "ready",
      "transcribing",
      "notes",
      "completed",
      "failed",
      "cancelled",
    ]) {
      const html = render({
        status,
        source_kind: "url",
        source_url: sources[1][0],
        received_bytes: 0,
      });
      assert.match(html, /<iframe/);
    }
  });
  await t.test("没有B站链接的MP4保持本地播放；放大后同一媒体地址", () => {
    for (const expanded of [false, true]) {
      const html = render({}, expanded);
      assert.match(
        html,
        /<video[^>]*controls=""[^>]*src="\/api\/video-notes\/playback-fixture\/media"/,
      );
      assert.doesNotMatch(html, /<audio|<iframe/);
    }
  });
  await t.test("没有原链接的音频显示音频控件而非黑色视频", () => {
    const html = render({ filename: "source.m4a", mime: "audio/mp4" });
    assert.match(html, /<audio[^>]*controls=""/);
    assert.match(html, /当前文件只有声音，没有视频画面/);
    assert.match(html, /现有笔记和字幕仍可正常使用/);
    assert.doesNotMatch(html, /href=|<video|<iframe|放大播放/);
  });
  await t.test("没有B站链接且上传未完成时不请求媒体", () => {
    const html = render({ received_bytes: 20 });
    assert.match(html, /文件上传完成后/);
    assert.doesNotMatch(html, /<video|<audio|<iframe|放大播放/);
  });
  await t.test("其他已支持平台保留原链接入口，不声称已经嵌入", () => {
    const html = render({
      source_kind: "url",
      source_url: "https://www.youtube.com/watch?v=BaW_jenozKc",
    });
    assert.match(html, /在原平台回看视频/);
    assert.match(html, /youtube.com/);
    assert.doesNotMatch(html, /<video|<audio|<iframe/);
  });
});
