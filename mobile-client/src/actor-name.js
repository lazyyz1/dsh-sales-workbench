// Only display an internal actor's name when an already authorized record
// matches the ID. A previous owner must not be relabeled as the current owner.
export function resolveAgentName(actor, agents = []) {
  const value = typeof actor === 'string' ? actor.trim() : '';
  if (!value) return '未知操作人';
  const name = Array.isArray(agents) && agents.find(item =>
    item?.id === value && typeof item.name === 'string' && item.name.trim() && !/^P-/i.test(item.name.trim()))?.name;
  return name ? name.trim() : /^P-/i.test(value) ? '未知操作人' : value;
}

export function timelineActor(event, customer, viewer) {
  const actor = event.actorName || event.actor;
  if (!actor) return '未记录操作人';
  return resolveAgentName(actor,[{id:customer?.ownerId,name:customer?.ownerName},viewer]);
}
