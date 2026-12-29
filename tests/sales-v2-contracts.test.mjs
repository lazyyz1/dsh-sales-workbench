import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as contracts from '../sales-inbox/modules/shared/contracts.mjs';
import { actionBucket } from '../sales-inbox/modules/crm-v2/view.mjs';
import { bossSalesPath } from '../sales-inbox/platform/boss-board.mjs';
import * as leads from '../sales-inbox/wecom-leads.mjs';

test('WeCom IDs reuse the existing functions and the relation key preserves all three IDs', () => {
  for (const name of ['weComCustomerId', 'isWeComCustomerId', 'validWeComId']) {
    assert.equal(contracts[name], leads[name]);
  }
  const id = contracts.weComCustomerId('wwExample', 'wmExample');
  assert.equal(id, 'WECOM-fac9d66675c277bcb4c99179');
  assert.match(id, /^WECOM-[a-f0-9]{24}$/);
  assert.ok(contracts.isWeComCustomerId(id));
  assert.equal(contracts.isWeComCustomerId(id + '0'), false);
  const parts = ['wwExample', 'wmExample', 'employee.a@1'];
  const key = contracts.relationKey(...parts);
  assert.equal(key, parts.join(':'));
  for (const index of parts.keys()) {
    assert.notEqual(contracts.relationKey(...parts.with(index, parts[index] + '-2')), key);
    for (const invalid of [undefined, 1, '', 'a:b', ' a', 'x'.repeat(129)]) {
      assert.throws(() => contracts.relationKey(...parts.with(index, invalid)), TypeError);
    }
  }
});

