import { pagePrompt } from './page-dialog.js';
import { profileSourcePath, profileCanCorrect, profileChangeList, profileMissingSummary, profileOriginLabel, profilePartitionGroups, profileProgressSummary, profileVisibleCount } from './profile-facts.js';
import { actionButton, element } from './ui.js';
import { chatSheet } from './pages/chat-workspace.js';

// 手机 H5 与企微侧栏共用的四组客户事实画像 DOM 组件（严格使用文本节点，不拼接 HTML）。

export function renderGradeReviewHint(reviewHint, onLocate) {
  if (!reviewHint || typeof reviewHint !== 'object') return null;
  const label = typeof reviewHint.label === 'string' && reviewHint.label.trim() ? reviewHint.label.trim() : '建议复核';
  const reason = typeof reviewHint.reason === 'string' ? reviewHint.reason.trim() : '';
  const btn = actionButton('', () => onLocate?.(reviewHint));
  btn.className = 'facts-grade-hint';
  btn.setAttribute('aria-label', label + (reason ? '：' + reason : '') + '，点开看原文');
  btn.append(element('span', label, 'facts-badge warn'));
  if (reason) btn.append(element('span', reason, 'facts-grade-hint-reason'));
  btn.append(element('span', '看原文 ›', 'facts-grade-hint-link'));
  return btn;
}

export function renderFactsProfileError(error, onRetry) {
  const card = element('section', undefined, 'detail-card facts-profile facts-profile-error');
  card.setAttribute('aria-label', '客户画像加载失败');
  card.append(element('h2', '客户画像'));
  const msg = element('p', error?.message || '客户画像加载失败，请重试。', 'form-error');
  msg.setAttribute('role', 'alert');
  card.append(msg);
  if (onRetry) {
    const retry = actionButton('重试', onRetry);
    retry.className = 'action primary facts-btn';
    card.append(retry);
  }
  return card;
}

