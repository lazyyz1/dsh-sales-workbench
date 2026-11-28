export const hostArchiveDisabled = Object.freeze({ disabled: true, reason: 'host-archive-disabled' });

const configured = value => typeof value === 'string' && value.trim().length > 0;

export function runtimeCapabilities({ config = {}, platform = process.platform, readWorker = () => ({}),
  companyIdentity = () => null, feishuAppId = () => null, feishuBotAllowed = () => true } = {}) {
  const hostArchiveCollection = platform === 'win32' && config.cloud !== true;
  const wecomApiSync = hostArchiveCollection
    ? config.syncDaemon === false ? 'disabled' : 'legacy-worker'
    : 'core';
  const signedCallbacks = {
    get wecom() {
      const worker = readWorker();
      const callback = worker.intake?.callback;
      return callback?.enabled === true && (hostArchiveCollection ||
        Boolean(/^ww[A-Za-z0-9]+$/.test(worker.corpId || '') && configured(callback.token) && /^[A-Za-z0-9+/]{43}$/.test(callback.encodingAESKey || '')));
    },
    get feishuCard() {
      const callback = readWorker().notify?.cardCallback;
      return callback?.enabled === true && (hostArchiveCollection ||
        Boolean(configured(callback.encryptKey) && configured(callback.verificationToken) && companyIdentity()?.tenantKey && feishuAppId()));
    },
    get feishuEvent() {
      return feishuBotAllowed() && readWorker().notify?.bot?.mode === 'callback';
    },
  };
  return { hostArchiveCollection, wecomApiSync, signedCallbacks,
    collector: { requireSignedRelease: !hostArchiveCollection } };
}
