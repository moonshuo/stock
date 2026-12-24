export function resolveSource(node, topics) {
  if (node.noteTopicId != null) return topics.find(t => t.id === node.noteTopicId);
  const matches = topics.filter(t => t.title.trim() === node.title.trim());
  return matches.length === 1 ? matches[0] : undefined;
}

export function collectNotes(root, day) {
  const rows = [];
  function visit(node, path, snapshot) {
    const source = [...path, node.title].join(" / ");
    for (const note of node.notes) {
      if (note.date <= day) rows.push({ ...note, source, snapshot });
    }
    if (node.dynamic) {
      for (const [date, saved] of Object.entries(node.dynamic.snapshots)) {
        if (date <= day) saved.children.forEach(child => visit(child, [...path, node.title], date));
      }
    } else node.children.forEach(child => visit(child, [...path, node.title], snapshot));
  }
  if (root) visit(root, []);
  return rows.sort((a,b) => b.date.localeCompare(a.date));
}
