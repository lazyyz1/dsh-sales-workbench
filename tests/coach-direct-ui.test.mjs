import test from 'node:test';
import assert from 'node:assert/strict';
import {
  coachChatCreateTurn,
  coachChatReduce,
  coachHistoryToMessages,
  coachIsOfficialDirect,
} from '../mobile-client/src/coach-logic.js';
import { createCoachChat } from '../mobile-client/src/pages/coach-chat.js';
import { setupRichDom } from './fixtures/mobile-dom.mjs';
import { pc } from './fixtures/pc-component.mjs';

const nodes = tree => tree?.tag ? [tree, ...tree.children.flatMap(nodes)] : [];
const textOf = tree => tree?.children?.map(textOf).join('') ?? (typeof tree === 'string' ? tree : '');
const sampleKnowledge = [{ ref: 'K1', title: '官方课程价格手册', url: 'https://feishu.cn/docx/official-price' }];

test('F2 · SSE 严格按显式 answerMode=official_direct 识别直出，绝不凭缺 status 盲判', () => {
  const base = coachChatCreateTurn({ requestJson: { requestId: 'req-direct', question: 'AI素养课多少钱' } });
  let direct = coachChatReduce(base, {
    event: 'meta',
    data: JSON.stringify({ requestId: 'req-direct', conversationId: 'conv-1', knowledgeStatus: 'matched', knowledge: sampleKnowledge }),
  });
  direct = coachChatReduce(direct, { event: 'delta', data: JSON.stringify({ text: 'AI素养课官方报价 2980 元/人。' }) });
  direct = coachChatReduce(direct, {
    event: 'answer',
    data: JSON.stringify({
      messageId: 'm-1',
      text: 'AI素养课官方报价 2980 元/人。',
      refs: ['K1'],
      drafts: [],
      priceVerification: { priceUnverified: false, citations: ['K1'] },
      answerMode: 'official_direct',
    }),
  });
  direct = coachChatReduce(direct, { event: 'done', data: '{}' });
  assert.equal(direct.answerMode, 'official_direct');
  assert.equal(coachIsOfficialDirect(direct), true);

  // Without explicit answerMode (even with 0 status events), MUST NOT be treated as official_direct.
  let normal = coachChatReduce(base, {
    event: 'meta',
    data: JSON.stringify({ requestId: 'req-direct', conversationId: 'conv-1', knowledgeStatus: 'matched', knowledge: sampleKnowledge }),
  });
  normal = coachChatReduce(normal, {
    event: 'answer',
    data: JSON.stringify({
      messageId: 'm-2',
      text: 'AI素养课官方报价 2980 元/人。',
      refs: ['K1'],
      drafts: [],
      priceVerification: { priceUnverified: false, citations: ['K1'] },
    }),
  });
  normal = coachChatReduce(normal, { event: 'done', data: '{}' });
  assert.equal(normal.answerMode, '');
  assert.equal(coachIsOfficialDirect(normal), false);
});

test('F2 · 未核价、含［待核价］或历史 stale 失效时立即撤销官方知识直出徽章', () => {
  const unverified = {
    status: 'done',
    stale: false,
    answerMode: 'official_direct',
    text: 'AI素养课官方报价 2980 元/人。',
    priceVerification: { priceUnverified: true, citations: [] },
  };
  assert.equal(coachIsOfficialDirect(unverified), false);

  const masked = {
    status: 'done',
    stale: false,
    answerMode: 'official_direct',
    text: 'AI素养课官方报价［待核价］。',
    priceVerification: { priceUnverified: false, citations: ['K1'] },
  };
  assert.equal(coachIsOfficialDirect(masked), false);

  const [freshHistory, staleHistory, unverifiedHistory] = coachHistoryToMessages([
    {
      messageId: 'h-1', role: 'assistant', text: 'AI素养课官方报价 2980 元/人。',
      refs: ['K1'], knowledge: sampleKnowledge, drafts: [], stale: false,
      priceVerification: { priceUnverified: false, citations: ['K1'] }, answerMode: 'official_direct',
    },
    {
      messageId: 'h-2', role: 'assistant', text: 'AI素养课官方报价 2980 元/人。',
      refs: ['K1'], knowledge: sampleKnowledge, drafts: [], stale: true,
      priceVerification: { priceUnverified: false, citations: ['K1'] }, answerMode: 'official_direct',
    },
    {
      messageId: 'h-3', role: 'assistant', text: 'AI素养课官方报价 2980 元/人。',
      refs: ['K1'], knowledge: sampleKnowledge, drafts: [], stale: false,
      priceVerification: { priceUnverified: true, citations: [] }, answerMode: 'official_direct',
    },
  ]);
  assert.equal(coachIsOfficialDirect(freshHistory), true);
  assert.equal(staleHistory.answerMode, '');
  assert.equal(coachIsOfficialDirect(staleHistory), false);
  assert.equal(coachIsOfficialDirect(unverifiedHistory), false);
});

