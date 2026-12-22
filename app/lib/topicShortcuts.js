// Resolve the browser platform, which can differ from the machine running Next.js.
export function topicShortcuts(browser) {
  const platform = browser?.userAgentData?.platform || browser?.platform || browser?.userAgent || "";
  const mac = /mac|iphone|ipad|ipod/i.test(platform);
  const mod = mac ? "Meta" : "Control";
  const bindings = {
    child: ["Tab"],
    sibling: ["Enter"],
    edit: mac ? ["Meta+Enter", "F2"] : ["F2"],
    delete: mac ? ["Backspace", "Delete"] : ["Delete"],
    cancel: ["Escape"],
    undo: [mod + "+Z"],
    redo: mac ? ["Meta+Shift+Z"] : ["Control+Y", "Control+Shift+Z"],
    copy: [mod + "+C"],
    cut: [mod + "+X"],
    paste: [mod + "+V"],
  };
  const names = mac
    ? { Meta: "⌘", Shift: "⇧", Enter: "Return", Backspace: "⌫", Delete: "⌦", Escape: "Esc" }
    : { Control: "Ctrl", Escape: "Esc" };
  const labels = {};
  const commands = new Map();
  for (const [action, combos] of Object.entries(bindings)) {
    labels[action] = combos.map(combo => {
      commands.set(combo, action);
      return combo.split("+").map(key => names[key] || key).join(mac ? " " : " + ");
    });
  }
  function resolve(e) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey) return;
    const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
    const combo = [e.metaKey && "Meta", e.ctrlKey && "Control", e.shiftKey && "Shift", key]
      .filter(Boolean).join("+");
    return commands.get(combo);
  }
  return { system: mac ? "macOS" : /win/i.test(platform) ? "Windows" : "Ctrl", labels, resolve };
}
