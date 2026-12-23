import { screenshotCall } from '../../../sales-inbox/customer-media.mjs';
import { openCallEditor, callDraftSlot, finishDraftCalls, batchCalls } from '../call-timeline.js';
import { screenshotSelectionError } from '../coach-logic.js';
import { compressScreenshots } from '../image-compress.js';
import { sliceScreenshots, screenshotDraftImages } from '../image-slice.js';
import { draftPayload, draftProblem, draftRows, riskConfirmation, shotMismatchReasons, shotRiskText, savedText, uploadReceipt } from '../screenshot-logic.js';
import { actionButton, element, iconSvg, toast } from '../ui.js';
import { errorMessages } from '../errors.js';
import { shotJobs, shotProgressText } from '../shot-jobs.js';

// 聊天截图入档：选图 → 识别 → 微信气泡核对修改 → 确认归属当前客户后保存。
// 压缩、校验、提交截图。服务端支持后台识别时立即返回「识别中」，识别好了再从任务列表核对；
// 旧服务端仍同步返回待核对批次。返回 null 表示没有提交。
export async function sendScreenshots({ request, path, files, signal }) {
  // 先在本机压缩再校验大小：原图超限但压缩后够小的也能传。
  const ready = await compressScreenshots(files);
  if (signal.aborted) return null;
  const problem = screenshotSelectionError(ready);
  if (problem) { toast(problem); return null; }
  // 长截图切成几段并行识别，原图照常上传留作证据；切不了就只传原图。
  const slices = await sliceScreenshots(ready);
  if (signal.aborted) return null;
  const body = new FormData();
  for (const file of ready) body.append('images', file, file.name || 'screenshot');
  for (const { file, image, part, parts, top, height } of slices) {
    body.append(['segment', image, part, parts, top, height].join('.'), file, file.name);
  }
  const result = await request(path + '?async=1', { method: 'POST', body, signal, timeoutMs: 90000 });
  if (signal.aborted) return result;
  const receipt = uploadReceipt(result);
  const say = text => toast([text, ...receipt.warnings].join('。'));
  if (result?.status === 'recognizing' && result.pendingBatchId) {
    if (receipt.ownsBatch(result.pendingBatchId)) shotJobs.originals.set(result.pendingBatchId, ready);
    void shotJobs.kick();
    say('已提交识别，可以先处理别的客户，识别好了会提醒你核对');
  } else if (receipt.allReused) {
    say('已复用历史已核对截图（无需重复识别）');
  } else if (result?.status === 'pending_confirmation' && !Array.isArray(result.messages)) {
    // 逐图查重后没有新图：已有批次在等核对，由状态条打开。
    void shotJobs.kick();
    say('这些截图已在待核对批次里，请先核对');
  }
  return result;
}

