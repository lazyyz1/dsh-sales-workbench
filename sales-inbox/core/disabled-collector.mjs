import { disabledCollector } from '../collector/protocol.mjs';
import { reply } from './http.mjs';

// 销售电脑上残留的旧客户端仍会调用这些地址。只提示已停用，不登录、不配对、不上报。
export const disabledCollectorPaths = Object.freeze({
  team: Object.freeze([
    '/sales/team-api/local-wecom',
    '/sales/team-api/local-wecom-onboarding',
    '/sales/team-api/collection-status',
    '/sales/team-api/collector',
    '/sales/team-api/collector-device',
  ]),
  host: '/sales/desktop/wecom-onboarding',
});

// 只计字节，不解析或保存旧客户端提交的内容。
export async function exceedsCollectorLimit(body, limit) {
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > limit) return true;
  }
  return false;
}

export async function disabledCollectorReply(request, limit = 8192) {
  if (!['GET', 'POST'].includes(request.method)) return reply(405, { error: '操作方式不支持' });
  if (request.body && await exceedsCollectorLimit(request.body, limit)) return reply(413, { error: '提交内容太长' });
  return reply(409, disabledCollector);
}