test('20 API groups expose the exact method/path pairs, owners, authentication and coach transport', () => {
  assert.equal(contracts.MOBILE_BASE_PATH, '/sales/m');
  assert.equal(contracts.MOBILE_API_PREFIX, '/sales/m-api');
  assert.equal(bossSalesPath, '/api/boss-board/v1/departments/sales');
  const expected = [
    ['intakeEvents', 'A', ['GET /internal/intake/events internal_service']],
    ['wecomCallback', 'A', [
      'GET /sales/callback/wecom wecom_signature', 'POST /sales/callback/wecom wecom_signature',
      'GET /sales/callback/wecom/:corpId wecom_signature', 'POST /sales/callback/wecom/:corpId wecom_signature',
    ]],
    ['wecomOAuth', 'A+B', ['GET /sales/m-api/auth/wecom/start public', 'GET /sales/m-api/auth/wecom/callback wecom_oauth_state',
      'POST /sales/m-api/auth/wecom/start sales_feishu', 'POST /sales/m-api/auth/wecom/verify sales_feishu']],
    ['feishuOAuth', 'B', ['GET /sales/m-api/auth/feishu/start public', 'GET /sales/m-api/auth/feishu/callback feishu_oauth_state']],
    ['mobileSession', 'B', ['POST /sales/m-api/auth/exchange exchange_code', 'POST /sales/m-api/auth/logout mobile_bearer']],
    ['wecomJsSdk', 'A', ['GET /sales/m-api/wecom/jssdk-sign sales_wecom']],
    ['customers', 'B', ['GET /sales/m-api/customers mobile_bearer', 'POST /sales/m-api/customers mobile_bearer',
      'DELETE /sales/m-api/customers/:id mobile_bearer', 'GET /sales/m-api/customers/cohort-review/mine mobile_bearer', 'GET /sales/m-api/view-audit settings:manage']],
    ['directives', 'B', ['GET /sales/m-api/directives mobile_bearer',
      'POST /sales/m-api/directives/:id/accept mobile_bearer', 'POST /sales/m-api/directives/:id/complete mobile_bearer']],
    ['teamCohort', 'B', ['GET /sales/m-api/team-cohort/history mobile_bearer']],
    ['readTools', 'B', [
      'GET /sales/m-api/read-tools mobile_bearer',
      'POST /sales/m-api/read-tools/sales.summary.v1 mobile_bearer',
      'POST /sales/m-api/read-tools/sales.cohort.v1 mobile_bearer',
      'POST /sales/m-api/read-tools/sales.focusCustomers.v1 mobile_bearer',
      'POST /sales/m-api/read-tools/sales.workItems.v1 mobile_bearer',
    ]],
    ['followupPlan', 'A', ['GET /sales/m-api/customers/followups mobile_bearer',
      'GET /sales/m-api/customers/:id/followups mobile_bearer', 'POST /sales/m-api/customers/:id/followups sales_wecom',
      'GET /sales/m-api/customers/:id/followups/transcript mobile_bearer', 'POST /sales/m-api/customers/:id/followups/transcript sales_wecom']],
    ['customerDetail', 'B', ['GET /sales/m-api/customers/:id mobile_bearer', 'GET /sales/m-api/customers/by-external mobile_bearer',
      'GET /sales/m-api/customers/:id/profile mobile_bearer', 'POST /sales/m-api/customers/:id/profile/review sales_wecom',
      'GET /sales/m-api/customers/:id/portrait mobile_bearer', 'POST /sales/m-api/customers/:id/portrait mobile_bearer']],
    ['crm', 'B', [
      'POST /sales/m-api/customers/:id/crm sales_wecom',
      'POST /sales/m-api/customers/:id/crm/confirm-grade sales_wecom',
      'POST /sales/m-api/customers/:id/crm/suggestion sales_wecom',
      'GET /sales/m-api/customers/:id/deals mobile_bearer',
      'POST /sales/m-api/customers/:id/deals sales_wecom',
      'POST /sales/m-api/customers/:id/deals/revoke sales_wecom',
      'POST /sales/m-api/customers/:id/quick-note sales_wecom',
      'POST /sales/m-api/customers/:id/disposition sales_wecom',
    ]],
    ['tacticCases', 'B', ['GET /sales/m-api/tactics/cases mobile_bearer', 'POST /sales/m-api/tactics/cases mobile_bearer',
      'POST /sales/m-api/tactics/cases/:id/approve mobile_bearer', 'POST /sales/m-api/tactics/cases/:id/revoke mobile_bearer']],
    ['evidence', 'A', ['GET /sales/m-api/customers/:id/evidence mobile_bearer', 'GET /sales/m-api/customers/:id/recording-media signed_mobile_bearer',
      'GET /sales/m-api/overnight-card/mine mobile_bearer',
      'GET /sales/m-api/material-focus/mine mobile_bearer',
      'GET /sales/m-api/customers/:id/private-review mobile_bearer',
      'GET /sales/m-api/customers/:id/screenshot-media signed_mobile_bearer', 'POST /sales/m-api/customers/:id/recordings sales_wecom',
      'POST /sales/m-api/customers/:id/speaker-review sales_wecom', 'POST /sales/m-api/customers/:id/call-positions sales_wecom', 'GET /sales/m-api/pending-calls sales_wecom']],
    ['screenshots', 'A', ['POST /sales/m-api/customers/:id/screenshots sales_wecom', 'POST /sales/m-api/customers/:id/screenshots/confirm sales_wecom',
      'GET /sales/m-api/customers/:id/screenshots/pending sales_wecom', 'GET /sales/m-api/screenshot-jobs sales_wecom',
      'POST /sales/m-api/customers/:id/screenshots/discard sales_wecom']],
    ['bossSales', 'A+B', ['GET ' + bossSalesPath + ' cookie_or_mobile_bearer', 'POST /sales/m-api/boss/radar boss_feishu']],
    ['redline', 'A+B', ['GET /sales/m-api/redline/alerts mobile_bearer', 'POST /sales/m-api/redline/alerts/:id/resolve mobile_bearer']],
    ['sidebarCoach', 'B', ['POST /sales/m-api/sidebar/coach sales_wecom', 'POST /sales/m-api/coach/general sales_wecom',
      'POST /sales/m-api/coach/voice-transcribe sales_wecom', 'POST /sales/m-api/coach/screenshot-ocr sales_wecom',
      'POST /sales/m-api/coach/chat sales_wecom', 'GET /sales/m-api/coach/conversations sales_wecom',
      'GET /sales/m-api/coach/conversations/:id sales_wecom', 'GET /sales/m-api/coach/suggestions sales_wecom']],
    ['handoffsAndMoments', 'B', [
      'GET /sales/m-api/customers/:id/handoffs mobile_bearer', 'POST /sales/m-api/customers/:id/handoffs sales_wecom',
      'POST /sales/m-api/moments/draft sales_wecom',
      'GET /sales/m-api/moments/today sales_wecom', 'POST /sales/m-api/moments/checkin sales_wecom',
      'POST /sales/m-api/moments/checkin/:id/undo sales_wecom', 'POST /sales/m-api/moments/nurture sales_wecom',
    ]],
  ];
  assert.equal(contracts.API_CONTRACTS.length, 20);
  const seen = new Set();
  for (const [id, owner, operations] of expected) {
    const group = contracts.API_CONTRACTS.find(item => item.id === id);
    assert.ok(group, id);
    assert.equal(group.owner, owner, id);
    const actual = group.routes.map(({ method, path, auth, responseType }) => {
      const key = method + ' ' + path;
      assert.ok(!seen.has(key), 'duplicate ' + key);
      seen.add(key);
      if (!['intakeEvents', 'wecomCallback'].includes(id) && path !== bossSalesPath) {
        assert.ok(path.startsWith(contracts.MOBILE_API_PREFIX + '/'), path);
      }
      assert.equal(responseType, id === 'sidebarCoach' && method === 'POST' &&
        !['/sales/m-api/coach/voice-transcribe', '/sales/m-api/coach/screenshot-ocr'].includes(path)
        ? 'text/event-stream' : undefined);
      return key + ' ' + auth;
    });
    assert.deepEqual(actual.sort(), operations.sort(), id);
  }
});