function originalButton(parent,profile,item,request,signal) {
  const panel=element('div',undefined,'facts-ev-quote');
  panel.hidden=true;
  let serial=0, blobUrl;
  const clear=()=>{
    ++serial;
    if(blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl=null;
    panel.replaceChildren();
  };
  signal?.addEventListener('abort',clear,{once:true});
  async function load(offset) {
    clear();
    const ticket=serial;
    panel.textContent='正在读取原文…';
    try {
      const data=await request(profileSourcePath(profile,item,offset),{signal});
      if(signal?.aborted || serial!==ticket) return;
      panel.replaceChildren();
      if(data.before)panel.append(actionButton('前五句',()=>load(offset-5)));
      for(const line of data.rows)panel.append(element(line.hit?'mark':'p',line.speaker+' · '+line.text));
      if(data.after)panel.append(actionButton('后五句',()=>load(offset+5)));
      if(data.audio) {
        const play=actionButton('播放对应录音',async()=>{
          play.disabled=true;
          try {
            const blob=await request.fetchBlob(data.audio.url,{signal,customerId:profile.id,timeoutMs:120000});
            if(signal?.aborted||serial!==ticket||!panel.isConnected)return;
            blobUrl=URL.createObjectURL(blob);
            const audio=element('audio');
            audio.controls=true;
            audio.src=blobUrl+'#t='+data.audio.start+(data.audio.end>data.audio.start?','+data.audio.end:'');
            play.replaceWith(audio);
            await audio.play().catch(()=>{});
          } catch {play.textContent='播放失败，请重试'; play.disabled=false;}
        });
        panel.append(play);
      }
    }catch {if(!signal?.aborted&&serial===ticket)panel.textContent='原文已变更或不可见，请刷新后重试。';}
  }
  parent.append(panel);
  const button=actionButton('看原文',()=>{
    panel.hidden=!panel.hidden;
    button.textContent=panel.hidden?'看原文':'收起原文';
    button.setAttribute('aria-expanded',String(!panel.hidden));
    if(panel.hidden)clear();else void load(0);
  });
  return button;
}

export function openFactsEvidenceSheet({ profile, request, fieldView, focusEntry = null, readOnly = false, busy = false, signal, formatTime, onReview, onLocate }) {
  const sheet = chatSheet(fieldView.label + ' · 依据', signal);
  const body = sheet.body;
  body.classList.add('facts-evidence-sheet');
  const list = focusEntry ? [focusEntry, ...fieldView.entries.filter(item => item !== focusEntry)] : fieldView.entries;
  if (!list.length) {
    body.append(element('p', '暂无可查看的依据。', 'list-state'));
    sheet.open();
    return sheet;
  }
  for (const entry of list) {
    const item = entry.item;
    const card = element('article', undefined, 'facts-ev-card');
    const head = element('div', undefined, 'facts-ev-head');
    head.append(element('strong', entry.value || '—'));
    head.append(element('span', entry.badge, 'facts-badge ' + (entry.kind === 'candidate' ? 'warn' : entry.kind === 'manual' ? 'info' : 'ok')));
    if (entry.legacy) head.append(element('span', '旧画像', 'facts-badge muted'));
    card.append(head);

    if (item?.excerpt) {
      card.append(element('blockquote', '“' + item.excerpt + '”', 'facts-ev-quote'));
    } else if (entry.manual) {
      card.append(element('p', '由负责销售人工填写或确认。', 'facts-ev-meta'));
    }

    if (item) {
      const metaParts = [];
      if (item.actor) metaParts.push('说话人：' + item.actor);
      if (item.at) metaParts.push('时间：' + (formatTime ? formatTime(item.at) : item.at));
      if (item.origin) metaParts.push('来源：' + profileOriginLabel(item.origin));
      if (metaParts.length) card.append(element('p', metaParts.join(' · '), 'facts-ev-meta'));
      if (item.questionText) card.append(element('p', '对应提问：' + item.questionText, 'facts-ev-meta'));
      if (item.answerQuote) card.append(element('p', '已答复：' + item.answerQuote, 'facts-ev-meta'));
    }

    const ops = element('div', undefined, 'facts-ev-ops');
    if (item && (item.origin || item.evidenceId || item.location)) {
      const locateBtn = request && item.evidenceId ? originalButton(card,profile,item,request,signal) : actionButton('看原文', () => {
        sheet.close();
        onLocate?.(item);
      });
      locateBtn.className = 'action facts-btn';
      ops.append(locateBtn);
    }
    if (!readOnly && entry.kind === 'candidate' && item?.id && onReview) {
      const acceptBtn = actionButton('确认', () => {
        sheet.close();
        onReview(item, 'accept');
      });
      acceptBtn.className = 'action cobalt-soft facts-btn';
      acceptBtn.disabled = busy;
      const rejectBtn = actionButton('不对', () => {
        sheet.close();
        onReview(item, 'reject');
      });
      rejectBtn.className = 'action quiet facts-btn';
      rejectBtn.disabled = busy;
      ops.append(acceptBtn, rejectBtn);
    }
    if (ops.childNodes.length) card.append(ops);
    body.append(card);
  }
  sheet.open();
  return sheet;
}

export function renderFactsProfilePanel({
  profile,
  readOnly = false,
  canEditPortrait = false,
  busy = false,
  notice = null,
  expandedFields = new Set(),
  expandedChanges = false,
  expandedMissing = false,
  onToggleField,
  onToggleChanges,
  onToggleMissing,
  onReview,
  onEditField,
  onRestoreField,
  onAskGap = null,
  onInspectField,
  onLocateEvidence, request, signal,
}) {
  const wrap = element('section', undefined, 'detail-card facts-profile');
  wrap.setAttribute('aria-label', '客户画像');

  const head = element('div', undefined, 'facts-head');
  head.append(element('h2', '客户画像'));
  const prog = profileProgressSummary(profile?.progress);
  const progressBar = element('div', undefined, 'facts-progress-row');
  if (prog.organizeText) {
    progressBar.append(element('span', prog.organizeText, 'facts-badge ' + (prog.complete ? 'ok' : 'info')));
  }
  if (prog.failedText) {
    progressBar.append(element('span', prog.failedText, 'facts-badge danger'));
  }
  if (prog.reviewText) {
    progressBar.append(element('span', prog.reviewText, 'facts-badge warn'));
  }
  if (progressBar.childNodes.length) head.append(progressBar);
  wrap.append(head);

  if (notice?.text) {
    const alert = element('div', undefined, 'facts-notice' + (notice.error ? ' is-error' : ''));
    alert.setAttribute('role', notice.error ? 'alert' : 'status');
    alert.append(element('span', notice.text));
    if (notice.retry) {
      const retryBtn = actionButton('重试', notice.retry);
      retryBtn.className = 'action facts-btn';
      retryBtn.disabled = busy;
      alert.append(retryBtn);
    }
    wrap.append(alert);
  }

  // 顶部一行「这次变了什么」：没有变化时不占位。
  const changes = profileChangeList(profile?.changes, profile?.groups);
  if (changes.length) {
    const changeBox = element('div', undefined, 'facts-changes');
    const cHead = element('div', undefined, 'facts-changes-head');
    cHead.append(element('strong', '这次变了什么'));
    if (changes.length > 3 && onToggleChanges) {
      const toggle = actionButton(expandedChanges ? '收起' : '展开全部 ' + changes.length + ' 条', onToggleChanges);
      toggle.className = 'action quiet facts-btn facts-btn-sm';
      toggle.setAttribute('aria-expanded', String(expandedChanges));
      cHead.append(toggle);
    }
    changeBox.append(cHead);
    const list = element('ul', undefined, 'facts-change-list');
    const shownChanges = expandedChanges ? changes : changes.slice(0, 3);
    for (const item of shownChanges) {
      const li = element('li', undefined, 'facts-change-item');
      const tone = item.kind === '失效' ? 'danger' : item.kind === '改口' ? 'warn' : 'ok';
      li.append(element('span', item.kind, 'facts-badge ' + tone), element('span', item.text, 'facts-change-text'));
      list.append(li);
    }
    changeBox.append(list);
    wrap.append(changeBox);
  }

  const partition = profilePartitionGroups(profile?.groups);
  if (partition.groups.length) {
    const groupsEl = element('div', undefined, 'facts-groups');
    for (const group of partition.groups) {
      const gSection = element('div', undefined, 'facts-group');
      gSection.dataset.group = group.key;
      gSection.append(element('h3', group.title, 'facts-group-title'));
      const fieldsEl = element('div', undefined, 'facts-fields');
      for (const fv of group.fields) {
        const fBox = element('div', undefined, 'facts-field');
        fBox.dataset.field = fv.key;
        const fHead = element('div', undefined, 'facts-field-head');
        fHead.append(element('span', fv.label, 'facts-field-label'));
        if (!fv.restricted && !readOnly && canEditPortrait && fv.portraitKey) {
          const ops = element('div', undefined, 'facts-field-ops');
          if (fv.field.manual && onRestoreField) {
            const rst = actionButton('还原', () => onRestoreField(fv.key, fv.portraitKey, fv.label));
            rst.className = 'action quiet facts-btn facts-btn-sm';
            rst.disabled = busy;
            ops.append(rst);
          }
          if (onEditField) {
            const editBtn = actionButton('改', () => onEditField(fv.key, fv.portraitKey, fv.label, fv.field.value || ''));
            editBtn.className = 'action quiet facts-btn facts-btn-sm';
            editBtn.setAttribute('aria-label', '编辑' + fv.label);
            editBtn.disabled = busy;
            ops.append(editBtn);
          }
          fHead.append(ops);
        }
        fBox.append(fHead);

        if (fv.restricted) {
          fBox.append(element('p', '仅负责人和老板可见', 'facts-restricted'));
          fieldsEl.append(fBox);
          continue;
        }

        const isExpanded = expandedFields.has(fv.key);
        const shown = profileVisibleCount(fv.entries);
        const visible = isExpanded ? fv.entries : fv.entries.slice(0, shown);
        const entryList = element('div', undefined, 'facts-entries');
        for (const entry of visible) {
          const eRow = element('div', undefined, 'facts-entry');
          eRow.dataset.kind = entry.kind;
          const main = element('div', undefined, 'facts-entry-main');
          const badges = element('div', undefined, 'facts-entry-badges');
          const tone = entry.kind === 'candidate' ? 'warn' : entry.kind === 'manual' ? 'info' : entry.kind === 'withdrawn' ? 'danger' : 'ok';
          badges.append(element('span', entry.badge, 'facts-badge ' + tone));
          if (entry.legacy) badges.append(element('span', '旧画像', 'facts-badge muted'));
          if (entry.item?.actor && entry.item.actor !== '客户') {
            badges.append(element('span', entry.item.actor, 'facts-badge muted'));
          }
          if (entry.mentions > 1) badges.append(element('span', '提到 ' + entry.mentions + ' 次', 'facts-badge muted'));
          if (entry.item?.answered === true) {
            badges.append(element('span', '已答复', 'facts-badge info'));
          }
          main.append(badges, element('span', entry.value || '—', 'facts-entry-val'));
          eRow.append(main);

          const eOps = element('div', undefined, 'facts-entry-ops');
          if (entry.item && onInspectField) {
            const inspectBtn = actionButton('看依据', () => onInspectField(fv, entry));
            inspectBtn.className = 'action quiet facts-btn facts-btn-sm';
            inspectBtn.setAttribute('aria-label', '查看' + fv.label + '依据');
            eOps.append(inspectBtn);
          }
          if (entry.item && (entry.item.origin || entry.item.evidenceId || entry.item.location) && onLocateEvidence) {
            const srcBtn = request && entry.item.evidenceId ? originalButton(main,profile,entry.item,request,signal) : actionButton('看原文', () => onLocateEvidence(entry.item));
            srcBtn.className = 'action quiet facts-btn facts-btn-sm';
            eOps.append(srcBtn);
          }
          if (!readOnly && profileCanCorrect(entry.item) && onReview) {
            const apply=correction=>onReview({...entry.item,correction},'correct');
            if(entry.item.options) {
              main.append(element('small',entry.item.question));
              for(const value of entry.item.options)eOps.append(actionButton(value,()=>apply(value)));
            }
            eOps.append(actionButton('修正',async()=>{
              const value=await pagePrompt('修正这条画像，清空可删除',entry.value,{signal,allowEmpty:true,maxLength:240,okLabel:'保存'});
              if(value!==null&&!signal?.aborted)apply(value.trim());
            }));
          }
          if (!readOnly && entry.kind === 'candidate' && !entry.item?.tentative && entry.item?.id && onReview) {
            const okBtn = actionButton('确认', () => onReview(entry.item, 'accept'));
            okBtn.className = 'action cobalt-soft facts-btn facts-btn-sm';
            okBtn.disabled = busy;
            const badBtn = actionButton('不对', () => onReview(entry.item, 'reject'));
            badBtn.className = 'action quiet facts-btn facts-btn-sm';
            badBtn.disabled = busy;
            eOps.append(okBtn, badBtn);
          }
          if (eOps.childNodes.length) eRow.append(eOps);
          entryList.append(eRow);
        }
        fBox.append(entryList);

        if (fv.entries.length > shown && onToggleField) {
          const rest = fv.entries.length - shown;
          const hiddenPending = fv.entries.slice(shown).filter(item => item.kind === 'candidate').length;
          const moreLabel = isExpanded ? '收起' : '展开其余 ' + rest + ' 条' + (hiddenPending ? '（含 ' + hiddenPending + ' 条待核）' : '');
          const moreBtn = actionButton(moreLabel, () => onToggleField(fv.key));
          moreBtn.className = 'action quiet facts-btn facts-more-btn';
          moreBtn.setAttribute('aria-expanded', String(isExpanded));
          fBox.append(moreBtn);
        }
        fieldsEl.append(fBox);
      }
      gSection.append(fieldsEl);
      groupsEl.append(gSection);
    }
    wrap.append(groupsEl);
  }

  // 空字段折叠成一行「还缺：…」
  if (partition.missing.length) {
    const missingBox = element('div', undefined, 'facts-missing');
    const summaryText = profileMissingSummary(partition.missing, 4) + '（' + partition.missing.length + ' 项）';
    const toggle = actionButton(summaryText, () => onToggleMissing?.());
    toggle.className = 'facts-missing-toggle';
    toggle.setAttribute('aria-expanded', String(expandedMissing));
    missingBox.append(toggle);

    if (expandedMissing) {
      const mList = element('div', undefined, 'facts-missing-list');
      for (const item of partition.missing) {
        const chip = element('div', undefined, 'facts-missing-item');
        chip.append(element('span', item.label, 'facts-missing-name'));
        const mOps = element('div', undefined, 'facts-missing-ops');
        if (!readOnly && canEditPortrait && item.portraitKey && onEditField) {
          const fillBtn = actionButton('填写', () => onEditField(item.key, item.portraitKey, item.label, ''));
          fillBtn.className = 'action quiet facts-btn facts-btn-sm';
          fillBtn.disabled = busy;
          mOps.append(fillBtn);
        }
        if (!readOnly && onAskGap) {
          const askBtn = actionButton('问军师', () => onAskGap(item.label));
          askBtn.className = 'action cobalt-soft facts-btn facts-btn-sm';
          askBtn.disabled = busy;
          mOps.append(askBtn);
        }
        if (mOps.childNodes.length) chip.append(mOps);
        mList.append(chip);
      }
      missingBox.append(mList);
    }
    wrap.append(missingBox);
  }

  return wrap;
}
