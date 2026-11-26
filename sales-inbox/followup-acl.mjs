const isMember = (candidate, identities) => identities.some(member =>
  candidate.member_id === member.member_id && candidate.member_type === member.member_type);
const writer = member => ['edit', 'full_access'].includes(member.perm) && member.perm_type === 'container';
const wiki = token => ({ type: 'wiki', token });

export async function reconcileFollowupAcl({ api, binding, target, owner, parent, verified, membersFor, active, now, formerOwners }) {
  const former = [...new Set([...(binding.acl?.former || []), binding.owner, ...formerOwners])].filter(id => id && id !== owner);
  const issues = new Set();
  const record = { at: new Date(now()).toISOString(), former, owner, parent, resources: [] };
  async function attempt(reason, action) {
    try { return await action(); }
    catch { issues.add(reason); }
  }
  const resources = [binding, ...(binding.ledger?.pages || [])].flatMap(doc => [wiki(doc.nodeToken), { type: 'docx', token: doc.documentId }]);
  const identities = new Map(former.map(id => [id, membersFor(id)]));
  const incoming = membersFor(owner);
  if ([...identities.values()].some(list => !list.length) || !incoming.length) issues.add('负责人飞书身份待核对');

  for (const resource of resources) {
    const listed = await attempt('无法读取档案协作者', () => api.members(resource));
    for (const member of listed || []) {
      if (![...identities.values()].some(list => isMember(member, list))) continue;
      active();
      await attempt('原负责人分享权限收回失败', () => api.revoke(resource, member));
    }
  }

  let moved = verified.parent_node_token === parent;
  if (parent && !moved && target.allowMove && verified.parent_node_token === binding.parent) {
    active();
    const node = await attempt('原档案目录移动待核对', async () => {
      await api.move(target.space, binding.nodeToken, parent);
      return api.node(binding.nodeToken);
    });
    moved = node?.parent_node_token === parent && node?.obj_token === binding.documentId && String(node?.space_id) === target.space;
  }
  if (!moved) issues.add('原档案仍未移动到新负责人目录');
  record.moved = moved;

  const main = wiki(binding.nodeToken);
  const fromDirectory = binding.acl?.fromDirectory || binding.parent;
  record.fromDirectory = fromDirectory;
  for (const token of new Set([fromDirectory, parent, target.rootNode].filter(Boolean))) {
    const directory = wiki(token);
    const listed = await attempt('无法核对父目录继承权限', () => api.members(directory));
    const inherited = Object.fromEntries(former.map(id => [id, (listed || []).some(member =>
      member.perm_type === 'container' && isMember(member, identities.get(id)))]));
    if ((token === parent || token === target.rootNode || !moved) && Object.values(inherited).some(Boolean)) {
      issues.add('目录继承仍可能允许原负责人访问');
    }
    record.resources.push({ ...directory, directory: true, inherited, verified: Boolean(listed) });
  }

  for (const resource of resources) {
    const listed = await attempt('无法读回档案协作者', () => api.members(resource));
    const shared = await attempt('无法核对档案链接分享设置', () => api.linkSharing(resource));
    if (shared !== 'closed') issues.add(shared ? '档案链接仍可通过分享访问' : '档案链接分享状态待核对');
    const formerAccess = {};
    for (const id of former) {
      if (listed?.some(member => isMember(member, identities.get(id)))) issues.add('原负责人仍在档案协作者列表');
      const access = await attempt('原负责人旧链接访问待验证', () => api.probeAccess(resource, id));
      formerAccess[id] = access || 'unverified';
      if (access !== 'denied') issues.add(access === 'allowed' ? '原负责人仍可打开旧链接' : '原负责人旧链接访问待验证');
    }
    record.resources.push({ ...resource, shared, formerAccess });
  }

  const collaborators = await attempt('无法核对新负责人的档案权限', () => api.members(main));
  const existing = collaborators?.find(member => member.perm_type === 'container' && isMember(member, incoming));
  if (parent && incoming.length && collaborators && !writer(existing || {})) {
    active();
    await attempt('无法授予新负责人档案编辑权限', () => api.grant(main, existing || incoming[0], Boolean(existing)));
  }
  const granted = await attempt('无法读回新负责人的档案权限', () => api.members(main));
  record.granted = Boolean(granted?.some(member => isMember(member, incoming) && writer(member)));
  if (!record.granted) issues.add('新负责人档案编辑权限待确认');
  return { ...record, status: issues.size ? 'acl-review-needed' : 'verified', issues: [...issues] };
}
