
    function FeishuConnectionDetails({ feishu }) {
      if (!feishu?.mode) return null;
      const detail = feishu.token;
      return h(Fragment, null,
        caption('飞书模式 · ' + (feishu.mode === 'app' ? '应用直连（app）' : '命令行（cli）')),
        feishu.mode === 'app' && caption('应用令牌 · ' + (detail ? (detail.ok ? '最近获取成功 ' : '最近获取失败 ') +
          when(detail.at) + (detail.message ? ' · ' + detail.message : '') : '尚未获取'), { role: detail?.ok === false ? 'alert' : 'status' }),
        caption('知识库权限 · ' + (({ readable: '可读取', denied: '无读取权限' })[feishu.knowledgePermission] || '尚未验证')),
        feishu.permissionHints?.map(hint => caption(hint, { key: hint, role: 'alert' })));
    }

    function NotificationLedger({ notifications, newFriendGroup, denied = [], analysisCalls, feishu, intake }) {
      return h(Fragment, null,
        h(FeishuConnectionDetails, { feishu }),
        newFriendGroup?.enabled && caption('新客群提醒已开启 · ' + (newFriendGroup.chatName || '已配置的飞书群') +
          ' · 自 ' + when(newFriendGroup.since) + ' 起已发送 ' + newFriendGroup.sent + ' 条' +
          (newFriendGroup.awaitingReceipt ? ' · 待确认 ' + newFriendGroup.awaitingReceipt + ' 条' : ''), { role: 'status' }),
        analysisCalls && caption('今日统一分析 ' + analysisCalls.calls + ' 次 · 失败 ' + analysisCalls.failures +
          ' 次 · 平均耗时 ' + analysisCalls.averageMs + ' 毫秒'),
        intake && h('details', null, h('summary', null, '新客户 · ' + (feishu?.aiTableOnly ? '客户跟进总表 ' : '飞书主表 ') + intake.uploads.pending +
          ' · 企微回调 ' + intake.callbacks.pending),
          h('ul', null, ...[...intake.uploads.recent, ...intake.callbacks.recent].map((job, index) =>
            h('li', { key: job.customerId || job.type + ':' + index },
              [job.customerId || job.type, '已尝试 ' + job.attempts + ' 次', job.issue, job.next && '下次 ' + when(job.next)]
                .filter(Boolean).join(' · '))))),
        Boolean(denied.length) && h('p', null, '无客户联系权限 · ' + denied.map(row => row.memberId).join('、')),
        notifications && h('details', null,
          h('summary', null, '通知 · ' + (notifications.channel === 'wecom' ? '企微' : '飞书') + ' · ' +
            (notifications.enabled ? '已开启' : '没开启，只记录不发出')),
          notifications.recent.length ? h('ul', null, notifications.recent.map(entry =>
            h('li', { key: JSON.stringify([entry.type, entry.lead, entry.batch, entry.recipient]) },
              when(entry.updated) + ' · ' + (entry.channel === 'wecom' ? '企微' : '飞书') + ' · ' + entry.label +
              ' · ' + (entry.recipient || '无收件人') + ' · ' + ({
                pending: '待发送', sent: '已发送', failed: '失败', 'dry-run': '没发（通知没开）', skipped: '已跳过',
              })[entry.status] + (entry.reason ? ' · ' + entry.reason : '') +
              (entry.card_issue ? ' · 卡片更新 ' + entry.card_issue : '')))) : h('p', null, '暂无通知记录')));
    }
