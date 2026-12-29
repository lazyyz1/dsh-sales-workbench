import { salesDirectivesRoot } from '../brain/contract.mjs';
import { actionBucket, bucketOrder } from '../crm-v2/view.mjs';
import { bossSalesPath } from '../../platform/boss-board.mjs';
import { wecomEventPath } from '../../wecom-callback.mjs';
import { validWeComId } from '../../wecom-leads.mjs';
import { READ_TOOL_ROUTE_SPECS } from '../read-tools/registry.mjs';

export { weComCustomerId, isWeComCustomerId, validWeComId,
  manualCustomerId, isManualCustomerId, isManualCustomer, isWorkbenchCustomerId } from '../../wecom-leads.mjs';

export function normalizeBindingId(value) {
  if (typeof value === 'string') return value.trim();
  return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
}

export function relationKey(corpId, externalId, followUserId) {
  const parts = [corpId, externalId, followUserId];
  if (!parts.every(validWeComId)) throw new TypeError('Invalid WeCom relation identifier');
  return parts.join(':'); // validWeComId excludes the separator.
}

export const MOBILE_BASE_PATH = '/sales/m';
export const MOBILE_API_PREFIX = '/sales/m-api';
export const MOBILE_TOKEN_PREFIX = 'dsh_m_';
export const MOBILE_BEARER_PATTERN = Object.freeze(/^[Bb][Ee][Aa][Rr][Ee][Rr] dsh_m_[A-Za-z0-9_-]{43}$/);
export const SESSION_KINDS = Object.freeze({ SALES_WECOM: 'sales_wecom', SALES_FEISHU: 'sales_feishu', BOSS_FEISHU: 'boss_feishu', SALES_PC: 'sales_pc' });
export const MOBILE_ERROR_CODES = Object.freeze({
  UNAUTHORIZED: 'UNAUTHORIZED',
  SESSION_REVOKED: 'SESSION_REVOKED',
  BINDING_REQUIRED: 'BINDING_REQUIRED',
  BINDING_UNVERIFIED: 'BINDING_UNVERIFIED',
  FORBIDDEN_SCOPE: 'FORBIDDEN_SCOPE',
  READ_ONLY: 'READ_ONLY',
  MANUAL_CUSTOMER_ONLY: 'MANUAL_CUSTOMER_ONLY',
  ACTIVE_DEAL_BLOCKS_DELETE: 'ACTIVE_DEAL_BLOCKS_DELETE',
  RATE_LIMITED: 'RATE_LIMITED',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  BODY_TOO_LARGE: 'BODY_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  VOICE_EMPTY: 'VOICE_EMPTY',
  VOICE_UNAVAILABLE: 'VOICE_UNAVAILABLE',
  VOICE_ASR_UNAVAILABLE: 'VOICE_ASR_UNAVAILABLE',
  VOICE_TOO_LARGE: 'VOICE_TOO_LARGE',
  COACH_SCREENSHOT_EMPTY: 'COACH_SCREENSHOT_EMPTY',
  COACH_SCREENSHOT_TOO_LARGE: 'COACH_SCREENSHOT_TOO_LARGE',
  COACH_SCREENSHOT_INVALID_IMAGE: 'COACH_SCREENSHOT_INVALID_IMAGE',
  VOICE_INVALID_AUDIO: 'VOICE_INVALID_AUDIO',
  VLM_UNCONFIGURED: 'VLM_UNCONFIGURED',
  VLM_CONFIG_INVALID: 'VLM_CONFIG_INVALID',
  WECOM_AGENT_CHANGED: 'WECOM_AGENT_CHANGED',
  SCREENSHOT_MISMATCH: 'SCREENSHOT_MISMATCH',
  SCREENSHOT_QUEUE_FULL: 'SCREENSHOT_QUEUE_FULL',
  INVALID_ROW_MAPPING: 'INVALID_ROW_MAPPING',
  AMBIGUOUS_ROW_MAPPING: 'AMBIGUOUS_ROW_MAPPING',
  EVIDENCE_REVOKED: 'EVIDENCE_REVOKED',
  DIRECTION_REQUIRED: 'DIRECTION_REQUIRED',
  HIGH_RISK_REVIEW_REQUIRED: 'HIGH_RISK_REVIEW_REQUIRED',
  ALREADY_RESOLVED: 'ALREADY_RESOLVED',
  EXCHANGE_CODE_INVALID: 'EXCHANGE_CODE_INVALID',
  BIND_IDENTITY_INVALID: 'BIND_IDENTITY_INVALID',
  BIND_TICKET_INVALID: 'BIND_TICKET_INVALID',
  MOBILE_SESSION_ARGUMENT: 'MOBILE_SESSION_ARGUMENT',
  MOBILE_SESSION_INVALID: 'MOBILE_SESSION_INVALID',
  MOBILE_SESSION_EXPIRED: 'MOBILE_SESSION_EXPIRED',
  MOBILE_SESSION_VIEW_CHANGED: 'MOBILE_SESSION_VIEW_CHANGED',
  IDEMPOTENCY_KEY_REUSED: 'IDEMPOTENCY_KEY_REUSED',
  WECOM_BINDING_REQUIRED: 'WECOM_BINDING_REQUIRED',
  MOBILE_SESSION_KIND_FORBIDDEN: 'MOBILE_SESSION_KIND_FORBIDDEN',
  MOBILE_PERSON_INACTIVE: 'MOBILE_PERSON_INACTIVE',
  MOBILE_SALES_REVOKED: 'MOBILE_SALES_REVOKED',
  MOBILE_CREDENTIAL_REVOKED: 'MOBILE_CREDENTIAL_REVOKED',
  MOBILE_BINDING_REVOKED: 'MOBILE_BINDING_REVOKED',
  MOBILE_BOARD_FORBIDDEN: 'MOBILE_BOARD_FORBIDDEN',
  MOBILE_ACCESS_REVOKED: 'MOBILE_ACCESS_REVOKED',
  MOBILE_SCOPE_FORBIDDEN: 'MOBILE_SCOPE_FORBIDDEN',
  DIRECTIVE_NOT_FOUND: 'DIRECTIVE_NOT_FOUND',
  DIRECTIVE_VERSION_CONFLICT: 'DIRECTIVE_VERSION_CONFLICT',
  DIRECTIVE_INVALID_STATE: 'DIRECTIVE_INVALID_STATE',
  DIRECTIVE_DND_BLOCKS_FOLLOWUP: 'DIRECTIVE_DND_BLOCKS_FOLLOWUP',
  DIRECTIVE_DND_ACK_REQUIRED: 'DIRECTIVE_DND_ACK_REQUIRED',
  DIRECTIVE_CHANNEL_BLOCKED: 'DIRECTIVE_CHANNEL_BLOCKED',
  DIRECTIVE_RECEIPT_REQUIRED: 'DIRECTIVE_RECEIPT_REQUIRED',
  DIRECTIVE_ASSIGNEE_INVALID: 'DIRECTIVE_ASSIGNEE_INVALID',
  DIRECTIVE_CONTEXT_INVALID: 'DIRECTIVE_CONTEXT_INVALID',
  DIRECTIVE_DRAFT_BACKLOG_LIMIT: 'DIRECTIVE_DRAFT_BACKLOG_LIMIT',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  CURSOR_INVALID: 'CURSOR_INVALID',
  CUSTOMER_NOT_FOUND: 'CUSTOMER_NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  CRM_NOT_MIGRATED: 'CRM_NOT_MIGRATED',
  DEAL_REQUIRED: 'DEAL_REQUIRED',
  DEAL_NOT_FOUND: 'DEAL_NOT_FOUND',
  DEAL_REQUEST_CONFLICT: 'DEAL_REQUEST_CONFLICT',
  CUSTOMER_CLOSED: 'CUSTOMER_CLOSED',
  CONTACT_RESTRICTED: 'CONTACT_RESTRICTED',
  PURCHASE_SELECTION_REQUIRED: 'PURCHASE_SELECTION_REQUIRED',
  PURCHASE_TARGET_MISMATCH: 'PURCHASE_TARGET_MISMATCH',
  CONTACT_CHANNEL_BLOCKED: 'CONTACT_CHANNEL_BLOCKED',
  NO_SUGGESTION: 'NO_SUGGESTION',
  SUGGESTION_CHANGED: 'SUGGESTION_CHANGED',
  NOT_WON: 'NOT_WON',
  BATCH_NOT_CONFIRMED: 'BATCH_NOT_CONFIRMED',
  SANDBOX_BLOCKED: 'SANDBOX_BLOCKED',
  AI_DISABLED: 'AI_DISABLED',
  AI_QUOTA_EXCEEDED: 'AI_QUOTA_EXCEEDED',
  AI_TIMEOUT: 'AI_TIMEOUT',
  AI_OUTPUT_INVALID: 'AI_OUTPUT_INVALID',
  DRAFTS_BLOCKED: 'DRAFTS_BLOCKED',
  NURTURE_MODE: 'NURTURE_MODE',
  DUPLICATE_CHECKIN: 'DUPLICATE_CHECKIN',
  CHECKIN_NOT_FOUND: 'CHECKIN_NOT_FOUND',
  MOMENTS_RETIRED: 'MOMENTS_RETIRED',
  COACH_REQUEST_IN_PROGRESS: 'COACH_REQUEST_IN_PROGRESS',
  COACH_CONVERSATION_MISMATCH: 'COACH_CONVERSATION_MISMATCH',
  AI_UPSTREAM_ERROR: 'AI_UPSTREAM_ERROR',
  MODEL_LIMIT: 'MODEL_LIMIT',
  MODEL_PAUSED: 'MODEL_PAUSED',
  CLIENT_DISCONNECTED: 'CLIENT_DISCONNECTED',
  CUSTOMER_ACCESS_REVOKED: 'CUSTOMER_ACCESS_REVOKED',
});
export const CRM_V2_EXTRA_FIELDS = Object.freeze(['schema', 'terminalAt', 'gradeLastCustomerAt', 'contactRestrictionReason']);

