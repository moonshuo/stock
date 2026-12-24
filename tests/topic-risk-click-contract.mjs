import test from "node:test";
import assert from "node:assert/strict";
import { transformSync } from "esbuild";
import { readFileSync } from "node:fs";
import React from "react";

test("risk details open only on badge click, switch between nodes and toggle closed", async () => {
  const source = readFileSync(new URL("../app/components/RiskLayer.js", import.meta.url), "utf8");
  const { code } = transformSync(source, { loader:"jsx", format:"cjs", jsx:"automatic" });
  const mod = {};
  const states = [];
  let cursor;
  const hooks = {
    useEffect() {}, useRef: () => ({current:null}),
    useState(initial) {
      const i = cursor++;
      if (!(i in states)) states[i] = initial;
      return [states[i], next => { states[i] = typeof next === "function" ? next(states[i]) : next; }];
    }
  };
  const modules = {react:hooks, "react-dom":{createPortal: x => x}, "react/jsx-runtime":await import("react/jsx-runtime")};
  new Function("module","require","innerWidth","innerHeight","document",code)(mod,k => modules[k],1200,800,{});
  function render() {
    cursor = 0;
    const { controls,layer } = mod.exports.useRiskLayer([]);
    return { layer, dialog: React.Children.toArray(controls.props.children).find(c => c.type === "aside") };
  }
  const event = {stopPropagation(){},currentTarget:{getBoundingClientRect:()=>({left:10,bottom:20})}};
  const a = {id:"a",stock_code:"000001",title:"甲"};
  const b = {id:"b",stock_code:"000002",title:"乙"};
  const click = node => render().layer(node).badge.props.onClick(event);
  render().layer(a).handlers?.onMouseEnter?.(event);
  assert.equal(render().dialog, undefined);
  click(a);
  assert.ok(render().dialog);
  click(b);
  assert.ok(render().dialog.props.children[1].props.children.includes(b.stock_code));
  click(b);
  assert.equal(render().dialog, undefined);
});
