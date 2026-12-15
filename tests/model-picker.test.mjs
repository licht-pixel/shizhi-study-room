import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transform } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Exercise the same JSX component without a browser, account, key, or model request.
const compiled = await transform(
  readFileSync(
    new URL("../src/components/ModelPicker.jsx", import.meta.url),
    "utf8",
  ),
  { loader: "jsx", jsx: "automatic", format: "esm" },
);
const code = compiled.code.replaceAll(
  '"react/jsx-runtime"',
  JSON.stringify(import.meta.resolve("react/jsx-runtime")),
);
const { ModelPicker } = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
);
function nodes(node, type) {
  if (!node || typeof node !== "object") return [];
  return [
    ...(node.type === type ? [node] : []),
    ...[node.props?.children]
      .flat(Infinity)
      .flatMap((child) => nodes(child, type)),
  ];
}
const models = [
  "gpt-5.5",
  ...Array.from({ length: 10 }, (_, i) => `relay-model-${i}`),
];

test("原模型已有值时，下拉仍包含全部11个模型而非过滤结果", () => {
  const props = { models, value: "gpt-5.5", onChange() {} };
  const tree = ModelPicker(props);
  const select = nodes(tree, "select")[0];
  assert.equal(select.props.disabled, false);
  assert.equal(select.props.value, "gpt-5.5");
  assert.deepEqual(
    nodes(select, "option")
      .slice(1)
      .map((x) => x.props.value),
    models,
  );
  const html = renderToStaticMarkup(createElement(ModelPicker, props));
  assert.match(html, /<select/);
  assert.doesNotMatch(html, /<datalist|list="models-list"/);
  assert.match(html, /<option value="gpt-5.5" selected=""/);
  assert.match(html, /展开选择/);
});
test("选择模型同步到提交字段，并且只有一个model表单字段", () => {
  let value = "gpt-5.5";
  const props = () => ({
    models,
    value,
    onChange(next) {
      value = next;
    },
  });
  nodes(ModelPicker(props()), "select")[0].props.onChange({
    target: { value: "relay-model-9" },
  });
  const tree = ModelPicker(props());
  assert.equal(nodes(tree, "input")[0].props.value, "relay-model-9");
  assert.equal(nodes(tree, "select")[0].props.value, "relay-model-9");
  const html = renderToStaticMarkup(createElement(ModelPicker, props()));
  assert.equal((html.match(/name="model"/g) || []).length, 1);
});
test("自定义模型不在目录也可输入，不被强制替换", () => {
  let value = "gpt-5.5";
  const props = () => ({
    models,
    value,
    onChange(next) {
      value = next;
    },
  });
  nodes(ModelPicker(props()), "input")[0].props.onChange({
    target: { value: "custom/new-model" },
  });
  const tree = ModelPicker(props());
  assert.equal(nodes(tree, "input")[0].props.value, "custom/new-model");
  assert.equal(nodes(tree, "select")[0].props.value, "");
  assert.equal(nodes(tree, "option").length, 12);
});
test("检测前/检测中下拉明确禁用，手动字段保留已选模型", () => {
  for (const props of [
    { models: [], value: "existing", detecting: false, onChange() {} },
    { models, value: "existing", detecting: true, onChange() {} },
  ]) {
    const tree = ModelPicker(props);
    assert.equal(nodes(tree, "select")[0].props.disabled, true);
    assert.equal(nodes(tree, "input")[0].props.value, "existing");
    assert.equal(nodes(tree, "input")[0].props.disabled, undefined);
  }
});
test("目录文本按文本转义，不解析为HTML", () => {
  const html = renderToStaticMarkup(
    createElement(ModelPicker, {
      models: ["<img src=x onerror=alert(1)>"],
      value: "",
      onChange() {},
    }),
  );
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
});