const minute = 60 * 1000;
const day = 24 * 60 * minute;
export const HARD_CONSTRAINTS = Object.freeze({ feishuIdempotencyWindowMs: 55 * minute });
export const DEFAULT_LIMITS = Object.freeze({
  screenshotMaxBytes: 10 * 1024 * 1024,
  screenshotMaxCount: 9,
  screenshotOriginalsMaxBytes: 30 * 1024 * 1024,
  screenshotMaxParts: 8,
  screenshotRequestMaxBytes: 64 * 1024 * 1024,
  screenshotMimeTypes: Object.freeze(['image/jpeg', 'image/png', 'image/webp']),
  screenshotRetentionDays: 30,
  pasteMaxChars: 6000,
  screenshotConfirmMaxBytes: 5 * 1024 * 1024,
  customerJsonMaxBytes: 16 * 1024,
  speakerReviewMaxBytes: 3 * 1024 * 1024,
  handoffJsonMaxBytes: 32 * 1024,
  momentsJsonMaxBytes: 16 * 1024,
  coachJsonMaxBytes: 64 * 1024,
  mobileTokenTtlMs: 12 * 60 * minute,
  exchangeCodeTtlMs: minute,
  bindTicketTtlMs: minute,
  sseTimeoutMs: 75 * 1000,
  pollIntervalMs: minute,
  newAccountAgeDays: 30,
  newAccountDailyLimit: 20,
  matureAccountHourlyLimit: 20,
  matureAccountDailyLimit: 80,
  singleDeleteRate: 0.15,
  singleDeleteMinCount: 5,
  customerPageSize: 20,
  customerMaxPageSize: 50,
  evidencePageSize: 50,
  evidenceMaxPageSize: 200,
  coachDailyLimitPerPerson: 30,
});