test('mobile bearer accepts only the exact prefix, alphabet and 43 character token', () => {
  assert.equal(contracts.MOBILE_TOKEN_PREFIX, 'dsh_m_');
  const bearer = 'Bearer dsh_m_';
  const token = 'AZaz09_-'.repeat(5) + 'abc';
  for (const scheme of ['Bearer', 'bearer', 'BEARER', 'bEaReR']) {
    assert.match(scheme + ' dsh_m_' + token, contracts.MOBILE_BEARER_PATTERN);
  }
  for (const value of [
    bearer + token.slice(1), bearer + token + 'x', 'Bearer DSH_M_' + token, bearer + token + '=', bearer + token + '+',
    bearer + token + '/', bearer + token + '中', bearer + token + '\n', ' ' + bearer + token,
    'Bearer  dsh_m_' + token, 'Bearer dsh_' + token, 'dsh_m_' + token,
  ]) assert.doesNotMatch(value, contracts.MOBILE_BEARER_PATTERN);
});

test('published vocabulary, limits and nested contract records are immutable', () => {
  function checkFrozen(value) {
    if (!value || typeof value !== 'object') return;
    assert.ok(Object.isFrozen(value));
    Object.values(value).forEach(checkFrozen);
  }
  Object.values(contracts).forEach(checkFrozen);
  assert.deepEqual(contracts.HARD_CONSTRAINTS, { feishuIdempotencyWindowMs: 3300000 });
  assert.deepEqual(contracts.DEFAULT_LIMITS, {
    screenshotMaxBytes: 10485760, screenshotMaxCount: 9, screenshotOriginalsMaxBytes: 31457280,
    screenshotMaxParts: 8, screenshotRequestMaxBytes: 67108864,
    screenshotMimeTypes: ['image/jpeg', 'image/png', 'image/webp'], screenshotRetentionDays: 30,
    pasteMaxChars: 6000, screenshotConfirmMaxBytes: 5242880, customerJsonMaxBytes: 16384, speakerReviewMaxBytes: 3145728, handoffJsonMaxBytes: 32768, momentsJsonMaxBytes: 16384,
    coachJsonMaxBytes: 65536, mobileTokenTtlMs: 43200000,
    exchangeCodeTtlMs: 60000, bindTicketTtlMs: 60000, sseTimeoutMs: 75000, pollIntervalMs: 60000,
    newAccountAgeDays: 30, newAccountDailyLimit: 20, matureAccountHourlyLimit: 20, matureAccountDailyLimit: 80,
    singleDeleteRate: 0.15, singleDeleteMinCount: 5, customerPageSize: 20, customerMaxPageSize: 50,
    evidencePageSize: 50, evidenceMaxPageSize: 200, coachDailyLimitPerPerson: 30,
  });
  assert.deepEqual(contracts.SESSION_KINDS, { SALES_WECOM: 'sales_wecom', SALES_FEISHU: 'sales_feishu', BOSS_FEISHU: 'boss_feishu', SALES_PC: 'sales_pc' });
  const errors = [
    'DIRECTIVE_NOT_FOUND',
    'DIRECTIVE_VERSION_CONFLICT',
    'DIRECTIVE_INVALID_STATE',
    'DIRECTIVE_DND_BLOCKS_FOLLOWUP',
    'DIRECTIVE_DND_ACK_REQUIRED',
    'DIRECTIVE_CHANNEL_BLOCKED',
    'DIRECTIVE_RECEIPT_REQUIRED',
    'DIRECTIVE_ASSIGNEE_INVALID',
    'DIRECTIVE_CONTEXT_INVALID',
    'DIRECTIVE_DRAFT_BACKLOG_LIMIT',
    'IDEMPOTENCY_CONFLICT',

    'UNAUTHORIZED', 'SESSION_REVOKED', 'BINDING_REQUIRED', 'BINDING_UNVERIFIED', 'FORBIDDEN_SCOPE',
    'READ_ONLY', 'MANUAL_CUSTOMER_ONLY', 'ACTIVE_DEAL_BLOCKS_DELETE', 'RATE_LIMITED',
    'VERSION_CONFLICT', 'PAYLOAD_TOO_LARGE', 'BODY_TOO_LARGE', 'VLM_UNCONFIGURED', 'VLM_CONFIG_INVALID',
    'UNSUPPORTED_MEDIA_TYPE', 'VOICE_EMPTY', 'VOICE_UNAVAILABLE', 'VOICE_ASR_UNAVAILABLE', 'VOICE_TOO_LARGE', 'VOICE_INVALID_AUDIO',
    'COACH_SCREENSHOT_EMPTY', 'COACH_SCREENSHOT_TOO_LARGE', 'COACH_SCREENSHOT_INVALID_IMAGE',
    'WECOM_AGENT_CHANGED', 'SCREENSHOT_MISMATCH', 'SCREENSHOT_QUEUE_FULL', 'INVALID_ROW_MAPPING', 'AMBIGUOUS_ROW_MAPPING', 'EVIDENCE_REVOKED',
    'DIRECTION_REQUIRED', 'HIGH_RISK_REVIEW_REQUIRED',
    'ALREADY_RESOLVED', 'EXCHANGE_CODE_INVALID', 'BIND_IDENTITY_INVALID', 'BIND_TICKET_INVALID',
    'MOBILE_SESSION_ARGUMENT', 'MOBILE_SESSION_INVALID', 'MOBILE_SESSION_EXPIRED', 'MOBILE_SESSION_VIEW_CHANGED', 'IDEMPOTENCY_KEY_REUSED', 'WECOM_BINDING_REQUIRED', 'MOBILE_SESSION_KIND_FORBIDDEN',
    'MOBILE_PERSON_INACTIVE', 'MOBILE_SALES_REVOKED', 'MOBILE_CREDENTIAL_REVOKED', 'MOBILE_BINDING_REVOKED',
    'MOBILE_BOARD_FORBIDDEN', 'MOBILE_ACCESS_REVOKED', 'MOBILE_SCOPE_FORBIDDEN', 'INVALID_ARGUMENT',
    'CURSOR_INVALID', 'CUSTOMER_NOT_FOUND', 'METHOD_NOT_ALLOWED', 'CRM_NOT_MIGRATED', 'DEAL_REQUIRED',
    'DEAL_NOT_FOUND', 'DEAL_REQUEST_CONFLICT', 'CUSTOMER_CLOSED',
    'CONTACT_RESTRICTED', 'PURCHASE_SELECTION_REQUIRED', 'PURCHASE_TARGET_MISMATCH', 'CONTACT_CHANNEL_BLOCKED',
    'NO_SUGGESTION', 'SUGGESTION_CHANGED', 'NOT_WON', 'BATCH_NOT_CONFIRMED',
    'SANDBOX_BLOCKED', 'AI_DISABLED', 'AI_QUOTA_EXCEEDED', 'AI_TIMEOUT', 'AI_OUTPUT_INVALID',
    'AI_UPSTREAM_ERROR', 'MODEL_LIMIT', 'MODEL_PAUSED', 'CLIENT_DISCONNECTED', 'CUSTOMER_ACCESS_REVOKED',
    'DRAFTS_BLOCKED', 'NURTURE_MODE', 'DUPLICATE_CHECKIN', 'CHECKIN_NOT_FOUND',
    'MOMENTS_RETIRED', 'COACH_REQUEST_IN_PROGRESS', 'COACH_CONVERSATION_MISMATCH',
  ];
  assert.deepEqual(contracts.MOBILE_ERROR_CODES, Object.fromEntries(errors.map(code => [code, code])));
  assert.deepEqual(contracts.CRM_V2_EXTRA_FIELDS, ['schema', 'terminalAt', 'gradeLastCustomerAt', 'contactRestrictionReason']);
  assert.equal(contracts.CRM_V2_SCHEMA_VERSION, 2);
  const vocabulary = {
    INTAKE_EVENT_TYPES: ['added', 're_added', 'deleted_by_customer', 'deleted_by_staff', 'transfer_deleted', 'owner_changed', 'transfer_fail', 'profile_updated'],
    FRIEND_STATUSES: ['active', 'deleted_by_customer', 'deleted_by_staff', 'transferred', 'unknown_missing'],
    PUBLISH_STATUSES: ['pending', 'sent', 'needs-review'],
    CRM_STAGES: ['new', 'contacting', 'proposal', 'appointed', 'won', 'sleeping', 'lost'],
    TERMINAL_TYPES: ['won', 'sleeping', 'lost'], TERMINAL_REASONS: ['明确拒绝', '预算不符', '同行广告', '客户单删', '销售删除', '其他'],
    SABC_GRADES: ['S', 'A', 'B', 'C', 'pending'], GRADE_SOURCES: ['ai', 'manual', 'rule'],
    ACTION_BUCKETS: ['P0_URGENT', 'P1_OVERDUE', 'P1_DUE', 'P2_WAITING', 'P3_CLOSED'],
    EVIDENCE_SOURCES: ['screenshot_vlm', 'phone_asr', 'wecom_archive', 'legacy_collector'], EVIDENCE_COVERAGE: ['covered', 'partial', 'none'],
    REDLINE_LEVELS: ['P0', 'P1', 'P2'], REDLINE_ACTIONS: ['confirm', 'dismiss', 'remediate'],
  };
  for (const [name, values] of Object.entries(vocabulary)) assert.deepEqual(contracts[name], values, name);
});

