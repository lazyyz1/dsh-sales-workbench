import { sampleChat } from './portrait-acceptance.mjs';

export const workbenchProduct = '销售工作台';
export const course = 'AI课程';
export const initialPurchaseMessages = [
  ['fit', '我们要用销售工作台减少销售漏跟进'],
  ['progress', '销售工作台我愿意评估你们的部署方案，也可以给你业务数据'],
  ['budget', '销售工作台预算5万'],
];
export const completePurchaseMessages = [
  ['plan', '销售工作台 V1 实施方案包含客户归档与日报交付', 'outgoing'],
  ['quote', '销售工作台 V1 报价5万元且有效至2026年11月30日', 'outgoing'],
  ['planAccepted', '销售工作台我认可 V1 方案的交付范围', 'incoming', 'plan'],
  ['quoteAccepted', '销售工作台我确认接受 V1 报价5万元', 'incoming', 'quote'],
  ['funds', '销售工作台现有预算已批并且可以按报价支付'],
  ['decision', '销售工作台由我和合伙人共同决定'],
  ['buy', '销售工作台我们确认2026年11月27日签约付款'],
];
export const revisedQuote = [['quote', '销售工作台 V2 报价6万元且有效至2026年12月10日', 'outgoing']];
export const stopped = [['stop', '以后不要再联系我']];

export function samplePurchaseChats(entries, start = 0) {
  return entries.map(([, text, direction], index) => sampleChat(start + index, text, direction));
}

export function responsesFor(input, definitions) {
  return definitions.flatMap(({ name, entries }) => {
    const byKind = new Map();
    const signals = entries.flatMap(([kind, quote, , basis]) => {
      const message = input.messages.find(item => item.text === quote);
      if (!message) return [];
      byKind.set(kind, message.ref);
      return [{ kind, quote: quote.split('，')[0], ref: message.ref, ...(basis && { basisRef: byKind.get(basis) }) }];
    });
    const root = signals.find(item => item.kind === 'fit') || signals.find(item => item.kind === 'interest');
    return root ? [{ name, ref: root.ref, quote: root.quote, signals }] : [];
  });
}

export function defaultPurchaseResponse(input) {
  return responsesFor(input, [{ name: workbenchProduct,
    entries: [...initialPurchaseMessages, ...completePurchaseMessages, ...revisedQuote, ...stopped] }]);
}
