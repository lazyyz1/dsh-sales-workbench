import { validChatId } from './feishu-notify.mjs';
import { RequestError } from './core/request-error.mjs';

// 公司两条业务线。一个销售只属于一条线；新客提醒和日报按销售所属的线发到对应飞书群。
export const businessLineNames = Object.freeze({ b: 'B 端', c: 'C 端' });
export const businessLineIds = Object.freeze(Object.keys(businessLineNames));
export const validBusinessLine = value => typeof value === 'string' && Object.hasOwn(businessLineNames, value);

export function lineChatIds(notify) {
  const rows = notify?.feishu?.lineChatIds;
  return Object.fromEntries(businessLineIds.map(id => [id, validChatId(rows?.[id]) ? rows[id] : '']));
}

export function createBusinessLines({ storage, readSyncConfig }) {
  const people = storage.doc('sales-business-lines');
  function lineOf(personId) {
    if (typeof personId !== 'string' || !personId) return '';
    const line = people.get(personId)?.line;
    return validBusinessLine(line) ? line : '';
  }
  function setLine(personId, line) {
    if (typeof personId !== 'string' || !personId) throw new RequestError(400, '请选择人员');
    if (line !== '' && !validBusinessLine(line)) throw new RequestError(400, '业务线只能选 B 端或 C 端');
    if (line) people.set(personId, { line });
    else people.delete(personId);
  }
  const groups = () => lineChatIds(readSyncConfig().notify);
  const since = () => {
    const at = readSyncConfig().notify?.feishu?.lineChatIdsAt;
    return Number.isFinite(Date.parse(at)) ? at : '';
  };
  // 销售有业务线且该线配了群，就发该线的群；否则用默认群兜底
  const chatFor = (personId, fallback = '') => groups()[lineOf(personId)] || fallback;
  const routed = () => Object.values(groups()).some(Boolean);
  return { lineOf, setLine, groups, since, chatFor, routed };
}
