import { contextHash } from './customer-ai-context.mjs';
import { customerGradeText } from './chat-grading.mjs';
import { RequestError } from './core/request-error.mjs';

const requireDoc = (condition, error) => { if (!condition) throw new RequestError(409, error); };
const title = '客户档案概览';
const history = '跟进纪要';
const versionPrefix = '档案概览修订 ';
const legacyVersionPrefix = '3083 概览版本 ';
const markerPrefix = '纪要编号 ';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const paragraph = value => '<p>' + escape(value) + '</p>';
const labeled = (label, value) => '<p><b>' + escape(label) + '</b> · ' + escape(value) + '</p>';
const h = (level, value) => '<h' + level + '>' + escape(value) + '</h' + level + '>';
const formatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const time = value => Number.isFinite(Date.parse(value)) ? formatter.format(new Date(value)) : '时间待核对';

function findBlock(xml, text, tag) {
  const matches = [...xml.matchAll(/<(h1|p)\b([^>]*)>(.*?)<\/\1>/gs)].filter(match =>
    (!tag || match[1] === tag) && match[3].replace(/<[^>]+>/g, '') === escape(text));
  requireDoc(matches.length <= 1, '档案存在重复管理区，请先核对');
  const block = matches[0];
  if (!block) return null;
  const id = block[2].match(/\bid="([A-Za-z0-9_-]+)"/)?.[1];
  return id ? { id, index: block.index, end: block.index + block[0].length } : null;
}

function overviewOf(snapshot, progress, marker, rowUrl) {
  const active = snapshot.picture.purchases.find(item => item.id === snapshot.picture.activePurchaseId);
  const grade = snapshot.picture.customerGrade ? customerGradeText(snapshot.picture.customerGrade) :
    active?.gradeCleared ? '已人工清空' : active?.grade ? active.grade + ' 级' :
    snapshot.picture.legacy?.grade ? '待判断（历史 ' + snapshot.picture.legacy.grade + ' 级）' : '待判断';
  const state = active?.restriction === 'won' ? '已成交' :
    active?.restriction === 'closed' || snapshot.picture.stage === '已结束' ? '已结束' : snapshot.picture.stage;
  const fields = snapshot.picture.fields || {};
  const facts = [
    ['客户', snapshot.name], ['负责人', snapshot.owner.name], ['业务／机构', fields.business?.value || fields.company?.value],
    ['购买事项', active?.name], ['正式评级', grade], ['当前状态', state],
  ].filter(([, value]) => value);
  const rows = facts.map(([label, value]) => '<tr><td><p><b>' + escape(label) + '</b></p></td><td>' +
    paragraph(value) + '</td></tr>').join('');
  return h(1, title) + '<table><colgroup><col width="140"/><col width="520"/></colgroup><tbody>' + rows +
    '</tbody></table>' + labeled('当前进展', progress) +
    '<p><a href="' + escape(rowUrl) + '">查看客户原行</a></p>' + paragraph(marker);
}

function recordsOf(snapshot) {
  const notes = snapshot.notes.filter(note => note.selected).sort((a, b) => (a.at || '').localeCompare(b.at || ''));
  return notes.flatMap(note => {
    const marker = (kind, version) => markerPrefix + contextHash([snapshot.customerId, note.group, kind, version]).slice(0, 16);
    const line = (key, quotes) => quotes.length ? labeled(key, quotes.slice(0, 3).map(item => '「' + item.text + '」').join('；')) : '';
    const initial = marker('memo', note.sourceVersion);
    const facts = note.correction ? labeled('人工修正', note.correction.text || '已清空') :
      line('客户', note.customer) + line('销售', note.sales) + line('进展', note.results);
    const advice = note.suggestion && snapshot.picture.contact.canFollow ?
      labeled('下一步建议 · 待确认', note.suggestion.replace(/^尚未执行[：:]?/, '')) : '';
    const review = note.reviewHistory?.find(item => !item.stale);
    const items = [{ marker: initial, at: note.at,
      xml: h(2, time(note.at) + ' · ' + note.channel) + facts + advice + paragraph(initial) }];
    if (review) {
      const key = marker('review', review.at);
      items.push({ marker: key, at: review.at,
        xml: h(2, time(review.at) + ' · 复盘补充') + labeled('做得好', review.effective || '待核对') +
          labeled('可改进', review.gap || '待核对') + (review.next ? labeled('下次建议 · 待确认', review.next) : '') + paragraph(key) });
    }
    if (note.correction?.at) {
      const key = marker('correction', note.correction.at);
      items.push({ marker: key, at: note.correction.at,
        xml: h(2, time(note.correction.at) + ' · 人工修订') +
          labeled('修订后的纪要', note.correction.text || '已清空') + paragraph(key) });
    }
    return items;
  }).sort((a, b) => (a.at || '').localeCompare(b.at || ''));
}

function overviewRange(xml) {
  const first = findBlock(xml, title, 'h1');
  if (!first) return null;
  const marker = [...xml.matchAll(/<p\b[^>]*>([^<]*)<\/p>/g)].map(match => match[1])
    .find(value => value.startsWith(versionPrefix) || value.startsWith(legacyVersionPrefix));
  const end = marker && findBlock(xml, marker, 'p');
  requireDoc(end && end.index > first.index, '飞书客户概览区待核对');
  return { first, end, marker, hash: contextHash(xml.slice(first.index, end.end)) };
}

export async function updateChronologicalDoc({ snapshot, progress, rowUrl, doc, readDoc, update, overviewProof }) {
  const version = versionPrefix + snapshot.version.slice(0, 16);
  const overview = overviewOf(snapshot, progress, version, rowUrl);
  const items = recordsOf(snapshot);
  requireDoc(items.length, '请先保存有实际进展的会话纪要');
  let existing = overviewRange(doc.content);
  if (!existing) {
    await update(doc, 'block_insert_after', ['--block-id', '0'],
      overview + h(1, history) + items.map(item => item.xml).join('') +
      (doc.revision_id > 1 ? h(1, '历史档案') : ''));
    doc = await readDoc();
  } else {
    if (existing.marker !== version) {
      requireDoc(existing.hash === overviewProof, '客户概览已有人工修改，请先核对');
      await update(doc, 'block_replace', ['--start-block-id', existing.first.id, '--end-block-id', existing.end.id], overview);
      doc = await readDoc();
    }
    const missing = items.filter(item => !findBlock(doc.content, item.marker, 'p'));
    if (missing.length) {
      const markers = [...doc.content.matchAll(/<p\b([^>]*)>(纪要编号 [a-f0-9]{16})<\/p>/g)];
      const tail = markers.at(-1)?.[2];
      const anchor = tail ? findBlock(doc.content, tail, 'p') : findBlock(doc.content, history, 'h1');
      requireDoc(anchor, '纪要追加位置待核对');
      await update(doc, 'block_insert_after', ['--block-id', anchor.id], missing.map(item => item.xml).join(''));
      doc = await readDoc();
    }
  }
  existing = overviewRange(doc.content);
  requireDoc(existing?.marker === version && items.every(item => findBlock(doc.content, item.marker, 'p')),
    '飞书客户概览或纪要尚未读回');
  return { doc, overviewProof: existing.hash };
}
