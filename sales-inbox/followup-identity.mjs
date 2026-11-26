export function mergeFollowupIdentity(storage, from, to, at) {
  return storage.transaction(() => {
    const files = storage.doc('customer-followup');
    const bindings = storage.doc('customer-followup-bindings');
    const outbox = storage.doc('customer-followup-outbox');
    const tasks = storage.doc('customer-followup-tasks');
    const fromRow = files.get(from);
    const moved = bindings.entries().filter(([key]) => key.startsWith(from + '|'));
    if (!fromRow && !moved.length) return;
    const canonical = files.get(to) || { notes: {}, corrections: {}, actions: [] };
    const links = [];
    for (const [key, binding] of moved) {
      const newKey = to + key.slice(from.length);
      const existing = bindings.get(newKey);
      const { row, ...doc } = binding;
      if (existing) links.push({ from, url: doc.url, documentId: doc.documentId, row: row || null });
      else bindings.set(newKey, { ...doc, formerCustomer: from });
      bindings.delete(key);
    }
    for (const [id, op] of outbox.entries()) if ([from, to].includes(op.customerId) && op.phase !== 'synced') {
      outbox.set(id, { ...op, phase: 'superseded', issue: '客户身份已合并，保留原操作和历史回执' });
    }
    for (const [id, task] of tasks.entries()) if ([from, to].includes(task.customerId) && ['queued', 'running'].includes(task.state)) {
      tasks.set(id, { ...task, state: 'superseded', issue: '客户身份已合并' });
    }
    files.set(to, { ...canonical,
      notes: { ...fromRow?.notes, ...canonical.notes }, corrections: { ...fromRow?.corrections, ...canonical.corrections },
      actions: [...new Map([...(fromRow?.actions || []), ...canonical.actions].map(item => [item.id, item])).values()],
      version: null, inputVersion: null, operationId: null,
      identityHistory: [...(canonical.identityHistory || []), { from, at, version: fromRow?.version || null, documentLinks: links }],
    });
    // Old immutable snapshots and receipts remain keyed by their original customer and version.
  });
}
