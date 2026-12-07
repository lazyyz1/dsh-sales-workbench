export const auditLimit = 50;

export function appendAudit(crmV2, entry) {
  return [entry, ...(Array.isArray(crmV2.audit) ? crmV2.audit : [])].slice(0, auditLimit);
}
