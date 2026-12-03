import { DEFAULT_PRIVACY_BLACKLIST as defaults } from '../contracts/protocol.mjs';

const fold = text => typeof text === 'string' ? text.normalize('NFKC').toLowerCase() : '';
const processName = text => fold(text).split(/[\\/]/).pop().replace(/\.exe$/, '').trim();
const blocked = reason => ({ allowed: false, reason, safeAppId: '' });

export function evaluatePrivacy(sample, policy = {}) {
  if (!sample || sample.locked || sample.secureDesktop || sample.rdp || sample.isRemoteSession) return blocked('session');
  const app = processName(sample.appId);
  if (!/^[\p{L}\p{N}._ -]{1,80}$/u.test(app)) return blocked('unknown-app');
  if (typeof sample.displayId !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(sample.displayId) ||
      (policy.enabledDisplayIds !== undefined && (!Array.isArray(policy.enabledDisplayIds) || !policy.enabledDisplayIds.includes(sample.displayId)))) {
    return blocked('display');
  }
  if (sample.incognito || sample.isIncognito) return blocked('incognito');
  const exclusions = policy.exclusions ?? {};
  const apps = [...defaults.apps, ...(policy.apps ?? []), ...(exclusions.apps ?? [])].map(processName);
  if (apps.includes(app)) return blocked('app');
  const title = fold(sample.windowTitle ?? sample.title);
  const titles = [...defaults.titlePatterns, 'private browsing', 'private window', 'private tab', 'online banking',
    'internet banking', 'keepass', 'lastpass', 'dashlane', ...(policy.titlePatterns ?? []), ...(exclusions.titlePatterns ?? [])];
  if (titles.some(value => title.includes(fold(value)))) return blocked('title');
  const url = fold(sample.url ?? sample.browserUrl);
  if ([...defaults.urlPatterns, ...(policy.urlPatterns ?? []), ...(exclusions.urlPatterns ?? [])].some(value => url.includes(fold(value)))) return blocked('url');
  return { allowed: true, reason: 'allowed', safeAppId: app };
}

export function sanitizeSummary(raw) {
  if (typeof raw !== 'string' || /data:image\/|\/9j\/[A-Za-z0-9+/=]{12}/i.test(raw)) return '';
  return raw.normalize('NFKC')
    .replace(/(?<!\d)(?:\d{17}[\dXx]|\d{15})(?!\d)/g, '[ID]')
    .replace(/(?<!\d)(?:\+?86[- .]?)?1[3-9]\d[- .]?\d{4}[- .]?\d{4}(?!\d)/g, '[phone]')
    .replace(/(?<!\d)(?:\+\d{1,3}[- .]?)?(?:\(\d{2,4}\)|\d{2,4})[- .]?\d{3,4}[- .]?\d{4}(?!\d)/g, '[phone]')
    .replace(/(?<!\d)\d{4,8}(?!\d)/g, '[code]')
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/, '');
}
