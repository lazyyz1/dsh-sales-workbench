// 客户移交记录：老板在企微后台移交（在职继承 / 离职继承）后，同步器会记一条 handoff；工作台里转交的也是 handoff。
// 这里统一整理成按时间从早到晚的列表，给客户列表、客户详情、团队页和飞书总表用。
const person = value => value?.id || value?.name ? { id: value.id || '', name: value.name || '' } : null;

export function customerTransfers(lead) {
  return (lead?.events || []).filter(event => event?.type === 'handoff' && (event.fromOwner || event.toOwner))
    .map(event => ({ id: event.id || '', at: event.handoffAt || event.at || '', from: person(event.fromOwner), to: person(event.toOwner),
      via: event.actor === '企业微信' ? '企微移交' : '工作台转交', by: event.actor === '企业微信' ? '' : event.actor || '',
      ...(event.reason && { reason: event.reason }) }))
    .filter(row => Number.isFinite(Date.parse(row.at)))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const day = at => {
  const date = new Date(at);
  return Number.isFinite(date.getTime()) ? (date.getMonth() + 1) + '/' + date.getDate() : '';
};

// 飞书总表里的一行字：「11/24 杨杨 → 周佳玥（企微移交）」
export function transferText(lead) {
  return customerTransfers(lead).map(row => day(row.at) + ' ' + (row.from?.name || '?') + ' → ' + (row.to?.name || '?') +
    (row.reason ? '（' + row.reason + '）' : row.via === '工作台转交' ? '（工作台转交）' : '')).join('\n');
}