// 当前客户的后台识别状态条：识别中可取消，识别好了点「去核对」，失败的说明原因。
// 从任务入口点进来的批次会自动打开核对。onReceipt 收到保存回执。
export function shotJobStrip({ request, customerId, customerName, signal, onReceipt, onEvidenceRevoked }) {
  const path = '/customers/' + encodeURIComponent(customerId) + '/screenshots';
  const root = element('div', undefined, 'shot-job-strip');
  root.setAttribute('role', 'status');
  root.hidden = true;
  let running = null, ready = null, failed = null, reviewing = false, watching = '';
  function draw() {
    root.replaceChildren();
    root.dataset.tone = failed ? 'danger' : ready ? 'ready' : 'busy';
    if (failed) {
      const reason = (errorMessages[failed.code] || '请换清晰的截图重新上传。').replace(/[。.]$/, '');
      root.append(iconSvg('alert', 13), element('span', '截图识别没有成功：' + reason));
      root.append(actionButton('知道了', () => void drop(failed.pendingBatchId)));
    } else if (ready) {
      root.append(iconSvg('check', 13), element('span', '截图识别好了'));
      const go = actionButton('去核对', () => void open(ready.pendingBatchId));
      go.classList.add('primary');
      go.disabled = reviewing;
      root.append(go);
    } else if (running) {
      root.append(element('i', undefined, 'mobile-spinner'),
        element('span', '截图' + shotProgressText(running) + '，可以先处理别的客户'));
      root.append(actionButton('取消', () => void drop(running.pendingBatchId)));
    }
    root.hidden = !root.childElementCount;
  }
  async function pending(id) {
    const data = await request(path + '/pending', { signal, timeoutMs: 20000 });
    return (data?.items || []).find(item => item.pendingBatchId === id) || null;
  }
  async function open(id) {
    if (reviewing || signal.aborted) return;
    reviewing = true; draw();
    try {
      const item = await pending(id);
      if (signal.aborted) return;
      if (!item) { void shotJobs.kick(); return; }
      if (item.status === 'failed') { failed = item; return; }
      if (item.status !== 'pending_confirmation' || !Array.isArray(item.messages)) return;
      const files = shotJobs.originals.get(id);
      const receipt = await reviewScreenshots({ request, path, signal, customerName,
        draft: { ...item, ...screenshotDraftImages(item,files) }, onEvidenceRevoked });
      if (signal.aborted) return;
      void shotJobs.kick();
      if (receipt) onReceipt?.(receipt);
    } catch (error) {
      if (!signal.aborted && error.code !== 'PAGE_LEFT') toast(error.message);
    } finally {
      reviewing = false;
      if (!signal.aborted) draw();
    }
  }
  async function drop(id) {
    failed = null; draw();
    await request(path + '/discard', { method: 'POST', json: { pendingBatchId: id }, signal }).catch(() => undefined);
    if (!signal.aborted) void shotJobs.kick();
  }
  const stop = shotJobs.subscribe(items => {
    const mine = items.filter(item => item.customerId === customerId && item.sameBinding !== false);
    running = mine.find(item => item.status === 'recognizing') || null;
    ready = mine.find(item => item.status === 'pending_confirmation') || null;
    // 识别中的批次消失又没有变成待核对：多半是识别失败，查一次原因。
    if (running) watching = running.pendingBatchId;
    else if (watching) {
      const gone = watching; watching = '';
      if (!ready) void pending(gone).then(item => { if (item?.status === 'failed' && !signal.aborted) { failed = item; draw(); } }).catch(() => undefined);
    }
    draw();
    if (ready && shotJobs.want() === ready.pendingBatchId) { shotJobs.want(''); void open(ready.pendingBatchId); }
  });
  signal.addEventListener('abort', stop, { once: true });
  shotJobs.start();
  return {
    root,
    // 这位客户还有识别中或待核对的批次时，不能再传新的。
    blocked() {
      if (running) return '这位客户还有一批截图在识别，识别好核对后再传新的';
      if (ready) return '这位客户还有一批截图待核对，核对保存或放弃后再传新的';
      return '';
    },
  };
}

export function screenshotImport({ request, customerId, customerName, signal, onSaved, controls }) {
  const path = '/customers/' + encodeURIComponent(customerId) + '/screenshots';
  const box = element('div', undefined, 'shot-import glass-card');
  const input = element('input');
  input.type = 'file';
  input.accept = 'image/jpeg,image/png,image/webp';
  input.multiple = true;
  input.hidden = true;
  const pick = actionButton('', () => input.click());
  pick.classList.add('primary');
  const setPickState = busyFlag => {
    pick.replaceChildren(iconSvg('camera', 14), element('span', busyFlag ? '正在上传截图…' : '上传聊天截图'));
  };
  setPickState(false);
  box.append(input, pick, element('p', '支持多张长截图（自动去重首尾重叠）；识别在后台进行，识别好了再核对归档。', 'muted'));
  input.addEventListener('change', () => {
    const files = Array.from(input.files || []);
    input.value = '';
    void upload(files);
  });
  const strip = shotJobStrip({ request, customerId, customerName, signal, onReceipt: receipt => {
    if (onSaved) toast(savedText(receipt, { painPoint: receipt.painPointRecorded === true }) + '。');
    onSaved?.(receipt);
  } });

  if (controls) {
    controls.pick = () => { const busy = strip.blocked(); if (busy) toast(busy); else pick.click(); };
    controls.upload = upload;
    controls.strip = strip.root;
  }
  async function upload(files) {
    if (pick.disabled || signal.aborted) return;
    const busy = strip.blocked();
    if (busy) return void toast(busy);
    pick.disabled = true;
    controls?.busy?.(true);
    setPickState(true);
    try {
      const draft = await sendScreenshots({ request, path, files, signal });
      if (!draft || signal.aborted || draft.status === 'recognizing' || !Array.isArray(draft.messages)) return;
      await reviewScreenshots({ request, path, signal, customerName, draft: { ...draft, multiImage: files.length > 1, originals: files }, onSaved });
    } catch (error) {
      if (!signal.aborted && error.code !== 'PAGE_LEFT') toast(error.message);
    } finally {
      pick.disabled = false;
      controls?.busy?.(false);
      setPickState(false);
    }
  }

  return box;
}

