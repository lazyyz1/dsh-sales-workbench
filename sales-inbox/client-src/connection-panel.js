
    function FeishuConnectionDetails({ feishu }) {
      if (!feishu?.mode) return null;
      const detail = feishu.token;
      const kv = (k, v, props) => h('div', { className: 'sales-nset-row', ...props },
        h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, k)),
        h('div', { className: 'sales-nset-ctrl' }, h('span', { className: 'sales-nset-sub' }, v)));
      return h(Fragment, null,
        kv('飞书连接模式', feishu.mode === 'app' ? '应用直连（app）' : '命令行（cli）'),
        feishu.mode === 'app' && kv('应用令牌', detail ? (detail.ok ? '最近获取成功 ' : '最近获取失败 ') +
          when(detail.at) + (detail.message ? ' · ' + detail.message : '') : '尚未获取', { role: detail?.ok === false ? 'alert' : 'status' }),
        kv('知识库权限', ({ readable: '可读取', denied: '无读取权限' })[feishu.knowledgePermission] || '尚未验证'),
        feishu.permissionHints?.map(hint => h('p', { className: 'sales-nset-hint', key: hint, role: 'alert' }, hint)));
    }

    function NotificationLedger({ notifications, newFriendGroup, denied = [], analysisCalls, feishu, intake }) {
      const kv = (k, v, props) => h('div', { className: 'sales-nset-row', ...props },
        h('div', { className: 'sales-nset-meta' }, h('span', { className: 'sales-nset-label' }, k)),
        h('div', { className: 'sales-nset-ctrl' }, h('span', { className: 'sales-nset-sub' }, v)));
      return h(Fragment, null,
        h(FeishuConnectionDetails, { feishu }),
        newFriendGroup?.enabled && kv('新客群提醒', (newFriendGroup.chatName || '已配置的飞书群') +
          ' · 自 ' + when(newFriendGroup.since) + ' 起已发 ' + newFriendGroup.sent + ' 条' +
          (newFriendGroup.awaitingReceipt ? ' · 待确认 ' + newFriendGroup.awaitingReceipt + ' 条' : ''), { role: 'status' }),
        analysisCalls && kv('今日 AI 统一分析', analysisCalls.calls + ' 次 · 失败 ' + analysisCalls.failures +
          ' 次 · 平均 ' + analysisCalls.averageMs + ' ms'),
        intake && h('details', { className: 'sales-nset-disclosure' }, h('summary', null, '新客户 · ' + (feishu?.aiTableOnly ? '客户跟进总表 ' : '飞书主表 ') + intake.uploads.pending +
          ' · 企微回调 ' + intake.callbacks.pending),
          h('div', { className: 'sales-nset-disclosure-body' },
            ...[...intake.uploads.recent, ...intake.callbacks.recent].map((job, index) =>
              h('p', { className: 'sales-nset-sub', key: job.customerId || job.type + ':' + index },
                [job.customerId || job.type, '已尝试 ' + job.attempts + ' 次', job.issue, job.next && '下次 ' + when(job.next)]
                  .filter(Boolean).join(' · '))))),
        Boolean(denied.length) && kv('无客户联系权限', denied.map(row => row.memberId).join('、')),
        notifications && h('details', { className: 'sales-nset-disclosure' },
          h('summary', null, '通知 · ' + (notifications.channel === 'wecom' ? '企微' : '飞书') + ' · ' +
            (notifications.enabled ? '已开启' : '未开启，仅记录不发出')),
          h('div', { className: 'sales-nset-disclosure-body' },
            notifications.recent.length ? notifications.recent.map(entry =>
              h('p', { className: 'sales-nset-sub', key: JSON.stringify([entry.type, entry.lead, entry.batch, entry.recipient]) },
                when(entry.updated) + ' · ' + (entry.channel === 'wecom' ? '企微' : '飞书') + ' · ' + entry.label +
                ' · ' + (entry.recipient || '无收件人') + ' · ' + ({
                  pending: '待发送', sent: '已发送', failed: '失败', 'dry-run': '未发出（通知未开）', skipped: '已跳过',
                })[entry.status] + (entry.reason ? ' · ' + entry.reason : '') +
                (entry.card_issue ? ' · 卡片更新 ' + entry.card_issue : '')))
              : h('p', { className: 'sales-nset-sub' }, '暂无通知记录'))));
    }
