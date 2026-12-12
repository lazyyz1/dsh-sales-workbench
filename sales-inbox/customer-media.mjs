// Shared by the desktop and H5 clients. A refreshed URL must refer to the
// exact same customer, media kind and resource. The server reauthorizes each read.
export function customerMediaTarget(value, customerId, origin) {
  if (typeof value !== 'string' || !value || !origin) return null;
  let url;
  try { url = new URL(value,origin); } catch { return null; }
  const path = /^\/sales\/m-api\/customers\/([A-Za-z0-9_.-]{1,128})\/(recording|screenshot)-media$/.exec(url.pathname);
  if (!path || url.origin !== origin || url.username || url.password || (customerId && customerId !== path[1])) return null;
  const key = path[2] === 'recording' ? 'recordingId' : 'ref';
  const refs = url.searchParams.getAll(key);
  if (refs.length !== 1 || !refs[0]) return null;
  return { path:url.pathname + url.search, id:path[1], kind:path[2], ref:refs[0] };
}
export function transcriptPath(customerId,recordingId,cursor) {
  const path = '/customers/' + encodeURIComponent(customerId) + '/followups/transcript';
  if (!recordingId) return path;
  const query = new URLSearchParams({ recordingId });
  if (cursor?.version != null) query.set('version',cursor.version);
  if (cursor?.offset != null) query.set('offset',cursor.offset);
  return path + '?' + query;
}

export function transcriptNotice(data) {
  if (data.state === 'ready') return '自动转写可能有误，请核对说话人和实际通话时间。';
  if (!data.asrConfigured) return '当前未启用转写，可继续播放录音或填写内部记录。';
  if (data.state === 'failed') return '转写失败，原录音仍保留。';
  return '录音已入档，转写完成后会更新。';
}

export function transcriptPlans(items, recording, index) {
  const key = 'recording:' + recording.recordingId + ':' + index;
  return (items || []).filter(item => item.sourceId === key && item.sourceVersion === recording.version &&
    !item.readOnly && !item.holdCode && ['review','open'].includes(item.state));
}

export async function readSessionMedia(value, { customerId, request, load, signal, origin = window.location.origin }) {
  const target = customerMediaTarget(value,customerId,origin);
  if (!target) throw Object.assign(new Error('媒体地址与当前客户不匹配。'), {code:'MEDIA_PATH_INVALID'});
  try { return await load(target.path); }
  catch (error) {
    if (error.code !== 'MEDIA_LINK_INVALID' || signal?.aborted) throw error;
    let cursor;
    for (let n = 0; n < 4; n++) {
      const query = new URLSearchParams({limit:'30'});
      if (cursor) query.set('cursor', cursor);
      const page = await request('/customers/' + target.id + '/evidence?' + query, { signal });
      if (signal?.aborted) throw error;
      const urls = target.kind === 'recording' ? page.recordings?.map(row => row.mediaUrl) :
        page.messages?.map(row => row.imageUrl);
      for (const text of urls || []) {
        const fresh = customerMediaTarget(text,target.id,origin);
        if (fresh?.kind === target.kind && fresh.ref === target.ref && fresh.path !== target.path) return load(fresh.path);
      }
      cursor = page.nextCursor;
      if (!cursor || target.kind === 'recording') break;
    }
    throw error;
  }
}

export function transcriptionLabel(state) {
  return ({ queued:'等待转写', running:'转写中', failed:'转写失败', ready:'查看转写' })[state] || '录音详情';
}
