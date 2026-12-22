import assert from "node:assert/strict";
import { test } from "node:test";
import { topicShortcuts } from "../app/lib/topicShortcuts.js";

const mac = topicShortcuts({ platform: "MacIntel" });
const win = topicShortcuts({ userAgentData: { platform: "Windows" }, platform: "MacIntel" });

test("platform detection and labels use the client OS", () => {
  assert.equal(mac.system, "macOS");
  assert.equal(win.system, "Windows");
  assert.equal(topicShortcuts({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)" }).system, "macOS");
  assert.equal(topicShortcuts({ platform: "Win32" }).system, "Windows");
  assert.equal(topicShortcuts({userAgentData:{platform:"macOS"}}).system, "macOS");
  assert.equal(mac.labels.undo[0], "⌘ Z");
  assert.equal(win.labels.undo[0], "Ctrl + Z");
  assert.equal(mac.labels.sibling[0], "Return");
  assert.equal(win.labels.sibling[0], "Enter");
});

test("platform shortcuts do not intercept the other OS modifier", () => {
  for (const [set, modifier, other] of [[mac, "metaKey", "ctrlKey"], [win, "ctrlKey", "metaKey"]]) {
    for (const [key, action] of Object.entries({z:"undo", c:"copy", x:"cut", v:"paste"})) {
      assert.equal(set.resolve({key, [modifier]:true}), action);
      assert.equal(set.resolve({key, [other]:true}), undefined);
    }
    assert.equal(set.resolve({key:"Z", [modifier]:true, shiftKey:true}), "redo");
    assert.equal(set.resolve({key:"v", [modifier]:true, shiftKey:true}), undefined);
  }
  assert.equal(mac.resolve({key:"Enter",metaKey:true}), "edit");
  assert.equal(mac.resolve({key:"Backspace"}), "delete");
  assert.equal(win.resolve({key:"Backspace"}), undefined);
  assert.equal(win.resolve({key:"y",ctrlKey:true}), "redo");
  assert.equal(mac.resolve({key:"y",metaKey:true}), undefined);
});

test("IME composition, modified keys and already handled events stay untouched", () => {
  for (const set of [mac,win]) {
    for (const [key, action] of Object.entries({Tab:"child",Enter:"sibling",F2:"edit",Escape:"cancel",Delete:"delete"})) {
      assert.equal(set.resolve({key}), action);
      for (const guard of [{isComposing:true},{keyCode:229},{altKey:true},{defaultPrevented:true},{shiftKey:true}]) {
        assert.equal(set.resolve({key,...guard}), undefined);
      }
    }
  }
});
