import { syncChats, listArchive, readConversation, collectNow, archiveSummary, exportArchive } from '../chat-sync.mjs';
import { storeLead } from '../store/index.mjs';
import { RequestError } from './request-error.mjs';

export function createArchiveServices({ storage, localChatSources, localWeCom, guard, send, archiveHome }) {
  async function collectLeadChanges(leads) {
    const drafts = structuredClone(leads);
    const result = await syncChats({ leads: drafts, archiveHome, allowedSourceIds: localChatSources() });
    for (const [index, draft] of drafts.entries()) {
      const previous = leads[index];
      if (JSON.stringify(draft.profile) === JSON.stringify(previous.profile)) continue;
      storeLead(storage, draft.id, current => {
        if (current.owner?.id !== previous.owner?.id) return undefined;
        const next = { ...current, profile: draft.profile, followStat: draft.followStat };
        if (!next.firstFollowAt && draft.firstFollowAt) next.firstFollowAt = draft.firstFollowAt;
        if (next.stage === previous.stage && draft.stage !== previous.stage) {
          next.stage = draft.stage;
          next.events = [draft.events[0], ...(next.events || [])];
        }
        return next;
      });
    }
    for (const lead of drafts) if (lead.profile?.chats?.length) localWeCom.queueDossier(lead.id);
    return result;
  }

  const routes = [
    ['/sales/api/archive', async (request, response) => {
      guard(request);
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      const url = new URL(request.url, 'http://127.0.0.1');
      const conversationId = url.searchParams.get('id');
      try {
        const data = conversationId ? readConversation(conversationId, archiveHome) : listArchive(archiveHome);
        return send(response, 200, data);
      } catch (error) {
        return send(response, error.status ?? 500, { error: error.message || '读不到归档库' });
      }
    }],
    ['/sales/api/archive/summary', async (request, response) => {
      guard(request);
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      try {
        return send(response, 200, await archiveSummary({ archiveHome }));
      } catch (error) {
        return send(response, error.status ?? 500, { error: error.message || '读不到归档状态' });
      }
    }],
  ];
  async function handleAction(body, response) {
    if (body.action === 'archive-collect') {
      // 归档页的「采集」：只跑采集，不合并客资
      const collect = await collectNow({ archiveHome });
      let archive = null;
      try { archive = listArchive(archiveHome); } catch { archive = null; }
      let summary = null;
      try { summary = await archiveSummary({ archiveHome }); } catch { summary = null; }
      return send(response, 200, { ...(archive || { conversations: [], totalMessages: 0 }), collect, summary });
    }
    if (body.action === 'archive-export') {
      // 归档页的「导出」：把本机归档写成 json/csv/html/md
      const result = await exportArchive({ archiveHome, format: String(body.format || 'json') });
      return send(response, 200, { export: result });
    }
  }
  return { routes, handleAction, collectLeadChanges };
}