const mobile = path => MOBILE_API_PREFIX + path;
export const TACTIC_CASES_PATH = mobile('/tactics/cases');
export const COHORT_REVIEW_PATH = mobile('/customers/cohort-review/mine');
export const TEAM_COHORT_HISTORY_PATH = mobile('/team-cohort/history');
export const OVERNIGHT_CARD_PATH = mobile('/overnight-card/mine');
export const MATERIAL_FOCUS_PATH = mobile('/material-focus/mine');
const customer = mobile('/customers/:id');
export const PRIVATE_REVIEW_PATH = customer + '/private-review';
export const PRIVATE_REVIEW_PATTERN = Object.freeze(new RegExp('^' + PRIVATE_REVIEW_PATH.replace(':id','[A-Za-z0-9_.-]{1,128}') + '$'));
const route = (method, path, auth, options) => Object.freeze({ method, path, auth, ...options });
const group = (id, owner, ...routes) => Object.freeze({ id, owner, routes: Object.freeze(routes) });
const sales = SESSION_KINDS.SALES_WECOM;

// Each group corresponds to one numbered V3 interface. Auth belongs to the individual operation.
export const API_CONTRACTS = Object.freeze([
  group('intakeEvents', 'A', route('GET', '/internal/intake/events', 'internal_service')),
  group('wecomCallback', 'A',
    route('GET', wecomEventPath, 'wecom_signature'), route('POST', wecomEventPath, 'wecom_signature'),
    route('GET', wecomEventPath + '/:corpId', 'wecom_signature'), route('POST', wecomEventPath + '/:corpId', 'wecom_signature')),
  group('wecomOAuth', 'A+B',
    route('GET', mobile('/auth/wecom/start'), 'public'), route('GET', mobile('/auth/wecom/callback'), 'wecom_oauth_state'),
    route('POST', mobile('/auth/wecom/start'), SESSION_KINDS.SALES_FEISHU),
    route('POST', mobile('/auth/wecom/verify'), SESSION_KINDS.SALES_FEISHU)),
  group('feishuOAuth', 'B',
    route('GET', mobile('/auth/feishu/start'), 'public'), route('GET', mobile('/auth/feishu/callback'), 'feishu_oauth_state')),
  group('mobileSession', 'B',
    route('POST', mobile('/auth/exchange'), 'exchange_code'), route('POST', mobile('/auth/logout'), 'mobile_bearer')),
  group('wecomJsSdk', 'A', route('GET', mobile('/wecom/jssdk-sign'), sales)),
  group('customers', 'B', route('GET', mobile('/customers'), 'mobile_bearer'),
    route('POST', mobile('/customers'), 'mobile_bearer'), route('DELETE', customer, 'mobile_bearer'),
    route('GET', COHORT_REVIEW_PATH, 'mobile_bearer'), route('GET', mobile('/view-audit'), 'settings:manage')),
  group('directives', 'B', route('GET', salesDirectivesRoot, 'mobile_bearer'),
    route('POST', salesDirectivesRoot + '/:id/accept', 'mobile_bearer'),
    route('POST', salesDirectivesRoot + '/:id/complete', 'mobile_bearer')),
  group('teamCohort', 'B', route('GET', TEAM_COHORT_HISTORY_PATH, 'mobile_bearer')),
  group('readTools', 'B', ...READ_TOOL_ROUTE_SPECS.map(({ method, path }) =>
    route(method, path, 'mobile_bearer', { desktopParent: true }))),
  // A 侧独立扩展，现有网关与宿主路由共用此声明。
  group('followupPlan', 'A', route('GET', mobile('/customers/followups'), 'mobile_bearer'),
    route('GET', customer + '/followups', 'mobile_bearer'), route('POST', customer + '/followups', sales),
    route('GET', customer + '/followups/transcript', 'mobile_bearer'), route('POST', customer + '/followups/transcript', sales)),
  group('customerDetail', 'B', route('GET', mobile('/customers/by-external'), 'mobile_bearer'), route('GET', customer, 'mobile_bearer'),
    route('GET', customer + '/profile', 'mobile_bearer'), route('POST', customer + '/profile/review', sales),
    route('GET', customer + '/portrait', 'mobile_bearer'), route('POST', customer + '/portrait', 'mobile_bearer')),
  group('crm', 'B',
    route('POST', customer + '/crm', sales),
    route('POST', customer + '/crm/confirm-grade', sales),
    route('POST', customer + '/crm/suggestion', sales),
    route('POST', customer + '/quick-note', sales),
    route('POST', customer + '/disposition', sales),
    route('GET', customer + '/deals', 'mobile_bearer'),
    route('POST', customer + '/deals', sales),
    route('POST', customer + '/deals/revoke', sales)),
  group('tacticCases', 'B', route('GET', TACTIC_CASES_PATH, 'mobile_bearer'),
    route('POST', TACTIC_CASES_PATH, 'mobile_bearer'),
    route('POST', TACTIC_CASES_PATH + '/:id/approve', 'mobile_bearer'),
    route('POST', TACTIC_CASES_PATH + '/:id/revoke', 'mobile_bearer')),
  group('evidence', 'A', route('GET', customer + '/evidence', 'mobile_bearer'), route('GET', customer + '/recording-media', 'signed_mobile_bearer'),
    route('GET', customer + '/screenshot-media', 'signed_mobile_bearer'), route('POST', customer + '/recordings', sales),
    route('POST', customer + '/speaker-review', sales),
    route('GET', OVERNIGHT_CARD_PATH, 'mobile_bearer'),
    route('GET', MATERIAL_FOCUS_PATH, 'mobile_bearer'),
    route('GET', PRIVATE_REVIEW_PATH, 'mobile_bearer'),
    route('POST', customer + '/call-positions', sales), route('GET', mobile('/pending-calls'), sales)),
  group('screenshots', 'A', route('POST', customer + '/screenshots', sales), route('POST', customer + '/screenshots/confirm', sales),
    route('GET', customer + '/screenshots/pending', sales), route('GET', mobile('/screenshot-jobs'), sales),
    route('POST', customer + '/screenshots/discard', sales)),
  group('bossSales', 'A+B', route('GET', bossSalesPath, 'cookie_or_mobile_bearer'),
    route('POST', mobile('/boss/radar'), SESSION_KINDS.BOSS_FEISHU)),
  group('redline', 'A+B', route('GET', mobile('/redline/alerts'), 'mobile_bearer'), route('POST', mobile('/redline/alerts/:id/resolve'), 'mobile_bearer')),
  group('sidebarCoach', 'B', route('POST', mobile('/sidebar/coach'), sales, { responseType: 'text/event-stream' }),
    route('POST', mobile('/coach/general'), sales, { responseType: 'text/event-stream' }),
    route('POST', mobile('/coach/chat'), sales, { responseType: 'text/event-stream' }),
    route('POST', mobile('/coach/voice-transcribe'), sales),
    route('POST', mobile('/coach/screenshot-ocr'), sales),
    route('GET', mobile('/coach/conversations'), sales),
    route('GET', mobile('/coach/conversations/:id'), sales),
    route('GET', mobile('/coach/suggestions'), sales)),
  group('handoffsAndMoments', 'B',
    route('POST', customer + '/handoffs', sales), route('GET', customer + '/handoffs', 'mobile_bearer'),
    route('POST', mobile('/moments/draft'), sales), route('GET', mobile('/moments/today'), sales),
    route('POST', mobile('/moments/checkin'), sales), route('POST', mobile('/moments/checkin/:id/undo'), sales),
    route('POST', mobile('/moments/nurture'), sales)),
]);

