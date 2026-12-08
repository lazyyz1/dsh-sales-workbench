import { syncChats, listArchive, readConversation, collectNow, archiveSummary, exportArchive } from '../chat-sync.mjs';
import { storeLead } from '../store/index.mjs';
import { reply } from './http.mjs';
import { hostArchiveDisabled } from './runtime-capabilities.mjs';
import { RequestError } from './request-error.mjs';

export function createArchiveServices({ storage, localChatSources, localWeCom, archiveHome, fetchImpl, isCollectorEnabled = () => true, hostArchiveCollection = true }) {
  const collectorDisabled = { code: 'COLLECTOR_DISABLED', error: '本机企微采集已停用' };
  async function collectLeadChanges(leads) {
    if (!isCollectorEnabled()) return { disabled: true, status: 409, ...collectorDisabled };
    if (!hostArchiveCollection) return hostArchiveDisabled;
    const drafts = structuredClone(leads);
    let result;
    try { result = await syncChats({ leads: drafts, archiveHome, fetchImpl, allowedSourceIds: localChatSources(), isCollectorEnabled }); }
    catch (error) {
      if (error.code === collectorDisabled.code) return { disabled: true, status: 409, ...collectorDisabled };
      throw error;
    }
    if (!isCollectorEnabled()) return { disabled: true, status: 409, ...collectorDisabled };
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
    ['/sales/api/archive', async (request) => {
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      if (!hostArchiveCollection) return reply(200, { ...hostArchiveDisabled, conversations: [], totalMessages: 0 });
      const url = new URL(request.url);
      const conversationId = url.searchParams.get('id');
      try {
        const data = conversationId ? readConversation(conversationId, archiveHome) : listArchive(archiveHome);
        return reply(200, data);
      } catch (error) {
        return reply(error.status ?? 500, { error: error.message || '读不到归档库' });
      }
    }],
    ['/sales/api/archive/summary', async (request) => {
      if (request.method !== 'GET') throw new RequestError(405, '只允许读取');
      if (!hostArchiveCollection) return reply(200, { online: false, ...hostArchiveDisabled });
      try {
        return reply(200, await archiveSummary({ archiveHome, fetchImpl }));
      } catch (error) {
        return reply(error.status ?? 500, { error: error.message || '读不到归档状态' });
      }
    }],
  ];
  async function handleAction(body) {
    if (body.action === 'archive-collect' && !isCollectorEnabled()) return reply(409, collectorDisabled);
    if (!hostArchiveCollection && ['archive-collect', 'archive-export'].includes(body.action)) {
      return reply(409, hostArchiveDisabled);
    }
    if (body.action === 'archive-collect') {
      // 归档页的「采集」：只跑采集，不合并客资
      let collect;
      try { collect = await collectNow({ archiveHome, fetchImpl, isCollectorEnabled }); }
      catch (error) {
        if (error.code === collectorDisabled.code) return reply(409, collectorDisabled);
        throw error;
      }
      let archive = null;
      try { archive = listArchive(archiveHome); } catch { archive = null; }
      let summary = null;
      try { summary = await archiveSummary({ archiveHome, fetchImpl }); } catch { summary = null; }
      return reply(200, { ...(archive || { conversations: [], totalMessages: 0 }), collect, summary });
    }
    if (body.action === 'archive-export') {
      // 归档页的「导出」：把本机归档写成 json/csv/html/md
      const result = await exportArchive({ archiveHome, fetchImpl, format: String(body.format || 'json') });
      return reply(200, { export: result });
    }
  }
  return { routes, handleAction, collectLeadChanges };
}
