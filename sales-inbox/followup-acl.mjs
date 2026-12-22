const isMember = (candidate, identities) => identities.some(member =>
  candidate.member_id === member.member_id && candidate.member_type === member.member_type);
const writer = (member, resource) => ['edit', 'full_access'].includes(member.perm) &&
  (resource.type === 'docx' || member.perm_type === 'container');
const wiki = token => ({ type: 'wiki', token });

export async function confirmEditor(api, resource, identities, active, allowGrant = true) {
  if (!identities.length) return false;
  const list = await api.members(resource);
  const found = rows => rows.some(m => isMember(m, identities) && writer(m,resource));
  if (found(list)) return true;
  if (!allowGrant) return false;
  const existing = list.find(m => isMember(m,identities) && (resource.type === 'docx' || m.perm_type === 'container'));
  active();
  await api.grant(resource, existing || identities[0], Boolean(existing));
  return found(await api.members(resource));
}

export async function reconcileFollowupAcl({ api, binding, target, owner, parent, verified, membersFor, active, now, formerOwners,
  isCurrentMember = () => false, isPlaceholder = () => false, retainedDepartmentEditor = null }) {
  const former = [...new Set([...(binding.acl?.former || []), binding.owner, ...formerOwners])]
    .filter(id => id && id !== owner && !id.startsWith('unclaimed-') && !isPlaceholder(id));
  const issues = new Set();
  const record = { at: new Date(now()).toISOString(), former, owner, parent, resources: [],
    moved:false, granted:false, directoryVerified:false, documentVerified:false, formerVerified:false };
  const finish = () => ({ ...record, status: issues.size ? 'acl-review-needed' : 'verified', issues: [...issues] });
  async function attempt(reason, action) {
    try { return await action(); }
    catch { issues.add(reason); }
  }
  const resources = [binding, ...(binding.ledger?.pages || [])].flatMap(doc => [wiki(doc.nodeToken), { type: 'docx', token: doc.documentId }]);
  const identities = new Map(former.map(id => [id, membersFor(id)]));
  // An organization link is read-only. It must not confer editing rights or
  // substitute for proof that a departed employee has lost access.
  const inheritedRisk = (member,id) => member.perm_type === 'container' && isMember(member,identities.get(id)) &&
    !(member.perm === 'view' && isCurrentMember(id));
  async function sharing(resource) {
    const value = await attempt('无法核对档案链接分享设置', () => api.linkSharing(resource));
    if (value !== 'closed' && value !== 'tenant_readable')
      issues.add(value ? '档案链接分享访问超出组织内只读范围或无法识别' : '档案链接分享状态待核对');
    return value;
  }
  const incoming = membersFor(owner);
  if ([...identities.values()].some(list => !list.length) || !incoming.length) issues.add('负责人飞书身份待核对');
  if (!parent || parent === target.rootNode) issues.add('接手人个人目录尚未核实');
  if (verified.parent_node_token !== parent && (!target.allowMove || verified.parent_node_token !== binding.parent))
    issues.add('原档案仍未移动，需核对原位置或移动权限');
  if (issues.size) return finish();
  // An existing directory may contain other customers. Do not grant broad access to it.
  record.directoryVerified = Boolean(await attempt('接手人目录编辑权限待读回', async () =>
    await confirmEditor(api,wiki(parent),incoming,active,false) ||
    await api.probeAccess(wiki(parent),owner,'edit') === 'allowed'));
  if (!record.directoryVerified) {
    issues.add('接手人目录编辑权限待确认');
    return finish();
  }
  for (const page of binding.ledger?.pages || []) {
    const node = await attempt('续页身份待核对', () => api.node(page.nodeToken));
    if (node?.obj_token !== page.documentId || node?.parent_node_token !== binding.nodeToken ||
        String(node?.space_id) !== target.space) issues.add('续页已改变，保留原件');
  }
  if (issues.size) return finish();
  // Check inherited access and link exposure before any grant or move. The
  // post-move checks below still verify actual access after inheritance changes.
  for (const token of new Set([parent,target.rootNode].filter(Boolean))) {
    const listed = await attempt('无法核对父目录继承权限', () => api.members(wiki(token)));
    if (!Array.isArray(listed)) issues.add('目录协作者待核对');
    else if (listed.some(m => former.some(id => inheritedRisk(m,id))))
      issues.add('目录继承仍可能允许原负责人访问');
  }
  for (const resource of [...resources,wiki(parent),...(target.rootNode ? [wiki(target.rootNode)] : [])]) {
    await sharing(resource);
  }
  if (issues.size) return finish();
  for (const resource of resources) {
    const editable = await attempt('接手人编辑权限申请失败', () => confirmEditor(api,resource,incoming,active));
    if (!editable) issues.add(resource.type === 'docx' ? '接手人正文编辑权限未确认' : '接手人节点编辑权限未确认');
  }
  if (issues.size) return finish();
  record.granted = true;
  const currentNode = await attempt('移动前原档案无法核实', () => api.node(binding.nodeToken));
  if (!currentNode || currentNode.obj_token !== binding.documentId || String(currentNode.space_id) !== target.space ||
      currentNode.parent_node_token !== verified.parent_node_token) {
    issues.add('原档案身份或位置有变化'); return finish();
  }
  if (currentNode.parent_node_token !== parent) {
    active();
    try { await api.move(target.space, binding.nodeToken, parent); }
    catch { /* A lost response still requires a readback before retrying. */ }
  }
  const node = await attempt('无法读回档案位置', () => api.node(binding.nodeToken));
  const moved = node?.parent_node_token === parent && node?.obj_token === binding.documentId &&
    node.node_token === binding.nodeToken && String(node.space_id) === target.space;
  if (!moved) { issues.add('原档案仍未移动到新负责人目录'); return finish(); }
  record.moved = true;
  record.documentVerified = true;
  for (const resource of resources) {
    const editable = await attempt('移动后接手人权限待读回', () => confirmEditor(api,resource,incoming,active,false));
    if (!editable) { record.granted = false; issues.add('移动后接手人编辑权限待确认'); }
  }
  if (!record.granted) return finish();

  for (const resource of resources) {
    const listed = await attempt('无法读取档案协作者', () => api.members(resource));
    for (const member of listed || []) {
      if (![...identities.values()].some(list => isMember(member, list))) continue;
      active();
      await attempt('原负责人分享权限收回失败', () => api.revoke(resource, member));
    }
  }

  const fromDirectory = binding.acl?.fromDirectory || binding.parent;
  record.fromDirectory = fromDirectory;
  for (const token of new Set([fromDirectory, parent, target.rootNode].filter(Boolean))) {
    const directory = wiki(token);
    const listed = await attempt('无法核对父目录继承权限', () => api.members(directory));
    const inherited = Object.fromEntries(former.map(id => [id, (listed || []).some(member => inheritedRisk(member,id))]));
    if (token===parent || token===target.rootNode) await sharing(directory);
    if ((token === parent || token === target.rootNode || !moved) && Object.values(inherited).some(Boolean)) {
      issues.add('目录继承仍可能允许原负责人访问');
    }
    record.resources.push({ ...directory, directory: true, inherited, verified: Boolean(listed) });
  }

  let organizationReadable = true;
  for (const resource of resources) {
    const listed = await attempt('无法读回档案协作者', () => api.members(resource));
    const shared = await sharing(resource);
    if (shared !== 'tenant_readable') organizationReadable = false;
    const formerAccess = {}, formerActions = {};
    for (const id of former) {
      if (listed?.some(member => isMember(member, identities.get(id)))) issues.add('原负责人仍在档案协作者列表');
      const action = shared === 'tenant_readable' && isCurrentMember(id) ? 'edit' : 'view';
      if (id===retainedDepartmentEditor && action==='edit' &&
          listed?.some(m=>m.member_type==='wikispaceid' && m.member_id===target.space && m.perm==='edit')) {
        formerActions[id]='edit';
        formerAccess[id]='retained-department-editor';
        record.departmentException=true;
        continue;
      }
      formerActions[id] = action;
      const access = await attempt('原负责人旧链接访问待验证', () => api.probeAccess(resource, id, action));
      formerAccess[id] = access || 'unverified';
      if (access !== 'denied') issues.add(action === 'edit' ?
        (access === 'allowed' ? '原负责人仍可编辑原档案' : '原负责人编辑权限待验证') :
        (access === 'allowed' ? '原负责人仍可打开旧链接' : '原负责人旧链接访问待验证'));
    }
    record.resources.push({ ...resource, shared, formerAccess, formerActions });
  }

  record.organizationReadable = organizationReadable;
  record.formerVerified = !issues.size && !record.departmentException;
  return finish();
}
