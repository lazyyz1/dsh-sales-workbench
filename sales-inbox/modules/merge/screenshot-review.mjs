import { createHash } from 'node:crypto';
import { isMasterCustomer } from '../../customer-master.mjs';
import { customerTenant } from '../mobile-api/shared.mjs';

function customerTitles(customer) {
  return [customer.name, customer.wecom?.name, customer.wecom?.remark ?? customer.remark]
    .map(value => typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase() : '');
}

// -> 保留原始 JSON 字符串字面量，再由单字段 JSON.parse 解码，避免孤立 UTF-16 代理项在 SQLite ->> 中失真。
function textField(path) {
  return `CASE coalesce(json_type(body, '${path}'), 'null')
    WHEN 'text' THEN body->'${path}' WHEN 'null' THEN NULL ELSE '""' END`;
}

function decodeJsonText(raw) {
  return raw === null ? null : JSON.parse(raw);
}

const nameCandidates = `SELECT id, owner_id, ${textField('$.name')} AS name,
    ${textField('$.wecom.name')} AS wecomName, ${textField('$.wecom.remark')} AS wecomRemark,
    ${textField('$.remark')} AS remark, ${textField('$.tenantKey')} AS tenantKey,
    (body->>'$.feishuPilot') NOT IN (0, '') AS feishuPilot, ${textField('$.owner.id')} AS ownerId
  FROM customers WHERE body->>'$.wecom.corpId' = ? AND id <> ? AND json_type(body, '$.id') = 'text'`;

function ambiguousName(db, customer, tenant, ownerTenantFor) {
  const titles = new Set(customerTitles(customer).filter(Boolean));
  if (!titles.size) return false;
  for (const row of db.prepare(nameCandidates).iterate(customer.wecom.corpId, customer.id)) {
    if (!isMasterCustomer(row)) continue;
    const candidate = {
      name: decodeJsonText(row.name),
      remark: decodeJsonText(row.remark),
      wecom: { name: decodeJsonText(row.wecomName), remark: decodeJsonText(row.wecomRemark) },
      tenantKey: decodeJsonText(row.tenantKey),
      owner: { id: decodeJsonText(row.ownerId) },
    };
    if (customerTitles(candidate).some(title => titles.has(title)) && customerTenant(candidate, ownerTenantFor) === tenant) {
      return true;
    }
  }
  return false;
}

export function titleFingerprint(customer) {
  return createHash('sha256').update(JSON.stringify(customerTitles(customer))).digest('hex');
}

export function reviewScreenshot(db, customer, original, actor) {
  return { name: customer.name, remark: customer.wecom.remark ?? customer.remark,
    titlesChanged: titleFingerprint(customer) !== original,
    ambiguousName: ambiguousName(db, customer, actor.tenantId, actor.ownerTenantFor) };
}
