const mapping = {
  city: ['所在城市', 'region'],
  subject: ['经营科目', 'business'],
  scale: ['校区与学员规模', 'scale'],
  needDirection: ['核心需求方向', 'focus'],
  blocker: ['未转化卡点/顾虑', 'concerns'],
  decision: ['决策人关系', 'decision'],
};

export function portraitDossierKey(key) {
  return Object.hasOwn(mapping, key) ? mapping[key][1] : undefined;
}

function category(value) {
  if (/招生|获客|引流|续费|招新|生源/.test(value)) return '招生获客';
  if (/管理|经营|排课|老师|利润|师资/.test(value)) return '校区经营';
  if (/少儿|儿童|编程|AI\s*课/i.test(value)) return '少儿AI项目';
  return null;
}

export function projectPortrait(view) {
  const fields = {};
  for (const [key, [label, source]] of Object.entries(mapping)) {
    let field = view.fields?.[source];
    if (key === 'needDirection' && (!field || field.state === 'unknown')) {
      field = view.fields?.needs;
    }
    const { value = '', state = 'unknown', manual = false, candidates = [] } = field || {};
    const latest = manual ? null : (field?.items || []).reduce((last, item) =>
      !last || Date.parse(item.at) >= Date.parse(last.at) ? item : last, null);
    fields[key] = { label, value, state, manual, ...(field?.legacy && {legacy:true}), quote: latest?.excerpt ?? null, at: latest?.at ?? null, candidates };
    if (key === 'needDirection') fields[key].category = category(value);
  }
  const summary = [fields.city, fields.subject, fields.scale].filter(field => field.state === 'value')
    .map(field => field.value.replace(/[\r\n\u2028\u2029]+/g, ' ')).join(' · ');
  return { version: view.version, fields, summary };
}
