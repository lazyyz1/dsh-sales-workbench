import { listArchive, readConversation } from '../chat-sync.mjs';
import { disabledCollector } from '../collector/protocol.mjs';
import { reply } from './http.mjs';
import { hostArchiveDisabled } from './runtime-capabilities.mjs';
import { RequestError } from './request-error.mjs';

export function createArchiveServices({ archiveHome, hostArchiveCollection }) {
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
  ];
  return { routes, handleAction: () => reply(409, disabledCollector) };
}
