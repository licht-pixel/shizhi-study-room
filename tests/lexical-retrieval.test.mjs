import test from "node:test";
import assert from "node:assert/strict";
import { openDatabase } from "../server/db.mjs";
import { queryTerms, queryPlan, topicalText } from "../server/search-text.mjs";
import { retrieve } from "../server/retrieval.mjs";

test("query cleanup preserves real domain words and indexed bigrams", () => {
  for (const word of [
    "时钟",
    "地理",
    "集中式缓存",
    "机器学习",
    "中断向量",
    "所在地",
    "样本方差",
    "原子性",
  ]) {
    assert.ok(topicalText(word).includes(word), word);
    assert.ok(queryTerms(word).includes(word.slice(0, 2)), word);
  }
  assert.ok(queryTerms("为什么机器学习需要样本方差呢？").includes("学习"));
  assert.deepEqual(queryTerms("请问一下，谢谢你"), []);
  const long =
    Array.from({ length: 100 }, (_, i) => `token${i}`).join(" ") + " 字节 补码";
  assert.equal(queryTerms(long).length, 64);
  assert.ok(queryTerms(long).includes("补码"));
  assert.ok(
    queryPlan(
      "我刚开始学习计算机，现在读这本书有一点困惑，希望你按照我的理解程度一步一步带着我弄明白，一个字节到底包含多少位呢？",
    ).focus.includes("字节"),
  );
});

test("long lexical queries recall specific concepts without vectors; scope and negatives stay strict", () => {
  const db = openDatabase(":memory:");
  try {
    db.exec(
      "CREATE TABLE chunk_locations(chunk_id TEXT PRIMARY KEY,page_number INTEGER,block_id TEXT)",
    );
    for (const u of ["alice", "bob"])
      db.prepare("INSERT INTO users VALUES(?,?,?,?,?,0,?)").run(
        u,
        u + "@test.invalid",
        u,
        "hash",
        "user",
        "fixture",
      );
    const bodies = [
      "字节 Byte 由8位二进制数字组成。位 bit 是最小的信息单位，两个字节有16位。",
      "负数的反码是将原码的数值位取反，补码则是在反码的最低位加1。",
      "十进制整数转换为二进制整数采用除2取余数的方法，余数自低位到高位记录。",
      "时钟频率决定处理器节拍，机器学习采用训练样本。地理坐标定位地图。",
    ];
    for (const [doc, u] of [
      ["book", "alice"],
      ["other", "alice"],
      ["private", "bob"],
    ]) {
      db.prepare("INSERT INTO knowledge VALUES(?,?,?,?,?)").run(
        doc,
        u,
        doc,
        bodies.join("\n"),
        "fixture",
      );
      bodies.forEach((body, i) =>
        db
          .prepare("INSERT INTO chunks VALUES(?,?,?,?,?)")
          .run(doc + i, doc, u, i, body),
      );
    }
    const cases = [
      [
        "我刚开始学习计算机，现在读这本书有一点困惑，希望你按照我的理解程度一步一步带着我弄明白，一个字节到底包含多少位呢？",
        1,
      ],
      [
        "我已经看过书了但是还是有点不明白，能不能耐心地一步一步帮助我理解，负数的补码和反码到底应该怎样得到呢？",
        2,
      ],
      [
        "请你详细地讲解一下为什么在程序设计课程的计算机基础知识当中，十进制整数转换为二进制时需要反复做除法并记录余数？",
        3,
      ],
      [
        "现在读这本书有一点困惑，希望你按照我的理解程度一步一步带着我弄明白，时钟频率与处理器节拍有什么关系呢？",
        4,
      ],
      ["字节 Byte", 1],
      ["反码 补码", 2],
      ["除2 余数", 3],
    ];
    for (const [q, expected] of cases) {
      const sources = retrieve(db, "alice", q, 3, {
        mode: "single",
        documentIds: ["book"],
      });
      assert.equal(sources[0]?.chunk, expected, q);
      assert.ok(sources.every((x) => x.doc_id === "book"));
    }
    for (const q of [
      "火星虫洞引擎燃料",
      "为了准备明天的考试我很紧张，能否结合这个教材循序渐进地辅导我，重点是量子纠缠与超导量子比特的退相干？",
    ])
      assert.deepEqual(retrieve(db, "alice", q), [], q);
    assert.deepEqual(
      retrieve(db, "alice", "字节 Byte", 3, {
        mode: "single",
        documentIds: ["private"],
      }),
      [],
    );
    assert.deepEqual(
      new Set(
        retrieve(db, "alice", cases[0][0], 6, {
          mode: "compare",
          documentIds: ["book", "other"],
        }).map((x) => x.doc_id),
      ),
      new Set(["book", "other"]),
    );
  } finally {
    db.close();
  }
});