export const INTAKE_EVENT_TYPES = Object.freeze([
  'added', 're_added', 'deleted_by_customer', 'deleted_by_staff', 'transfer_deleted', 'owner_changed', 'transfer_fail', 'profile_updated',
]);
export const WECOM_DELETE_TRANSFER_SOURCE = 'DELETE_BY_TRANSFER';
export const FRIEND_STATUSES = Object.freeze(['active', 'deleted_by_customer', 'deleted_by_staff', 'transferred', 'unknown_missing']);
export const PUBLISH_STATUSES = Object.freeze(['pending', 'sent', 'needs-review']);

// Accept epoch milliseconds, UTC calendar dates and ISO timestamps with explicit offsets.
// Checking the calendar day also rejects dates Date.parse would roll into the next month.
export function timestampMs(value) {
  if (Number.isSafeInteger(value)) return new Date(value).getTime();
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return NaN;
  const date = value.slice(0, 10);
  const midnight = new Date(date);
  if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(date)) return NaN;
  return Date.parse(value);
}

const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const intakeFields = ['seq', 'eventKey', 'corpId', 'externalId', 'followUserId', 'relationEpoch', 'type', 'occurredAt'];

// Predicate for an appended M1 event. The raw WeCom Source is carried as source.
export function validateIntakeEvent(event, { allowUnknownMetadata = false } = {}) {
  if (!event || typeof event !== 'object' || Array.isArray(event) || !intakeFields.every(key => Object.hasOwn(event, key))) return false;
  const { seq, eventKey, corpId, externalId, followUserId, relationEpoch, type, occurredAt, source } = event;
  if (event.eventVersion != null && ![1, 2].includes(event.eventVersion)) return false;
  if (event.addWay != null && (!Number.isSafeInteger(event.addWay) || event.addWay < 0)) return false;
  if (event.ledgerAddWay != null && (event.eventVersion !== 1 || !Number.isSafeInteger(event.ledgerAddWay) ||
      event.ledgerAddWay <= 0 || !['added','re_added'].includes(type) || event.stateChanged !== true ||
      event.timeProvisional || !event.enteredAt || !Number.isFinite(timestampMs(event.enteredAt)))) return false;
  if (event.eventVersion === 2 && (!Object.hasOwn(event, 'addWay') ||
      typeof event.timeProvisional !== 'boolean' || typeof event.stateChanged !== 'boolean' ||
      !Number.isFinite(timestampMs(event.createdAt)) ||
      (event.enteredAt != null && !Number.isFinite(timestampMs(event.enteredAt))))) return false;
  return positiveInteger(seq) && typeof eventKey === 'string' && eventKey.trim().length > 0 &&
    [corpId, externalId, followUserId].every(validWeComId) && positiveInteger(relationEpoch) &&
    (INTAKE_EVENT_TYPES.includes(type) || (allowUnknownMetadata && event.stateChanged === false &&
      typeof type === 'string' && type.trim().length > 0)) && Number.isFinite(timestampMs(occurredAt)) &&
    (type === 'transfer_deleted') === (source === WECOM_DELETE_TRANSFER_SOURCE);
}

