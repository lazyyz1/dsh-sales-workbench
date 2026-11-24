import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RequestError } from './core/request-error.mjs';
import { collectorStatuses, isNewerVersion, maxPackageBytes, normalFreshness, normalInterval, packageHashPattern, urgentFreshness, urgentInterval, versionPattern } from './collector/protocol.mjs';
import { addCollectorConfig } from './collector/zip.mjs';

const pairingLifetime = 15 * 60000;
const keyPattern = /^[A-Za-z0-9_-]{43}$/;
const idPattern = /^[a-f0-9-]{36}$/;
const sourcePattern = /^[a-f0-9]{64}$/;
const random = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const equal = (left, right) => typeof left === 'string' && typeof right === 'string' &&
  left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right));
const reply = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });

export function createCollectorDevices({ storage, directory, tenant, corpId, publicOrigin, releaseDir, now = Date.now }) {
  const records = storage.doc('collector-devices');
  const names = storage.doc('collector-member-names');
  const nameKey = row => JSON.stringify([row.personId, row.corpId, row.userId]);
  function current(row) {
    if (!row || row.revokedAt != null) return false;
    const person = directory?.get(row.personId);
    return Boolean(row.tenant === tenant() && person?.status === 'active' && person.feishu_tenant === row.tenant &&
      (!corpId() || row.corpId === corpId()) && person.wecom_corp_id === row.corpId && person.wecom_user_id === row.userId);
  }

  function issue(person) {
    return storage.transaction(() => {
      for (const [id, row] of records.entries()) {
        if (!row.signingKey && row.expiresAt <= now()) records.delete(id);
      }
      const id = randomUUID();
      const code = id + '.' + random();
      const row = { personId: person.id, tenant: person.feishu_tenant, corpId: person.wecom_corp_id,
        userId: person.wecom_user_id, expiresAt: now() + pairingLifetime, code: hash(code) };
      if (!row.corpId || !row.userId || !current(row)) throw new RequestError(409, '请先绑定企业微信');
      records.set(id, row);
      return code;
    });
  }

  const unavailable = () => new RequestError(410, '配对码已过期或已用过，请重新下载采集助手');
  function pending(id) {
    const row = idPattern.test(id || '') && records.get(id);
    if (!current(row) || row.expiresAt <= now()) throw unavailable();
    return row;
  }
  const signature = (id, row, nonce) => createHmac('sha256', row.signingKey).update(id + '.' + nonce).digest('base64url');

  function begin({ code, nonce, name } = {}) {
    const id = typeof code === 'string' && code.split('.')[0];
    if (typeof code !== 'string' || code.length !== 80 || !keyPattern.test(nonce || '') ||
      typeof name !== 'string' || !name.trim() || name.length > 100) throw unavailable();
    return storage.transaction(() => {
      const row = pending(id);
      if (!equal(row.code, hash(code)) || (row.nonce && !equal(row.nonce, hash(nonce)))) throw unavailable();
      if (!row.nonce) records.set(id, { ...row, nonce: hash(nonce), name: name.trim() });
      return { id };
    });
  }

  function pairing(id, personId, confirm = false) {
    const operation = () => {
      const row = pending(id);
      if (!row.nonce || row.personId !== personId) throw new RequestError(404, '找不到这台待配对的电脑');
      if (confirm && !row.signingKey) records.set(id, { ...row, code: null, signingKey: random(), pairedAt: now() });
      return { name: row.name, confirmed: confirm || Boolean(row.signingKey) };
    };
    return confirm ? storage.transaction(operation) : operation();
  }

  function claim({ id, nonce } = {}) {
    if (!keyPattern.test(nonce || '')) throw unavailable();
    const row = pending(id);
    if (!equal(row.nonce, hash(nonce))) throw unavailable();
    return row.signingKey ? { token: [id, nonce, signature(id, row, nonce)].join('.') } : { waiting: true };
  }

  const revoked = () => new RequestError(401, '令牌被吊销');
  function authenticate(header) {
    const parts = /^Bearer ([a-f0-9-]{36})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(header || '');
    if (!parts) throw revoked();
    const [, id, nonce, check] = parts;
    const row = records.get(id);
    if (!row?.signingKey || !current(row) || !equal(row.nonce, hash(nonce)) ||
        !equal(signature(id, row, nonce), check)) throw revoked();
    const person = directory.get(row.personId);
    return { id, person, row, actor: { tenant: row.tenant, employee: row.personId, owner: row.personId,
      name: person.name, deviceId: id, assertCurrent: () => authenticate(header) } };
  }

  function revoke(personId, id) {
    storage.transaction(() => {
      const row = idPattern.test(id || '') && records.get(id);
      if (!row?.signingKey || row.personId !== personId) throw new RequestError(404, '找不到这台设备');
      if (row.revokedAt == null) records.set(id, { ...row, revokedAt: now(), lastSuccessAt: null });
    });
  }

  function list(personId) {
    return records.entries().filter(([, row]) => row.personId === personId && row.signingKey).map(([id, row]) => {
      const state = current(row) ? row.state || 'pairing' : 'revoked';
      const [label, help, color] = collectorStatuses[state];
      const disconnected = state !== 'revoked' && now() - (row.lastReportAt ?? row.pairedAt) > (row.interval === urgentInterval ? urgentFreshness : normalFreshness);
      const [status, guide, tone] = disconnected ? collectorStatuses.offline : [label, help, color];
      return { id, name: row.name, state: disconnected ? 'offline' : state, status, guide, color: tone,
        pairedAt: row.pairedAt, lastReportAt: row.lastReportAt, lastSuccessAt: row.lastSuccessAt, uploaded: row.uploaded,
        pendingClaim: row.pendingClaim };
    });
  }

  function authorizeSource(auth, source) {
    if (!sourcePattern.test(source || '')) throw new RequestError(400, '本机来源有误');
    records.update(auth.id, row => ({ ...row, verifiedSource: source, verifiedState: true, verifiedAt: now(), verifiedUntil: now() + normalFreshness }));
  }

  function report(auth, body, interval = normalInterval) {
    const count = value => Number.isSafeInteger(value) && value >= 0;
    const { state, uploaded, pendingClaim } = body || {};
    if (!Object.hasOwn(collectorStatuses, state) || !count(uploaded) || !count(pendingClaim)) {
      throw new RequestError(400, '采集状态有误');
    }
    const success = state === 'ok';
    const active = auth.actor.assertCurrent().row;
    if (success && (!active.verifiedState || active.verifiedUntil <= now() || !Number.isFinite(active.verifiedAt) || active.verifiedAt === active.lastSuccessAt)) throw new RequestError(409, '请先核对本机企业微信账号');
    records.update(auth.id, row => ({ ...row, state, uploaded, pendingClaim, interval, lastReportAt: now(),
      lastSuccessAt: success ? active.verifiedAt : state === 'busy' ? row.lastSuccessAt : null,
      verifiedState: state === 'busy' || success ? row.verifiedState : false }));
    return reply({ ok: true });
  }

  function evidence(tenantKey) {
    const latest = new Map();
    for (const [, row] of records.entries()) {
      if (row.tenant !== tenantKey || !row.signingKey) continue;
      const authorized = current(row);
      const lastSuccessAt = authorized ? row.lastSuccessAt || 0 : 0;
      const lastReportAt = row.lastReportAt ?? row.pairedAt;
      const previous = latest.get(row.personId);
      if (previous && (previous.lastSuccessAt > lastSuccessAt ||
        (previous.lastSuccessAt === lastSuccessAt && previous.lastReportAt > lastReportAt))) continue;
      const state = authorized ? row.state || 'pairing' : 'revoked';
      latest.set(row.personId, { lastSuccessAt, lastReportAt, outcome: state === 'ok' ? 'success' : 'skipped',
        lastFailureAt: state === 'ok' ? undefined : lastReportAt,
        failureReason: state === 'ok' ? '' : collectorStatuses[state][0],
        uploaded: row.uploaded || 0, pendingClaim: row.pendingClaim || 0 });
    }
    return latest;
  }

  function release() {
    try {
      const manifest = JSON.parse(readFileSync(join(releaseDir, 'release.json'), 'utf8'));
      if (!versionPattern.test(manifest.version || '') || !packageHashPattern.test(manifest.sha256 || '')) return null;
      const file = join(releaseDir, 'collector-' + manifest.version + '.zip');
      const size = statSync(file).size;
      return size > 0 && size <= maxPackageBytes ? { version: manifest.version, sha256: manifest.sha256, file } : null;
    } catch { return null; }
  }
  const zipResponse = (zip, download = false) => new Response(zip, { headers: {
    'cache-control': 'no-store', 'content-type': 'application/zip',
    ...(download ? { 'content-disposition': 'attachment; filename="SalesCollector.zip"' } : {}),
  } });
  function readRelease(row) {
    const zip = readFileSync(row.file);
    if (hash(zip) !== row.sha256) throw new RequestError(503, '采集助手安装包校验失败');
    return zip;
  }

  function download(person) {
    const row = release();
    const origin = publicOrigin();
    if (!row || !origin) throw new RequestError(503, '管理员尚未发布采集助手或配置工作台 HTTPS 地址');
    const zip = readRelease(row);
    return zipResponse(addCollectorConfig(zip, { origin, pairingCode: issue(person) }), true);
  }
  function update(version, downloadVersion) {
    const row = release();
    if (downloadVersion) {
      if (row?.version !== downloadVersion) throw new RequestError(404, '找不到这个版本的采集助手');
      return zipResponse(readRelease(row));
    }
    return reply({ release: row && isNewerVersion(row.version, version) ? { version: row.version, sha256: row.sha256 } : null });
  }
  return { issue, begin, pairing, claim, authenticate, revoke, list, authorizeSource, report, evidence, download, update,
    memberName: row => names.get(nameKey(row)),
    rememberMemberName: ({ row }, profile) => names.set(nameKey(row), profile.name),
  };
}
