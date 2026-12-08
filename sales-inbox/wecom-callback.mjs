import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { RequestError } from './core/request-error.mjs';
import { validWeComId } from './wecom-leads.mjs';

export const wecomEventPath = '/sales/callback/wecom';
const contactChanges = new Set(['add_external_contact', 'edit_external_contact', 'del_external_contact',
  'del_follow_user', 'transfer_fail']);
const memberChanges = new Set(['create_user', 'update_user', 'delete_user']);

// These callbacks are flat XML. Reject nested elements, entity declarations and duplicate fields.
function readXml(value) {
  const root = /^\s*(?:<\?xml [^?]*\?>\s*)?<xml>\s*([\s\S]*?)\s*<\/xml>\s*$/.exec(value);
  if (!root) throw new RequestError(400, '企微回调 XML 格式有误');
  const field = /\s*<([A-Za-z][A-Za-z0-9_]*)>(?:<!\[CDATA\[([\s\S]*?)\]\]>|([^<&]*))<\/\1>\s*/y;
  const result = Object.create(null);
  while (field.lastIndex < root[1].length) {
    const match = field.exec(root[1]);
    if (!match || Object.hasOwn(result, match[1])) throw new RequestError(400, '企微回调字段有误');
    result[match[1]] = match[2] ?? match[3];
  }
  return result;
}

export function decryptWeComCallback(query, encrypted, { token, encodingAESKey, corpId }, at = Date.now()) {
  const stamp = query.get('timestamp') || '';
  const nonce = query.get('nonce') || '';
  const signature = query.get('msg_signature') || '';
  if (!/^\d{1,12}$/.test(stamp) || Math.abs(at - Number(stamp) * 1000) > 600000 ||
      !nonce || nonce.length > 128 || !/^[a-f0-9]{40}$/.test(signature) ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encrypted || '')) throw new RequestError(403, '企微回调验证失败');
  const expected = createHash('sha1').update([token, stamp, nonce, encrypted].sort().join('')).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) throw new RequestError(403, '企微回调签名有误');
  try {
    const key = Buffer.from(encodingAESKey + '=', 'base64');
    const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16)).setAutoPadding(false);
    const plain = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()]);
    const padding = plain.at(-1);
    const end = plain.length - padding;
    if (!padding || padding > 32 || plain.length % 32 || end < 20 ||
        plain.subarray(end).some(byte => byte !== padding)) throw new Error('PKCS#7');
    const messageEnd = 20 + plain.readUInt32BE(16);
    if (messageEnd > end || !plain.subarray(messageEnd, end).equals(Buffer.from(corpId))) throw new Error('ReceiveId');
    return new TextDecoder('utf-8', { fatal: true }).decode(plain.subarray(20, messageEnd));
  } catch (error) {
    throw new RequestError(403, '企微回调解密失败', { cause: error });
  }
}

export function createWeComCallback({ readConfig, enqueue, now = Date.now }) {
  const response = value => new Response(value, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return async request => {
    const { corpId, intake } = readConfig();
    const cfg = intake?.callback;
    if (cfg?.enabled !== true) throw new RequestError(404, '找不到此操作');
    if (!validWeComId(corpId) || !/^[A-Za-z0-9]{1,32}$/.test(cfg.token || '') ||
        !/^[A-Za-z0-9+/]{43}$/.test(cfg.encodingAESKey || '')) throw new RequestError(503, '企微回调配置不完整');
    const query = new URL(request.url).searchParams;
    const decrypt = cipher => decryptWeComCallback(query, cipher, { ...cfg, corpId }, now());
    if (request.method === 'GET') return response(decrypt(query.get('echostr')));
    if (request.method !== 'POST') throw new RequestError(405, '操作方式不支持');
    const xml = readXml(decrypt(readXml(await request.text()).Encrypt));
    if (xml.ToUserName !== corpId) throw new RequestError(403, '企微回调企业不匹配');
    const contact = xml.Event === 'change_external_contact' && contactChanges.has(xml.ChangeType);
    const member = xml.Event === 'change_contact' && memberChanges.has(xml.ChangeType);
    if (contact || member) {
      const externalId = contact ? xml.ExternalUserID : undefined;
      const memberId = xml.UserID;
      const occurred = Number(xml.CreateTime);
      if (!validWeComId(memberId) || (contact && !validWeComId(externalId)) ||
          !Number.isSafeInteger(occurred) || occurred <= 0) throw new RequestError(400, '企微事件资料有误');
      const id = createHash('sha256').update(JSON.stringify([corpId, xml.ChangeType, occurred, memberId,
        externalId, xml.Source, xml.NewUserID, xml.FailReason, ...(xml.State ? [xml.State] : [])])).digest('hex');
      enqueue({ id, corpId, type: xml.ChangeType, externalId, memberId, newMemberId: xml.NewUserID,
        name: xml.Name, reason: xml.FailReason, occurred,
        ...(xml.Source && { source: xml.Source }), ...(xml.State && { state: xml.State }) });
    }
    return response('success');
  };
}