export const CRM_V2_SCHEMA_VERSION = 2;
export const CRM_STAGES = Object.freeze(['new', 'contacting', 'proposal', 'appointed', 'won', 'sleeping', 'lost']);
export const TERMINAL_TYPES = Object.freeze(['won', 'sleeping', 'lost']);
export const TERMINAL_REASONS = Object.freeze(['明确拒绝', '预算不符', '同行广告', '客户单删', '销售删除', '其他']);
export const SABC_GRADES = Object.freeze(['S', 'A', 'B', 'C', 'pending']);
export const GRADE_SOURCES = Object.freeze(['ai', 'manual', 'rule']);
export const ACTION_BUCKETS = bucketOrder;
export const EVIDENCE_SOURCES = Object.freeze(['screenshot_vlm', 'phone_asr', 'wecom_archive', 'legacy_collector']);
export const EVIDENCE_COVERAGE = Object.freeze(['covered', 'partial', 'none']);
export const REDLINE_LEVELS = Object.freeze(['P0', 'P1', 'P2']);
export const REDLINE_CATEGORIES = Object.freeze({
  private_contact: '引导私下联系',
  private_payment: '引导向个人账户付款',
  illegal_promise: '绝对化或违规承诺',
  outcome_promise: '承诺效果',
  ad_absolute: '广告法极限词',
  service_attitude: '辱骂或人身攻击',
});
export const REDLINE_ACTIONS = Object.freeze(['confirm', 'dismiss', 'remediate']);

export function isValidStageTerminal(stage, terminalType) {
  return CRM_STAGES.includes(stage) && (TERMINAL_TYPES.includes(stage) ? terminalType === stage : terminalType === null);
}

// 兼容原契约的毫秒日期和首联标记，所有优先级均由 CRM 卡片决定。
export function computeActionBucket({ crmV2, firstContacted, nowMs }) {
  const date = value => typeof value === 'number' && Number.isFinite(timestampMs(value)) ? new Date(value).toISOString() : value;
  return actionBucket({ ...crmV2, wakeAt: date(crmV2.wakeAt), nextFollowAt: date(crmV2.nextFollowAt) },
    { firstOutgoingAt: firstContacted }, { now: nowMs }).bucket;
}
