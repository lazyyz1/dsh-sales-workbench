import { createHash, randomBytes } from 'node:crypto';

export const weComCustomerId = (corpId, externalId) =>
  'WECOM-' + createHash('sha256').update(corpId + ':' + externalId).digest('hex').slice(0, 24);
export const isWeComCustomerId = value => typeof value === 'string' && /^WECOM-[a-f0-9]{24}$/.test(value);
export const manualCustomerId = () => 'MANUAL-' + randomBytes(12).toString('hex');
export const isManualCustomerId = value => typeof value === 'string' && /^MANUAL-[a-f0-9]{24}$/.test(value);
export const isManualCustomer = lead => isManualCustomerId(lead?.id) &&
  lead.manualEntry?.origin === 'manual' && !lead.wecom?.externalId && !lead.wecom?.local &&
  !lead.localWeComImported && !lead.feishuPilot;
export const isWorkbenchCustomerId = value => isWeComCustomerId(value) || isManualCustomerId(value);

export const validWeComId = value => typeof value === 'string' && /^[A-Za-z0-9_.@-]{1,128}$/.test(value);
export const isMasterCustomer = lead => Boolean(lead && typeof lead.id === 'string' && !lead.feishuPilot &&
  /^[A-Za-z0-9_.-]{1,128}$/.test(lead.id) && !/^(DEMO|TEST)(?:-|$)/i.test(lead.id));
