import { retiredResponseAction } from './notification-mutes.mjs';
import { RequestError } from '../core/request-error.mjs';

export function ensureFeishuCardEvents(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS feishu_card_events (
    tenant_key TEXT NOT NULL, app_id TEXT NOT NULL, event_id TEXT NOT NULL,
    action_hash TEXT NOT NULL, processed_at TEXT NOT NULL,
    response_json TEXT NOT NULL CHECK (json_valid(response_json)),
    PRIMARY KEY (tenant_key, app_id, event_id)
  ) WITHOUT ROWID`);
}

export function createFeishuCardEvents(storage, logger = console) {
  return ({ tenant, appId, eventId, actionHash, processedAt }, process) =>
    storage.transaction(() => storage.read(db => {
      const key = [tenant, appId, eventId];
      const previous = db.prepare(`SELECT action_hash, response_json FROM feishu_card_events
        WHERE tenant_key = ? AND app_id = ? AND event_id = ?`).get(...key);
      if (previous) {
        if (previous.action_hash !== actionHash) {
          logger.warn?.('[sales-inbox] 飞书卡片回调事件冲突');
          throw new RequestError(409, '飞书卡片事件已用于另一项操作');
        }
        const response = JSON.parse(previous.response_json);
        if (['已记录首响', '已记录跟进回复'].includes(response?.toast?.content)) retiredResponseAction();
        return response;
      }
      const result = process();
      db.prepare('INSERT INTO feishu_card_events VALUES (?, ?, ?, ?, ?, ?)')
        .run(...key, actionHash, processedAt, JSON.stringify(result));
      return result;
    }));
}
