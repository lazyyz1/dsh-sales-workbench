import { createHash } from 'node:crypto';

export const weComCustomerId = (corpId, externalId) =>
  'WECOM-' + createHash('sha256').update(corpId + ':' + externalId).digest('hex').slice(0, 24);
export const validWeComId = value => typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value);
export const isMasterCustomer = lead => Boolean(lead && typeof lead.id === 'string' && !lead.feishuPilot &&
  /^[A-Za-z0-9_.-]{1,128}$/.test(lead.id) && !/^(DEMO|TEST)(?:-|$)/i.test(lead.id));