const event = Object.freeze({
  seq: 1, eventKey: 'callback:1', corpId: 'corp', externalId: 'external', followUserId: 'employee',
  relationEpoch: 1, type: 'added', occurredAt: '2026-12-07T09:30:00+08:00',
});

test('intake accepts every M1 type and distinguishes a transfer deletion from an ordinary deletion', () => {
  assert.equal(contracts.WECOM_DELETE_TRANSFER_SOURCE, 'DELETE_BY_TRANSFER');
  for (const type of contracts.INTAKE_EVENT_TYPES) {
    const candidate = { ...event, type };
    assert.equal(contracts.validateIntakeEvent(candidate), type !== 'transfer_deleted', type);
    assert.equal(contracts.validateIntakeEvent({ ...candidate, source: 'DELETE_BY_TRANSFER' }), type === 'transfer_deleted', type);
  }
  assert.equal(contracts.validateIntakeEvent({ ...event, type: 'transfer_deleted', source: 'OTHER' }), false);
});

test('intake rejects missing fields, invalid identities, counters, types and timestamps', () => {
  for (const input of [null, undefined, false, 'added', [], Object.create(event)]) assert.equal(contracts.validateIntakeEvent(input), false);
  for (const key of Object.keys(event)) {
    const candidate = { ...event };
    delete candidate[key];
    assert.equal(contracts.validateIntakeEvent(candidate), false, key);
  }
  const badCounters = [0, -1, 0.5, '1', Number.MAX_SAFE_INTEGER + 1];
  const badIds = [null, '', 'a:b', 'a/b', 'x'.repeat(129)];
  const invalid = {
    seq: badCounters, relationEpoch: badCounters, eventKey: [' ', 1], corpId: badIds, externalId: badIds,
    followUserId: badIds, type: ['removed', 'DELETE_BY_TRANSFER'],
    occurredAt: [null, false, {}, NaN, Infinity, '0', 'yesterday', '2026-02-30T00:00:00Z', '2026-12-07T27:00:00Z'],
  };
  for (const [key, values] of Object.entries(invalid)) {
    for (const value of values) assert.equal(contracts.validateIntakeEvent({ ...event, [key]: value }), false, key);
  }
});

