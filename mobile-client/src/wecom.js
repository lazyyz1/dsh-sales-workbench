// 企微侧边栏桥接：加载官方 JS-SDK（全局 ww），用工作台签名注册应用身份，
// 读取当前聊天的外部联系人，并把草稿发到当前会话。
// 官方文档：ww.register（98705）、ww.getContext（94326）、ww.getCurExternalContact（100732）、ww.sendChatMessage（100735）。

// 网关的手机页面 CSP 已放行 wwcdn.weixin.qq.com。升级版本只改这一行。
export const wecomSdkUrl = 'https://wwcdn.weixin.qq.com/node/wework/wwopen/js/wecom-jssdk-2.4.0.js';
export const wecomApis = Object.freeze(['getContext', 'getCurExternalContact', 'sendChatMessage']);
// 能取到外部联系人的入口：单聊工具栏、客户资料页、微信客服工具栏。
const contactEntries = new Set(['single_chat_tools', 'contact_profile', 'single_kf_tools']);
// 仅单聊/客服工具栏支持 sendChatMessage；客户资料页只展示复制。
const sendableEntries = new Set(['single_chat_tools', 'single_kf_tools']);

export class WecomBridgeError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

export function inWecomClient(userAgent) {
  return /wxwork/i.test(userAgent || '');
}

/** 签名用的页面地址：去掉片段，保留查询串原样。 */
export function signatureUrl(href) {
  const url = new URL(href);
  url.hash = '';
  return url.href;
}

/** 加载一次 SDK 脚本，返回全局 ww。 */
export function loadWecomSdk(doc = document, win = window, src = wecomSdkUrl) {
  if (win.ww) return Promise.resolve(win.ww);
  win.__wecomSdk ??= new Promise((resolve, reject) => {
    const script = doc.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => win.ww ? resolve(win.ww) : reject(new WecomBridgeError('企业微信组件加载异常，请重新打开侧边栏。', 'SDK_MISSING'));
    script.onerror = () => {
      win.__wecomSdk = undefined;
      reject(new WecomBridgeError('企业微信组件加载失败，请检查网络后重试。', 'SDK_LOAD_FAILED'));
    };
    doc.head.append(script);
  });
  return win.__wecomSdk;
}

/** 企微 API 失败时返回 { errMsg }，统一转成中文错误。 */
export function wecomFailure(error, api) {
  const text = String(error?.errMsg || error?.message || '');
  if (/without context of external contact/.test(text)) return new WecomBridgeError('请在与客户的单聊里打开侧边栏。', 'NO_CONTACT_CONTEXT');
  if (/no permission|permission denied/i.test(text)) return new WecomBridgeError('应用没有客户联系权限，请联系管理员开通。', 'NO_PERMISSION');
  if (/config|signature|invalid signature/i.test(text)) return new WecomBridgeError('企业微信身份校验未通过，请重新打开侧边栏。', 'CONFIG_FAILED');
  return new WecomBridgeError((api === 'sendChatMessage' ? '发送失败' : '企业微信调用失败') + (text ? '：' + text : '，请重试。'), 'WECOM_CALL_FAILED');
}

/**
 * 注册应用身份并读取当前外部联系人。
 * request 为手机端 api.js 的 request；签名按 SDK 传入的地址取，同一地址只请求一次。
 */
export async function connectWecom({ ww, request, href, signal }) {
  const signs = new Map();
  const signFor = url => {
    const key = signatureUrl(url || href);
    if (!signs.has(key)) signs.set(key, request('/wecom/jssdk-sign?' + new URLSearchParams({ url: key }), { signal }));
    return signs.get(key);
  };
  const first = await signFor(href);
  const pick = (sign, field) => ({ timestamp: sign.timestamp, nonceStr: sign.nonceStr, signature: sign[field] });
  ww.register({
    corpId: first.corpId, agentId: first.agentId, jsApiList: [...wecomApis],
    getConfigSignature: async url => pick(await signFor(url), 'signature'),
    getAgentConfigSignature: async url => pick(await signFor(url), 'agentSignature'),
  });
  let entry = null;
  try { entry = (await ww.getContext())?.entry ?? null; } catch { /* 旧版客户端没有 getContext，直接尝试读取联系人。 */ }
  if (entry === 'group_chat_tools') throw new WecomBridgeError('群聊里暂不支持，请在与客户的单聊里打开。', 'GROUP_CHAT');
  if (entry && !contactEntries.has(entry)) throw new WecomBridgeError('请在与客户的单聊工具栏里打开。', 'NO_CONTACT_CONTEXT');
  let contact;
  try { contact = await ww.getCurExternalContact(); } catch (error) { throw wecomFailure(error, 'getCurExternalContact'); }
  if (!contact?.userId) throw new WecomBridgeError('没有读到当前客户，请重新打开侧边栏。', 'NO_CONTACT_CONTEXT');
  const canSend = !entry || sendableEntries.has(entry);
  return {
    corpId: first.corpId,
    externalId: contact.userId,
    entry,
    readCurrentContact: async () => {
      try { return (await ww.getCurExternalContact())?.userId || null; } catch { return null; }
    },
    sendText: canSend ? async content => {
      let current;
      try { current = await ww.getCurExternalContact(); } catch (error) { throw wecomFailure(error, 'getCurExternalContact'); }
      if (!current?.userId || current.userId !== contact.userId) {
        throw new WecomBridgeError('当前聊天对象已切换，请重新识别客户后再发送。', 'CONTACT_CHANGED');
      }
      try { await ww.sendChatMessage({ msgtype: 'text', text: { content } }); }
      catch (error) { throw wecomFailure(error, 'sendChatMessage'); }
    } : null,
  };
}
