import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sampleCard } from "./helpers/knowledge-card-export.mjs";

test("卡片总览：加载、空态、失败重试、完整阅读、分页和离线导出", async t => {
  const vite = await createServer({configFile:false,optimizeDeps:{noDiscovery:true,include:[],entries:[]},plugins:[react()],server:{middlewareMode:true,hmr:false,watch:null},appType:"custom"});
  t.after(() => vite.close());
  const { KnowledgeCardLibraryView } = await vite.ssrLoadModule("/src/pages/KnowledgeCards.jsx");
  const { knowledgeCardsHtml } = await vite.ssrLoadModule("/src/components/knowledge-card-export.jsx");
  const render = props => renderToStaticMarkup(React.createElement(KnowledgeCardLibraryView, props));
  assert.match(render({loading:true}), /正在整理你的卡片/);
  assert.match(render({data:{cards:[],total:0,conversation_count:0}}), /还没有知识卡片|下载空白模板/);
  assert.match(render({error:"网络异常"}), /role="alert".*?卡片暂未读取成功/);
  assert.match(render({error:"网络异常"}), /重新读取/);
  const cards = Array.from({length:23}, (_, i) => ({id:"c"+i,conversation_id:"d"+i,conversation_title:"对话"+i,goal:"学习目标"+i,created_at:"2026-10-06T08:00:00Z",card:{...sampleCard,title:"卡片"+i}}));
  const html = render({data:{cards,total:23,conversation_count:23,unreadable_count:1},error:"网络异常"});
  for (const value of ["知识卡片详情","搜索知识卡片","按来源对话筛选","返回原对话","导出全部（23）","导出本张","来源","是什么","换个说法","抓住这几点","自拟小例子","怎么用在本题","容易混淆","自己试试","刷新失败","未纳入计数","第 1 / 2 页"]) assert.ok(html.includes(value), value);
  assert.equal((html.match(/class="knowledge-library-item/g)||[]).length, 21, "20 个索引项及其父容器");
  assert.doesNotMatch(html, /SECRET_REVIEWED_SOLUTION|SECRET_TOKEN|classNameName/);
  const exported = knowledgeCardsHtml([{...sampleCard,original_goal:"原题甲",conversation_title:"对话甲"},{...sampleCard,original_goal:"原题乙",conversation_title:"对话乙"}]);
  for (const value of ["原题甲","原题乙","对话甲","对话乙","script-src &#x27;none&#x27;"]) assert.ok(exported.includes(value), value);
  assert.doesNotMatch(exported, /SECRET_REVIEWED_SOLUTION|SECRET_TOKEN/);
});