test('active stages require explicit null and terminal stages require their own terminal type', () => {
  const active = ['new', 'contacting', 'proposal', 'appointed'];
  const terminal = ['won', 'sleeping', 'lost'];
  for (const stage of [...active, ...terminal, undefined, null, '', 'unknown']) {
    for (const terminalType of [null, ...terminal, ...active, undefined, '', 'unknown']) {
      const expected = active.includes(stage) && terminalType === null || terminal.includes(stage) && terminalType === stage;
      assert.equal(contracts.isValidStageTerminal(stage, terminalType), expected, JSON.stringify([stage, terminalType]));
    }
  }
});

const nowMs = Date.parse('2026-12-07T10:00:00+08:00');
const todayEndMs = Date.parse('2026-12-07T23:59:59.999+08:00');
const incoming = Object.freeze({ direction: 'incoming' });
const outgoing = Object.freeze({ direction: 'outgoing' });
function bucket(crmV2, latestEvidence = outgoing, firstContacted = true) {
  return contracts.computeActionBucket({ crmV2: Object.freeze(crmV2), latestEvidence, firstContacted, nowMs, todayEndMs });
}

test('纯日期跟进和休眠唤醒按上海业务日分组，与待办一致', () => {
  const todayEndMs = Date.parse('2026-12-09T23:59:59.999+08:00');
  for (const hour of ['00', '15']) {
    const nowMs = Date.parse('2026-12-09T' + hour + ':00:00+08:00');
    for (const [date, active, sleeping] of [
      ['2026-12-09', 'P1_DUE', 'P1_DUE'],
      ['2026-12-08', 'P1_OVERDUE', 'P1_OVERDUE'],
      ['2026-12-10', 'P2_WAITING', 'P3_CLOSED'],
    ]) {
      for (const [crmV2, expected] of [
        [{ stage: 'contacting', nextFollowAt: date }, active], [{ terminalType: 'sleeping', wakeAt: date }, sleeping],
      ]) {
        const board = contracts.computeActionBucket({ crmV2, firstContacted: true, nowMs, todayEndMs });
        assert.equal(board, expected);
        assert.equal(board, actionBucket(crmV2, null, { now: nowMs }).bucket);
      }
    }
  }
});

