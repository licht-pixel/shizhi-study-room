import test from "node:test";
import assert from "node:assert/strict";
import {
  extractReferences,
  isApprovedDocumentationLink,
} from "../scripts/frontend-references.mjs";
const docs = new URL("https://mineru.net/apiManage/docs");
test("静态资源检查区分 a 导航与 script/link/form 自动加载或提交", () => {
  const refs = extractReferences(
    '<a href="https://mineru.net/apiManage/docs">官网</a><script src="/assets/app.js"></script><link href="/style.css"><form action="/api/save"><img poster="/image.png">',
  );
  assert.deepEqual(
    refs.map(({ tag, attribute }) => [tag, attribute]),
    [
      ["a", "href"],
      ["script", "src"],
      ["link", "href"],
      ["form", "action"],
      ["img", "poster"],
    ],
  );
  assert.equal(isApprovedDocumentationLink(refs[0], docs), true);
  for (const ref of refs.slice(1))
    assert.equal(isApprovedDocumentationLink(ref, docs), false);
});
test("仅精确官网文档导航地址获准，资源、表单和扩展网址不放行", () => {
  for (const tag of ["script", "link", "iframe", "img", "form"]) {
    assert.equal(
      isApprovedDocumentationLink({ tag, attribute: "href" }, docs),
      false,
    );
  }
  for (const address of [
    "http://mineru.net/apiManage/docs",
    "https://mineru.net.evil.test/apiManage/docs",
    "https://mineru.net/apiManage/docs?secret=x",
    "https://mineru.net/other",
  ]) {
    assert.equal(
      isApprovedDocumentationLink(
        { tag: "a", attribute: "href" },
        new URL(address),
      ),
      false,
    );
  }
  assert.equal(
    isApprovedDocumentationLink({ tag: "a", attribute: "src" }, docs),
    false,
  );
});
test("静态检查忽略 HTML 注释与 data-href，不将非引用属性误作远程资源", () => {
  assert.deepEqual(
    extractReferences(
      '<!-- <script src="https://bad.test/a"></script> --><span data-href="https://bad.test/b"></span><A HREF=\'/local\'>go</A>',
    ),
    [{ tag: "a", attribute: "href", value: "/local" }],
  );
});

const licenseAttributions = [
  "https://github.com/mattpocock/skills/blob/24fe0ef7737efae15c87225755e9f6f5965e4888/skills/productivity/teach/SKILL.md",
  "https://github.com/zrt-ai-lab/ViNote/tree/e8e46a144caa718eb85bf053619892fc261fc1f9",
];

test("许可页精确的固定版本上游链接是导航，不是外链资源", () => {
  for (const href of licenseAttributions) {
    assert.equal(
      isApprovedDocumentationLink(
        { page: "/licenses.html", tag: "a", attribute: "href" },
        new URL(href),
      ),
      true,
    );
  }
});

test("许可署名例外不允许脚本、媒体、表单或其他页面引用", () => {
  for (const href of licenseAttributions) {
    for (const tag of [
      "script",
      "link",
      "iframe",
      "video",
      "audio",
      "img",
      "form",
    ]) {
      for (const attribute of ["href", "src", "action", "poster"]) {
        assert.equal(
          isApprovedDocumentationLink(
            { page: "/licenses.html", tag, attribute },
            new URL(href),
          ),
          false,
        );
      }
    }
    for (const page of [
      undefined,
      "/",
      "/licenses.html.evil",
      "/video-notes",
    ]) {
      assert.equal(
        isApprovedDocumentationLink(
          { page, tag: "a", attribute: "href" },
          new URL(href),
        ),
        false,
      );
    }
    assert.equal(
      isApprovedDocumentationLink(
        { page: "/licenses.html", tag: "a", attribute: "src" },
        new URL(href),
      ),
      false,
    );
  }
});

test("许可署名例外不放宽到仓库域名、分支、参数、片段或相似域名", () => {
  for (const href of licenseAttributions) {
    for (const address of [
      href.replace("https:", "http:"),
      href.replace("github.com", "github.com.evil.test"),
      href.replace(/(?:blob|tree)\/[a-f0-9]{40}/, "tree/main"),
      `${href}?secret=x`,
      `${href}#fragment`,
      `${href}/extra`,
      "https://github.com/",
    ]) {
      assert.equal(
        isApprovedDocumentationLink(
          { page: "/licenses.html", tag: "a", attribute: "href" },
          new URL(address),
        ),
        false,
      );
    }
  }
});
