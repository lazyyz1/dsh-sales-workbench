export const FORBIDDEN_PLAYBOOK_BLOCK_TYPES = new Set([
  31, 32, 27, 23, 18, 30, 36, 999, 29, 26, 33,
  'table', 'table_cell', 'image', 'file', 'bitable', 'sheet', 'synced_block',
  'source_synced', 'reference_synced', 'mindnote', 'iframe', 'view',
]);
const forbidden = block => {
  const type = String(block.block_type).toLowerCase();
  return FORBIDDEN_PLAYBOOK_BLOCK_TYPES.has(type) || FORBIDDEN_PLAYBOOK_BLOCK_TYPES.has(Number(type)) ||
    Object.keys(block).some(key => FORBIDDEN_PLAYBOOK_BLOCK_TYPES.has(key));
};

export class PlaybookDocTreeError extends Error {
  constructor(code, reason) {
    super(reason);
    this.name = 'PlaybookDocTreeError';
    this.code = code;
    this.reason = reason;
    this.syncStatus = 'format_review_needed';
  }
}

export function blockText(block) {
  if (typeof block?.text === 'string') return block.text;
  const rich = Object.values(block ?? {}).find(field => Array.isArray(field?.elements));
  return rich?.elements.map(el => el?.text_run?.content ?? el?.equation?.content ?? '').join('') ?? '';
}

const fail = (code, reason) => ({ ok: false, treeVerified: false, code, reason });

export function verifyDocBlocks(documentId, blocks, { maxDepth = 32, maxBlocks = 5000 } = {}) {
  if (!Array.isArray(blocks) || !Number.isSafeInteger(maxBlocks) || blocks.length > maxBlocks ||
      !Number.isSafeInteger(maxDepth) || maxDepth < 0) return fail('BLOCK_LIMIT', '文档块数或校验边界异常');
  const byId = new Map();
  for (const block of blocks) {
    const id = block?.block_id;
    if (typeof id !== 'string' || !id.trim() || id.includes('\0')) return fail('INVALID_BLOCK_ID', '块编号无效');
    if (byId.has(id)) return fail('DUPLICATE_BLOCK_ID', '块编号重复');
    byId.set(id, block);
  }
  const root = byId.get(documentId);
  // Real Feishu docx omits `children` on a newly created empty page root block.
  const emptyPageRoot = blocks.length === 1 && root?.block_type === 1 &&
    root.page != null && typeof root.page === 'object' && root.children === undefined;
  const rootChildren = emptyPageRoot ? [] : root?.children;
  if (!root || !Array.isArray(rootChildren) || (root.parent_id != null && root.parent_id !== ''))
    return fail('INVALID_ROOT', '根块或根级顺序无效');

  // Check every edge, including disconnected components and excluded containers.
  for (const block of blocks) {
    if (block.children === undefined) continue;
    if (!Array.isArray(block.children)) return fail('INVALID_CHILDREN', '子块列表无效');
    const siblings = new Set();
    for (const id of block.children) {
      if (!byId.has(id)) return fail('MISSING_CHILD', '引用块缺失');
      if (siblings.has(id)) return fail('DUPLICATE_CHILD', '子块引用重复');
      siblings.add(id);
      if (id === documentId || id === block.block_id || byId.get(id).parent_id !== block.block_id)
        return fail('INVALID_PARENT', '父子关系不一致或存在环');
    }
  }

  const visited = new Set(), order = [], stack = [[root, 0, false]];
  let maxDepthReached = 0;
  while (stack.length) {
    const [block, depth, excluded] = stack.pop();
    if (visited.has(block.block_id)) return fail('BLOCK_CYCLE', '重复访问文档块');
    if (depth > maxDepth) return fail('DEPTH_LIMIT', '文档层级超限');
    visited.add(block.block_id);
    maxDepthReached = Math.max(maxDepthReached, depth);
    const skip = excluded || forbidden(block);
    if (depth) order.push([block, skip]);
    for (let i = (block.children?.length ?? 0) - 1; i >= 0; i--)
      stack.push([byId.get(block.children[i]), depth + 1, skip]);
  }
  // With a single parent per reachable block, any remaining cycle is disconnected.
  if (visited.size !== blocks.length) return fail('UNREACHABLE_BLOCK', '存在孤立块或断开的环');

  const orderedBlocks = [], prunedBlocks = [];
  for (const [raw, skip] of order) {
    const block = { id: raw.block_id, parent: raw.parent_id, type: raw.block_type, text: blockText(raw), raw };
    orderedBlocks.push(block);
    if (!skip) prunedBlocks.push(block);
  }
  return { ok: true, treeVerified: true, rootChildren, byId, allBlocksById: byId,
    orderedBlocks, prunedBlocks, maxDepthReached };
}