export function reviewScreenshots({ request, path, signal, customerName, draft, onSaved, onEvidenceRevoked }) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve(null);
    let rows = draftRows(draft.messages);
    const id = decodeURIComponent(path.split('/').at(-2));
    const callBar = element('div',undefined,'call-line');
    function stage(row,callDraft) {row.callDraft=callDraft;draw();}
    function attach(row,files) {
      if(busy)return;
      if(files?.length>1)return batchCalls({rows,stage,signal,files});
      const context=[rows[rows.indexOf(row)-1]?.content,rows[rows.indexOf(row)+1]?.content].filter(Boolean).map(t=>t.slice(0,80)).join(' / ');
      openCallEditor({request,id,signal,slot:callDraftSlot(row),files,context,staged:row.callDraft,stage:value=>stage(row,value)});
    }
    const dialog = element('dialog', undefined, 'customer-editor shot-review decision-sheet');
    dialog.dataset.tone = draft.mismatchWarning ? 'amber' : 'cyan';
    dialog.setAttribute('aria-label', '核对截图识别结果');

    const head = element('div', undefined, 'sheet-head');
    const heading = element('h2');
    const closeBtn = element('button', undefined, 'sheet-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.append(iconSvg('x', 13));
    head.append(heading, closeBtn);

    const confirmBox = element('div', undefined, 'glass-well shot-confirm-box');
    const warn = element('p', '', 'form-error');
    warn.setAttribute('role', 'alert');
    let matchConfirmed = !draft.mismatchWarning;
    const matchCheckbox = element('input');
    matchCheckbox.type = 'checkbox';
    matchCheckbox.checked = matchConfirmed;

    const dupCount = Array.isArray(draft.duplicateImages) ? draft.duplicateImages.length : 0;
    const hasNotices = draft.mismatchWarning || draft.candidateCustomers?.length || dupCount > 0 || draft.alreadyUploaded;
    if (hasNotices) {
      if (draft.mismatchWarning) {
        warn.textContent = (shotMismatchReasons[draft.mismatchReason] || '截图与当前客户需人工核对')
          + '。截图对象：' + (draft.partnerTitle || '未识别')
          + '；当前客户：' + (draft.customerName || customerName) + '。';
        confirmBox.append(warn);
      }
      if (dupCount > 0) {
        confirmBox.append(element('small', '本批检测到 ' + dupCount + ' 张重复截图，已自动跳过重复识别。', 'muted'));
      }
      if (draft.alreadyUploaded) {
        confirmBox.append(element('small', '提示：部分截图之前已上传入档，请核对下方内容避免重复。', 'form-error'));
      }
      if (Array.isArray(draft.candidateCustomers) && draft.candidateCustomers.length) {
        const hint = draft.candidateCustomers.map(c => c.name || c.id).filter(Boolean).slice(0, 4).join('、');
        if (hint) confirmBox.append(element('small', '系统参考候选客户：' + hint + '（请人工确认后再保存）', 'muted'));
      }
      if (draft.mismatchWarning) {
        const label = element('label', undefined, 'shot-confirm-check');
        label.append(matchCheckbox, element('span', '我已核对聊天内容，确认归属给「' + (draft.customerName || customerName) + '」'));
        confirmBox.append(label);
      }
    }

    // 高风险批次：消息全部列在下方，勾选核对后才能入档。风险版本变化时重新核对。
    let riskConfirmed = true;
    const riskBox = element('div');
    const riskText = element('p', '', 'form-error');
    riskText.setAttribute('role', 'alert');
    const riskCheckbox = element('input');
    riskCheckbox.type = 'checkbox';
    const riskLabel = element('label', undefined, 'shot-confirm-check');
    riskLabel.append(riskCheckbox, element('span', '我已逐条核对全部消息，确认属于当前客户'));
    riskBox.append(riskText, riskLabel);
    confirmBox.append(riskBox);
    function drawRisk() {
      riskConfirmed = draft.highRisk !== true;
      riskCheckbox.checked = false;
      riskBox.hidden = riskConfirmed;
      if (!riskConfirmed) {
        riskText.textContent = shotRiskText(draft.riskReasons);
        dialog.dataset.tone = 'amber';
      }
      confirmBox.hidden = !hasNotices && riskConfirmed;
    }
    drawRisk();
    riskCheckbox.addEventListener('change', () => { riskConfirmed = riskCheckbox.checked; setBusy(busy); });

    const legend = element('div', undefined, 'shot-legend');
    const legendSides = element('span');
    legendSides.append(element('i', undefined, 'shot-key in'), '客户', element('i', undefined, 'shot-key out'), '我方');
    legend.append(legendSides, element('span', '点气泡改文字 · 点头像换边'));

    // 原图：缩略图条 + 弹窗内全屏查看。长截图按屏宽铺满、上下滑动；多张可前后切换；关掉后列表停在原处。
    const originals = Array.isArray(draft.originals) ? draft.originals : [];
    const urls = originals.map(file => file instanceof Blob ? URL.createObjectURL(file) : null);
    const strip = element('div', undefined, 'shot-strip');
    strip.hidden = !urls.length;
    urls.forEach((url, index) => {
      const thumb = plainButton('', 'shot-thumb', () => openViewer(index));
      thumb.setAttribute('aria-label', '查看原图 ' + (index + 1));
      const image = element('img');
      if (url) image.src = url;
      else { image.hidden = true; thumb.textContent = '原图'; thumb.disabled = !originals[index]; }
      image.alt = '';
      thumb.append(image, element('span', String(index + 1)));
      if (draft.duplicateImages?.includes(index)) thumb.append(element('small', '重复'));
      strip.append(thumb);
    });

    const viewer = element('div', undefined, 'shot-viewer');
    viewer.hidden = true;
    viewer.setAttribute('role', 'group');
    viewer.setAttribute('aria-label', '截图原图');
    const viewerTitle = element('strong');
    const backBtn = plainButton('返回核对', '', closeViewer);
    const zoomBtn = plainButton('放大', '', () => setZoom(!viewer.classList.contains('is-zoomed')));
    const prevBtn = plainButton('上一张', '', () => openViewer(viewing - 1));
    const nextBtn = plainButton('下一张', '', () => openViewer(viewing + 1));
    const viewerHead = element('div', undefined, 'shot-viewer-head');
    viewerHead.append(backBtn, viewerTitle, zoomBtn);
    const viewerBody = element('div', undefined, 'shot-viewer-body');
    const viewerImage = element('img');
    viewerImage.addEventListener('click', () => setZoom(!viewer.classList.contains('is-zoomed')));
    const viewerStatus = element('p', '', 'list-state');
    viewerStatus.setAttribute('role','status');
    viewerBody.append(viewerImage,viewerStatus);
    const viewerFoot = element('div', undefined, 'shot-viewer-foot');
    viewerFoot.append(prevBtn, nextBtn);
    viewerFoot.hidden = urls.length < 2;
    viewer.append(viewerHead, viewerBody, viewerFoot);
    let viewing = -1;
    let reading;
    let remoteUrl;
    function releaseRemote() {
      reading?.abort();
      reading = null;
      viewerImage.removeAttribute('src');
      if (remoteUrl) URL.revokeObjectURL(remoteUrl);
      remoteUrl = null;
    }

    function plainButton(text, className, onClick) {
      const node = element('button', text || undefined, className || undefined);
      node.type = 'button';
      node.addEventListener('click', event => { event.stopPropagation(); onClick(); });
      return node;
    }
    function setZoom(on) {
      viewer.classList.toggle('is-zoomed', on);
      zoomBtn.textContent = on ? '适合屏宽' : '放大';
    }
    async function openViewer(index) {
      if (index < 0 || index >= originals.length || signal.aborted) return;
      releaseRemote();
      viewing = index;
      viewerImage.hidden = true;
      viewerStatus.hidden = false;
      viewerStatus.textContent = '正在读取原图…';
      viewerImage.alt = '截图原图 ' + (index + 1);
      viewerTitle.textContent = urls.length > 1 ? '原图 ' + (index + 1) + ' / ' + urls.length : '原图';
      prevBtn.disabled = index === 0;
      nextBtn.disabled = index === urls.length - 1;
      setZoom(false);
      viewer.hidden = false;
      viewerBody.scrollTop = 0;
      viewerBody.scrollLeft = 0;
      backBtn.focus();
      if (!originals[index]) {
        viewerStatus.textContent = '此图与前面的图片重复，请查看对应原图。';
        return;
      }
      const current = reading = new AbortController();
      try {
        if (!urls[index]) {
          const blob = await request.fetchBlob(originals[index],{
            signal:current.signal,customerId:draft.customerId,
          });
          if (signal.aborted || current.signal.aborted || !dialog.open) return;
          remoteUrl = URL.createObjectURL(blob);
        }
        viewerImage.src = urls[index] || remoteUrl;
        viewerStatus.hidden = true;
        viewerImage.hidden = false;
      } catch (error) {
        if (!current.signal.aborted && !signal.aborted) viewerStatus.textContent = error.message || '原图暂不可用';
      }
    }
    function closeViewer() {
      releaseRemote();
      viewer.hidden = true;
      viewing = -1;
    }

    const list = element('ol', undefined, 'shot-rows');
    const alertNode = element('p', '', 'form-error');
    alertNode.setAttribute('role', 'alert');

    const save = actionButton('确认入档 →', () => void commit());
    save.classList.add('primary', 'sheet-btn-primary');
    const discard = actionButton('放弃这批', () => void drop());
    discard.classList.add('sheet-btn-danger');
    const actions = element('div', undefined, 'sheet-actions');
    actions.append(discard, save);

    // 痛点仅作补充标记，确认新增聊天后按上传日计入有效沟通。
    const painCheckbox = element('input');
    painCheckbox.type = 'checkbox';
    const painLabel = element('label', undefined, 'shot-confirm-check');
    painLabel.append(painCheckbox, element('span', '这批聊天里挖出了客户痛点'));

    const foot = element('div', undefined, 'shot-foot');
    foot.append(callBar, alertNode, element('small','新增聊天确认后计入上传日的有效沟通，同一客户每天一次。'), painLabel, actions);
    dialog.append(head, confirmBox, legend, strip, list, foot, viewer);

    let receipt = null;
    let busy = false;
    // 选中、改时间只切换样式类，不重画列表：重画会让滚动跳回顶部，也会让正在编辑的气泡失焦。
    let selected = null;
    let timing = null;
    const nodes = new Map();

    function setBusy(value) {
      busy = value;
      discard.disabled = closeBtn.disabled = value;
      save.disabled = value || !rows.length || !matchConfirmed || !riskConfirmed;
      matchCheckbox.disabled = riskCheckbox.disabled = painCheckbox.disabled = value;
      for (const control of callBar.querySelectorAll('button'))control.disabled=value;
      for (const control of list.querySelectorAll('input, button')) control.disabled = value;
      for (const bubble of list.querySelectorAll('.shot-bubble')) setEditable(bubble, !value);
    }

    matchCheckbox.addEventListener('change', () => {
      matchConfirmed = matchCheckbox.checked;
      setBusy(busy);
    });

    function setEditable(bubble, on) {
      if (!on) return void (bubble.contentEditable = 'false');
      try { bubble.contentEditable = 'plaintext-only'; } catch { bubble.contentEditable = 'true'; }
    }

    function status() {
      heading.textContent = '核对截图消息 · ' + rows.length + ' 条';
      const unknown = rows.filter(row => !row.direction).length;
      alertNode.textContent = unknown ? '有 ' + unknown + ' 条没认出是谁说的，请点「客户说的」或「我方说的」。' : '';
    }

    function mark() {
      for (const [r, node] of nodes) {
        node.classList.toggle('is-selected', r === selected);
        node.classList.toggle('is-timing', r === timing);
      }
    }

    // withTime 不传时保持当前行的改时间状态，点别的行就收起。
    function select(row, withTime) {
      if (!rows.includes(row)) return;
      selected = row;
      timing = withTime === undefined ? (timing === row ? row : null) : withTime ? row : null;
      mark();
    }

    // 换边只替换这一条，列表其余部分和滚动位置都不动。
    function setSide(row, direction) {
      row.direction = direction;
      selected = row;
      const old = nodes.get(row);
      const next = messageNode(row);
      nodes.set(row, next);
      old.replaceWith(next);
      mark();
      status();
      setBusy(busy);
    }

    function timeLabel(row) {
      const clock = row.time ? row.time.slice(11, 16) : '';
      if (row.estimated) return clock + '（按前条推算，请核对）';
      return row.timeText || (row.time ? row.time.slice(5, 10).replace('-', '/') + ' ' + clock : '时间待补');
    }

    function timeNode(row) {
      const item = element('li', undefined, 'shot-time' + (row.estimated ? ' is-estimated' : ''));
      const button = element('button', undefined);
      button.type = 'button';
      if (row.estimated) button.append(iconSvg('alert', 11));
      button.append(element('span', timeLabel(row)));
      button.setAttribute('aria-label', '修改时间：' + timeLabel(row));
      button.addEventListener('click', () => {
        select(row, true);
        nodes.get(row)?.querySelector('.shot-time-input')?.focus();
      });
      item.append(button);
      return item;
    }

    function messageNode(row) {
      const side = row.direction === 'incoming' ? 'in' : row.direction === 'outgoing' ? 'out' : 'unknown';
      const item = element('li', undefined, 'shot-row is-' + side + (row.alreadyUploaded ? ' is-dup' : ''));
      item.addEventListener('click', () => select(row));

      const body = element('div', undefined, 'shot-body');
      const meta = element('div', undefined, 'shot-meta');
      if (side === 'unknown') meta.append(element('small', '没认出是谁说的', 'is-warn'));
      if (draft.multiImage) {
        const label = Number.isInteger(row.imageIndex) ? '图 ' + (row.imageIndex + 1) : '原图待核对';
        // 点「图 N」直接看这条消息所在的原图。
        if (originals[row.imageIndex]) {
          const tag = plainButton(label, 'shot-imgtag', () => openViewer(row.imageIndex));
          tag.setAttribute('aria-label', '查看原图 ' + (row.imageIndex + 1));
          meta.append(tag);
        } else meta.append(element('small', label));
      }
      if (row.alreadyUploaded) meta.append(element('small', '此前已入档，保存时跳过', 'is-warn'));

      const bubble = element('div', undefined, 'shot-bubble');
      bubble.textContent = row.content;
      bubble.setAttribute('role', 'textbox');
      bubble.setAttribute('aria-multiline', 'true');
      bubble.setAttribute('aria-label', '消息内容');
      setEditable(bubble, true);
      bubble.addEventListener('focus', () => select(row));
      bubble.addEventListener('paste', event => {
        const text = event.clipboardData?.getData('text/plain');
        if (text === undefined) return;
        event.preventDefault();
        document.execCommand('insertText', false, text);
      });
      bubble.addEventListener('input', () => {
        const text = bubble.innerText.replace(/\n$/, '');
        row.content = text.slice(0, 2000);
        row.callDraft = null;
        const call=body.querySelector('.call-drop');
        if(call)call.textContent='补录音 · 点击添加';
        if (text.length > 2000) bubble.textContent = row.content;
      });

      bubble.addEventListener('blur',()=>{
        if(!!body.querySelector('.call-drop')!==!!screenshotCall(row.content)) draw();
      });
      const tools = element('div', undefined, 'shot-tools');
      if (side !== 'unknown') {
        const other = side === 'in' ? 'outgoing' : 'incoming';
        tools.append(actionButton('⇄ 换到' + (side === 'in' ? '我方' : '客户'), () => setSide(row, other)));
      }
      const timeBtn = actionButton('', event => {
        event.stopPropagation();
        select(row, timing !== row);
      });
      timeBtn.append(iconSvg('clock', 12), element('span', '改时间'));
      const remove = actionButton('删除', event => {
        event.stopPropagation();
        rows = rows.filter(r => r !== row);
        if (selected === row) selected = null;
        if (timing === row) timing = null;
        draw();
      });
      remove.classList.add('is-danger');
      const insert=actionButton('插入通话',event=>{
        event.stopPropagation();
        openCallEditor({request,id,signal,anchor:{...row,occurredAt:callDraftSlot(row).at},staged:row.insertDraft,
          context:row.content.slice(0,80),stage:value=>{row.insertDraft=value;draw();}});
      });
      tools.append(insert,timeBtn,remove);

      const time = element('input', undefined, 'shot-time-input');
      time.type = 'datetime-local';
      time.value = row.time;
      time.setAttribute('aria-label', '时间');
      time.addEventListener('change', () => { row.time = time.value; row.estimated = false; draw(); });

      body.append(meta, bubble);
      if(screenshotCall(row.content)){
        const add=actionButton(row.callDraft?.label || '补录音 · 点击添加',e=>{e.stopPropagation();attach(row);});
        add.className='call-drop';
        add.ondragover=e=>e.preventDefault();
        add.ondrop=e=>{e.preventDefault();e.stopPropagation();attach(row,[...e.dataTransfer.files]);};
        body.append(add);
      }
      if (side === 'unknown') {
        const pick = element('div', undefined, 'shot-pick');
        const toIn = actionButton('← 客户说的', () => setSide(row, 'incoming'));
        const toOut = actionButton('我方说的 →', () => setSide(row, 'outgoing'));
        toOut.classList.add('is-out');
        pick.append(toIn, toOut);
        body.append(pick);
      }
      if(row.insertDraft)body.append(element('small',(row.insertDraft.input.side==='before'?'之前':'之后')+'插入 · '+row.insertDraft.label));
      body.append(tools, time);

      if (side !== 'unknown') {
        const avatar = element('button', side === 'in' ? '客' : '我', 'shot-avatar');
        avatar.type = 'button';
        avatar.setAttribute('aria-label', '换成' + (side === 'in' ? '我方' : '客户') + '说的');
        avatar.addEventListener('click', event => {
          event.stopPropagation();
          setSide(row, side === 'in' ? 'outgoing' : 'incoming');
        });
        item.append(avatar);
      }
      item.append(body);
      return item;
    }

    // 删行、改时间会影响时间分隔条，需要整体重画；重画前后保持滚动位置。
    function draw() {
      const top = list.scrollTop;
      status();
      nodes.clear();
      const calls=rows.filter(row=>screenshotCall(row.content));
      callBar.hidden=!calls.length;
      callBar.replaceChildren();
      if(calls.length)callBar.append(element('small','识别到 '+calls.length+' 次通话，可稍后补录'),
        actionButton('下一条',()=>{
          const row=calls[(calls.indexOf(selected)+1)%calls.length];
          select(row,false);nodes.get(row)?.scrollIntoView({block:'center'});
        }),actionButton('批量添加',()=>batchCalls({rows,stage,signal})));
      const children = [];
      let lastTime = null;
      for (const row of rows) {
        if (row.time !== lastTime || row.estimated) children.push(timeNode(row));
        lastTime = row.time;
        const node = messageNode(row);
        nodes.set(row, node);
        children.push(node);
      }
      list.replaceChildren(...children);
      list.scrollTop = top;
      mark();
      setBusy(busy);
    }

    async function commit() {
      if (!matchConfirmed) {
        alertNode.textContent = '请先勾选确认此批截图归属当前客户。';
        return;
      }
      if (!riskConfirmed) { alertNode.textContent = '请逐条核对消息，并勾选确认后再入档。'; return; }
      const problem = draftProblem(rows, draft);
      if (problem) { alertNode.textContent = problem; return; }
      setBusy(true);
      const schema = draft.highRisk === true ? 2 : draft.confirmationSchema;
      try {
        const result = await request(path + '/confirm', {
          method: 'POST',
          json: { pendingBatchId: draft.pendingBatchId, ...(draft.confirmationSchema === 2 && { confirmationSchema: 2 }),
            ...(rows.some(row=>row.insertDraft) && {includeAnchors:true}),
            messages: draftPayload(rows, schema), ...(painCheckbox.checked && { painPoint: true }), ...riskConfirmation(draft) },
          signal,
        });
        if (signal.aborted) return;
        await finishDraftCalls(rows,result,{request,id,signal});
        if(signal.aborted)return;
        // painPointRecorded 只在本端使用，让侧栏回执也能说明已记痛点。
        receipt = painCheckbox.checked ? { ...result, painPointRecorded: true } : result;
        dialog.close();
        if (onSaved) toast(savedText(receipt, { painPoint: painCheckbox.checked }) + '。');
        onSaved?.(receipt);
      } catch (error) {
        if (signal.aborted) return;
        if (error.code === 'EVIDENCE_REVOKED') {
          dialog.close();
          toast('这批截图的证据已撤回，已清理本批，请重新上传。');
          onEvidenceRevoked?.(draft.pendingBatchId);
          void shotJobs.kick();
          return;
        }
        alertNode.textContent = error.message;
        if (error.code === 'HIGH_RISK_REVIEW_REQUIRED') await reloadRisk(error.message);
      } finally {
        if (dialog.open) setBusy(false);
      }
    }

    // 风险版本变化后重新拉取本批。消息没变时保留已做的修改，变了就按最新内容重新核对。
    async function reloadRisk(message) {
      let item = null;
      try {
        const data = await request(path + '/pending', { signal, timeoutMs: 20000 });
        item = (data?.items || []).find(entry => entry.pendingBatchId === draft.pendingBatchId);
      } catch (error) {
        if (!signal.aborted) alertNode.textContent = message + ' 最新批次读取失败：' + error.message;
        return;
      }
      if (signal.aborted || !dialog.open) return;
      if (!item || !Array.isArray(item.messages)) {
        alertNode.textContent = '本批状态已变化，请关闭后重新打开核对。';
        return;
      }
      const same = JSON.stringify(item.messages) === JSON.stringify(draft.messages);
      draft = { ...draft, highRisk: true, riskVersion: item.riskVersion, riskReasons: item.riskReasons, messages: item.messages };
      if (!same) { rows = draftRows(item.messages); selected = timing = null; }
      drawRisk();
      draw();
      alertNode.textContent = message;
      confirmBox.scrollIntoView?.({ block: 'nearest' });
    }

    async function drop() {
      dialog.close();
      toast('已放弃这批截图');
      await request(path + '/discard', { method: 'POST', json: { pendingBatchId: draft.pendingBatchId }, signal }).catch(() => undefined);
    }

    const close = () => { if (dialog.open) dialog.close(); };
    closeBtn.addEventListener('click', () => { if (!busy) close(); });
    signal.addEventListener('abort', close, { once: true });
    dialog.addEventListener('close', () => {
      signal.removeEventListener('abort', close);
      releaseRemote();
      for (const url of urls) if (url) URL.revokeObjectURL(url);
      dialog.remove();
      resolve(receipt);
    }, { once: true });
    // 返回键先关原图，再关弹窗。
    dialog.addEventListener('cancel', event => {
      if (!viewer.hidden) { event.preventDefault(); closeViewer(); return; }
      if (busy) event.preventDefault();
    });
    document.body.append(dialog);
    draw();
    dialog.showModal();
  });
}