test('closed and sleeping customers take priority over evidence, first contact and follow-up', () => {
  for (const terminalType of ['won', 'lost']) {
    assert.equal(bucket({ terminalType, nextFollowAt: nowMs - 1 }, incoming), 'P3_CLOSED');
    assert.equal(bucket({ terminalType }, outgoing, false), 'P3_CLOSED');
  }
  for (const [wakeAt, expected] of [
    [undefined, 'P1_DUE'], [null, 'P1_DUE'], ['not-a-date', 'P1_DUE'], [todayEndMs + 1, 'P3_CLOSED'],
    [todayEndMs, 'P1_DUE'], [nowMs + 1, 'P1_DUE'], [nowMs, 'P1_DUE'], [nowMs - 1, 'P1_DUE'], [nowMs - 86400000, 'P1_OVERDUE'],
  ]) assert.equal(bucket({ terminalType: 'sleeping', wakeAt, nextFollowAt: nowMs - 1 }, incoming, false), expected, String(wakeAt));
});

test('active customers use first contact and the Shanghai due date regardless of latest message direction', () => {
  const overdue = { stage: 'contacting', terminalType: null, nextFollowAt: nowMs - 86400000 };
  assert.equal(bucket({ ...overdue, stage: 'new' }, outgoing, false), 'P0_URGENT');
  assert.equal(bucket(overdue, incoming), 'P1_OVERDUE');
  assert.equal(bucket(overdue, { ...incoming, revokedAt: null }), 'P1_OVERDUE');
  for (const latest of [outgoing, null, { ...incoming, revokedAt: 0 }, { ...incoming, revoked: true }, { ...incoming, status: 'revoked' }]) {
    assert.equal(bucket(overdue, latest), 'P1_OVERDUE');
  }
  for (const [nextFollowAt, expected] of [
    ['2026-12-07T09:59:59.999+08:00', 'P1_DUE'], [nowMs, 'P1_DUE'], [nowMs + 1, 'P1_DUE'],
    ['2026-12-07T23:59:59.999+08:00', 'P1_DUE'], [todayEndMs + 1, 'P2_WAITING'],
    [undefined, 'P2_WAITING'], [null, 'P2_WAITING'], ['', 'P2_WAITING'], ['invalid', 'P2_WAITING'],
  ]) assert.equal(bucket({ terminalType: null, nextFollowAt }), expected, String(nextFollowAt));
});
