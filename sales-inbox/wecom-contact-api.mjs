import { isIP } from 'node:net';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const API = 'https://qyapi.weixin.qq.com/cgi-bin';
const tokenErrors = new Set([42001, 40014]);
const hints = {
  40013: 'CorpID 无效', 40001: 'Secret 无效（或已被重置）',
  60020: '本机出口 IP 未加入该自建应用的「可信 IP」白名单',
  48002: '应用没有「客户联系」权限，需主管理员在客户与上下游里授权', 301002: '没有该接口权限',
};
export const trustedIpFix = '企微管理后台 → 应用管理 → 自建应用 → 企业可信 IP';
export const trustedIpMessage = ip => ip ? '当前出口 IP ' + ip + ' 不在可信 IP 里' : '当前出口 IP 不在可信 IP 里';

export function wecomRejectedIp(message) {
  const candidate = /\bfrom\s+ip\s*[:：]?\s*\[?([0-9a-f:.]+)\]?/i.exec(message || '')?.[1]?.replace(/\.$/, '');
  return isIP(candidate || '') ? candidate.toLowerCase() : undefined;
}
export function matchingClues(contact, follow) {
  const state = typeof follow.state === 'string' && follow.state.trim();
  const channelsNickname = typeof follow.wechat_channels?.nickname === 'string' && follow.wechat_channels.nickname.trim();
  return {
    ...(Array.isArray(contact.follows) && { relations: contact.follows
      .filter(row => Number.isSafeInteger(Number(row.createtime)) && Number(row.createtime) > 0)
      .map(row => ({ memberId: row.userid, createtime: Number(row.createtime), addWay: row.add_way ?? null,
        state: typeof row.state === 'string' ? row.state.trim() : '' })) }),
    name: contact.name, corpName: contact.corpName, remark: follow.remark, description: follow.description,
    remark_corp_name: follow.remark_corp_name, remark_mobiles: follow.remark_mobiles, createtime: Number(follow.createtime) || null,
    ...(state && { state }),
    ...(channelsNickname && { wechatChannels: { nickname: channelsNickname, ...(follow.wechat_channels?.source != null && { source: follow.wechat_channels.source }) } }),
  };
}

export function contactImport(corpId, externalId, contact, first, ownerName, backfill = false) {
  const clues = matchingClues(contact, first);
  const { state } = clues;
  return { action: 'wecom-import', corpId, externalId, name: contact.name, memberId: first.userid, ownerName,
    enteredAt: new Date(Number(first.createtime) * 1000).toISOString(),
    addWay: first.add_way == null ? null : Number(first.add_way), backfill, matchingClues: clues, ...(state && { state }) };
}

export function createWeComContactApi({ corpId, secret, callGapMs = 120 }, { fetchImpl = fetch, sleep = wait, now = Date.now,
  onTrustedIpError } = {}) {
  const gap = Math.max(0, Number(callGapMs));
  let token;
  let called = false;
  async function api(path, query, payload, beforeSend) {
    if (called && gap) await sleep(gap);
    called = true;
    const url = new URL(API + path);
    url.search = new URLSearchParams(query);
    beforeSend?.();
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000), redirect: 'error',
      ...(payload !== undefined && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }) });
    if (!response.ok) throw new Error(`企微 HTTP ${response.status}（${path}）`);
    const data = await response.json();
    if (data.errcode !== 0) {
      const hint = hints[data.errcode];
      const detail = `企微接口失败（${path}）：errcode=${data.errcode} ${data.errmsg || ''}`;
      const egressIp = data.errcode === 60020 ? wecomRejectedIp(data.errmsg) : undefined;
      if (data.errcode === 60020) onTrustedIpError?.(egressIp);
      throw Object.assign(new Error(hint ? `${detail} → ${hint}` : detail), { code: data.errcode, ...(egressIp && { egressIp }) });
    }
    return data;
  }

  async function accessToken() {
    if (!token || token.until <= now()) {
      const body = await api('/gettoken', { corpid: corpId, corpsecret: secret });
      if (!body.access_token) throw new Error('企微未返回 access_token');
      token = { value: body.access_token, until: now() + Math.max(0, (Number(body.expires_in || 7200) - 300) * 1000) };
    }
    return token.value;
  }

  async function get(path, query = {}, payload, beforeSend) {
    try { return await api(path, { ...query, access_token: await accessToken() }, payload, beforeSend); }
    catch (error) {
      if (!tokenErrors.has(error.code)) throw error;
      token = undefined;
      return api(path, { ...query, access_token: await accessToken() }, payload, beforeSend);
    }
  }

  async function detail(id) {
    const follows = [];
    const cursors = new Set();
    let cursor;
    let contact;
    do {
      const data = await get('/externalcontact/get', { external_userid: id, ...(cursor ? { cursor } : {}) });
      contact ||= data.external_contact;
      follows.push(...(data.follow_user ?? []));
      cursor = data.next_cursor;
      if (cursor && cursors.has(cursor)) throw new Error('企微客户详情分页游标重复');
      cursors.add(cursor);
    } while (cursor);
    if (!contact || contact.external_userid !== id) throw new Error('企微未返回客户详情');
    return { name: String(contact.name || '').trim() || '企微客户 ' + id.slice(-6), corpName: contact.corp_name || contact.corp_full_name,
      follows: follows.filter(item => typeof item?.userid === 'string' && item.userid)
        .sort((a, b) => (Number(a.createtime) || Infinity) - (Number(b.createtime) || Infinity) ||
          a.userid.localeCompare(b.userid)) };
  }

  async function memberName(userid) {
    const data = await get('/user/get', { userid });
    return String(data.name || '').trim() || userid;
  }

  return { get, post: (path, payload, beforeSend) => get(path, {}, payload, beforeSend), detail, memberName, accessToken };
}