test('F2 · 手机端与电脑端双端气泡展示官方知识直出标识并在失效或待核价时撤销', async t => {
  setupRichDom(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const mounted = createCoachChat({
    signal: ctrl.signal,
    coachMode: 'knowledge',
    request: async path => {
      if (path.includes('/suggestions')) return { items: [] };
      return { items: [] };
    },
    openStream: async () => { throw new Error('unused'); },
    toast: () => {},
  });
  mounted.hydrateConversation({
    conversationId: 'conv-direct',
    messages: [
      { messageId: 'u-1', role: 'user', text: 'AI素养课多少钱？' },
      {
        messageId: 'a-1', role: 'assistant', text: 'AI素养课官方报价 2980 元/人。',
        refs: ['K1'], knowledge: sampleKnowledge, drafts: [], stale: false,
        priceVerification: { priceUnverified: false, citations: ['K1'] }, answerMode: 'official_direct',
      },
      {
        messageId: 'a-2', role: 'assistant', text: 'AI素养课官方报价 2980 元/人。',
        refs: ['K1'], knowledge: sampleKnowledge, drafts: [], stale: true,
        priceVerification: { priceUnverified: false, citations: ['K1'] }, answerMode: 'official_direct',
      },
      {
        messageId: 'a-3', role: 'assistant', text: 'AI素养课官方报价［待核价］。',
        refs: ['K1'], knowledge: sampleKnowledge, drafts: [], stale: false,
        priceVerification: { priceUnverified: true, citations: [] }, answerMode: 'official_direct',
      },
    ],
  });
  const badges = mounted.root.all().filter(n => n.attributes?.['data-answer-mode'] === 'official_direct' || n.dataset?.answerMode === 'official_direct');
  assert.equal(badges.length, 1);
  assert.match(badges[0].textContent, /官方知识直出/);
  assert.match(badges[0].textContent, /已核对 1 份官方出处/);

  // Desktop bundled CoachAssistantBubble check
  const f = pc(['CoachAssistantBubble'], async () => Response.json({}), () => ({ sessionKind: 'sales_pc' }));
  t.after(f.dispose);
  const directTree = f.draw('CoachAssistantBubble', {
    message: {
      id: 'pc-1', role: 'assistant', status: 'done', stale: false,
      text: 'AI素养课官方报价 2980 元/人。', refs: ['K1'], knowledge: sampleKnowledge, drafts: [],
      priceVerification: { priceUnverified: false, citations: ['K1'] }, answerMode: 'official_direct',
    },
    isLatest: true,
  });
  assert.ok(nodes(directTree).some(n => n.props?.['data-answer-mode'] === 'official_direct'));
  assert.match(textOf(directTree), /官方知识直出/);

  const staleTree = f.draw('CoachAssistantBubble', {
    message: {
      id: 'pc-2', role: 'assistant', status: 'done', stale: true,
      text: 'AI素养课官方报价 2980 元/人。', refs: ['K1'], knowledge: sampleKnowledge, drafts: [],
      priceVerification: { priceUnverified: false, citations: ['K1'] }, answerMode: 'official_direct',
    },
    isLatest: true,
  });
  assert.equal(nodes(staleTree).some(n => n.props?.['data-answer-mode'] === 'official_direct'), false);
  assert.doesNotMatch(textOf(staleTree), /官方知识直出/);

  const blockedTree = f.draw('CoachAssistantBubble', {
    message: {
      id: 'pc-3', role: 'assistant', status: 'done', stale: false,
      text: 'AI素养课官方报价［待核价］。', refs: ['K1'], knowledge: sampleKnowledge, drafts: [],
      priceVerification: { priceUnverified: true, citations: [] }, answerMode: 'official_direct',
    },
    isLatest: true,
  });
  assert.equal(nodes(blockedTree).some(n => n.props?.['data-answer-mode'] === 'official_direct'), false);
  assert.match(textOf(blockedTree), /待核价 · 暂停复制/);
});
