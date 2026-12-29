import { definitelyRejected, validMessageId, validOpenId } from './feishu-card.mjs';

function rejected(error) {
  // Token acquisition and connection timeouts can also carry definitelyNotSent.
  const { diagnostic, cause } = error ?? {};
  if ([error?.httpStatus, diagnostic?.httpStatus, error?.status].some(s => s === 200 || s === 408 || s === 504))
    return false;
  if ([error?.name, cause?.name, diagnostic?.causeName, error?.code, cause?.code, diagnostic?.causeCode,
    error?.message, cause?.message].some(value => /TIMED?\s*OUT|ECONNRESET|ABORT|超时/i.test(value)))
    return false;
  return definitelyRejected(error);
}

export async function sendPrivateFeishuCard({ feishu, openId, sendUuid, card, preSend, appId }) {
  if (!validOpenId(openId)) return { outcome:'blocked', errorCode:'OPEN_ID_UNMAPPED' };
  if (!sendUuid || card?.schema !== '2.0' || typeof preSend !== 'function')
    return { outcome:'blocked', errorCode:'INVALID_DELIVERY' };
  let blocked;
  function gate() {
    try {
      const result = preSend();
      if (result === undefined || result === true) return;
      blocked = result?.errorCode ?? result?.error ?? (typeof result === 'string' ? result : 'PRE_SEND_BLOCKED');
    } catch (error) {
      blocked = error?.errorCode ?? error?.code ?? 'PRE_SEND_BLOCKED';
    }
    throw new Error('Private card blocked');
  }
  try {
    const application = feishu.application();
    if (appId && application.appId != null && application.appId !== appId)
      return { outcome:'blocked', errorCode:'OPEN_ID_UNMAPPED' };
    const result = await application.authorized('/im/v1/messages?receive_id_type=open_id',{
      method:'POST', retryLimit:0, retryInvalidToken:false, preSend:gate,
      payload:{ content:JSON.stringify(card), receive_id:openId, msg_type:'interactive', uuid:sendUuid },
    });
    const messageId = result?.data?.message_id;
    if ((result?.code == null || result.code === 0) && validMessageId(messageId)) return { outcome:'sent', messageId };
  } catch (error) {
    if (blocked || error?.code === 'SANDBOX_BLOCKED') return { outcome:'blocked', errorCode:blocked || error.code };
    if (rejected(error)) return { outcome:'failed', errorCode:'SEND_FAILED' };
  }
  return { outcome:'unknown', errorCode:'DELIVERY_UNKNOWN' };
}
