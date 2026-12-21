export const errorMessages = Object.freeze({
  TRANSCRIPT_FORMAT: '未识别出有效的多人转写，请检查 UTF-8 编码、发言人标签和正文。',
  CALL_CHANGED: '通话已更新或录音已关联，请刷新后核对。',
  UNAUTHORIZED: '请登录后再操作。',
  SESSION_REVOKED: '登录授权已撤销，请重新登录。',
  BINDING_REQUIRED: '请先绑定企业微信。',
  BINDING_UNVERIFIED: '请先用飞书确认绑定身份。',
  BIND_IDENTITY_INVALID: '企业微信身份无效，请重新进入。',
  PAYLOAD_TOO_LARGE: '提交内容过大，请缩小后重试。',
  EXCHANGE_CODE_INVALID: '登录凭证已失效，请重新登录。',
  BIND_TICKET_INVALID: '绑定凭证已失效，请重新从企业微信进入。',
  MOBILE_SESSION_ARGUMENT: '登录参数有误，请重新登录。',
  MOBILE_SESSION_INVALID: '登录已失效，请重新登录。',
  MOBILE_SESSION_EXPIRED: '登录已到期，请重新登录。',
  MOBILE_SESSION_VIEW_CHANGED: '查看视角已切换，请刷新页面。',
  IDEMPOTENCY_KEY_REUSED: '此操作已提交过不同内容，请刷新后再试。',
  WECOM_BINDING_REQUIRED: '此功能需要先绑定企业微信工作账号，请联系管理员绑定后再用。',
  MOBILE_PERSON_INACTIVE: '员工账号已停用，请联系管理员。',
  MOBILE_SALES_REVOKED: '销售岗位授权已变更，请重新登录。',
  MOBILE_CREDENTIAL_REVOKED: '登录凭证已撤销，请重新登录。',
  MOBILE_BINDING_REVOKED: '企业微信绑定已失效，请重新确认身份。',
  MOBILE_BOARD_FORBIDDEN: '销售看板权限已撤销，请联系管理员。',
  MOBILE_ACCESS_REVOKED: '工作台权限已变更，请重新登录。',
  MOBILE_LOGOUT: '当前账号已退出登录。',
  MOBILE_SESSION_KIND_FORBIDDEN: '当前登录身份不能使用此功能。',
  MOBILE_SCOPE_FORBIDDEN: '请使用企业微信销售账号进入此功能。',
  INVALID_ARGUMENT: '提交内容有误，请检查后重试。',
  CURSOR_INVALID: '分页已失效，请刷新列表。',
  CUSTOMER_NOT_FOUND: '找不到可查看的客户。',
  METHOD_NOT_ALLOWED: '此操作方式不受支持。',
  VERSION_CONFLICT: '数据已更新，请刷新后确认。',
  CRM_NOT_MIGRATED: '客户尚未迁移，请联系管理员。',
  DEAL_REQUIRED: '请先登记成交。',
  DEAL_REQUEST_CONFLICT: '此次登记与已有成交记录不一致，请刷新核对。',
  CONTACT_RESTRICTED: '此客户限制联系，暂时不能安排跟进。',
  NO_SUGGESTION: '当前没有待处理的建议。',
  SUGGESTION_CHANGED: '建议已变化，请刷新后确认。',
  BODY_TOO_LARGE: '提交内容过大，请缩小后重试。',
  NOT_WON: '当前客户状态不支持此操作。',
  FORBIDDEN: '操作权限已变化，请重新确认权限。',
  FORBIDDEN_SCOPE: '当前账号无权处理此记录。',
  WECOM_UPSTREAM_ERROR: '企业微信服务暂不可用，请稍后重试。',
  WECOM_UNCONFIGURED: '企业微信配置不完整，请联系管理员。',
  WECOM_AGENT_CHANGED: '企业微信应用已变更，请重新登录授权。',
  AI_QUOTA_EXCEEDED: '今天的手机 AI 使用次数已用完。',
  AI_OUTPUT_INVALID: '生成结果未通过校验，请重新生成。',
  AI_UPSTREAM_ERROR: '模型服务暂不可用，请稍后重试。',
  AI_DISABLED: '手机 AI 尚未启用。',
  AI_TIMEOUT: '生成超时，请稍后重试。',
  MODEL_LIMIT: '模型额度已用完。',
  MODEL_PAUSED: '模型服务已暂停，请稍后重试。',
  SCREENSHOT_MISMATCH: '截图与客户名称不一致，请核对。',
  SCREENSHOT_QUEUE_FULL: '截图识别队列已满，请等部分任务完成后再上传。',
  EMPTY_EXTRACTION: '未识别到聊天消息，请选择清晰的截图。',
  RATE_LIMITED: '操作过于频繁，请稍后重试。',
  ALREADY_RESOLVED: '记录已处理，请刷新查看。',
  EVIDENCE_REVOKED: '证据已撤回，请刷新查看。',
  VLM_UNCONFIGURED: '截图识别尚未配置，请联系管理员。',
  VLM_CONFIG_INVALID: '截图识别配置有误，请联系管理员。',
  SANDBOX_BLOCKED: '当前环境禁止模型调用。',
  VLM_UPSTREAM_ERROR: '截图识别服务暂不可用。',
  VLM_TIMEOUT: '截图识别超时，请稍后重试。',
  CLIENT_DISCONNECTED: '连接已中断。',
  INVALID_ROW_MAPPING: '截图行号与原图对不上，请重新核对后确认。',
  AMBIGUOUS_ROW_MAPPING: '请更新到最新版本后再确认这批截图。',
  TRANSCRIPT_CHANGED: '转写已更新，请重新打开。',
  BATCH_NOT_CONFIRMED: '请先确认截图与客户匹配。',
  CUSTOMER_ACCESS_REVOKED: '客户访问权限已变更。',
  READ_ONLY: '当前为只读模式，无法保存修改。',
  WECOM_ACCOUNT_NOT_FOUND: '企微工作号不存在，已刷新列表。',
  CUSTOMER_CLOSED: '客户已结案，不能安排新的跟进日期。',
  MEDIA_EXPIRED: '原图或录音已过留存期。',
  MEDIA_LINK_INVALID: '查看链接已过期，请刷新后重试。',
  MEDIA_NOT_FOUND: '找不到对应的原图或录音文件。',
  DRAFTS_BLOCKED: '生成的草稿命中合规红线已被拦截，请调整角度后重新生成。',
  NURTURE_MODE: '当前处于 14 天养号期，已暂停发视频号转发等强营销栏目。',
  DUPLICATE_CHECKIN: '刚打卡过这条记录，请勿重复提交。',
  CHECKIN_NOT_FOUND: '找不到对应的打卡记录。',
  DOSSIER_DISABLED: '当前暂未开通 6 维画像编辑功能。',
  DIRECTION_REQUIRED: '请先选择每条消息的发送方（客户或销售）。',
  HIGH_RISK_REVIEW_REQUIRED: '这批截图存在风险提示，请展开逐条核对后再确认入档。',
  COACH_REQUEST_IN_PROGRESS: 'AI 军师正在处理相同请求，请稍候。',
  DEAL_NOT_FOUND: '找不到对应的成交记录，请刷新核对。',
  MOMENTS_RETIRED: '朋友圈功能已下线。',
});

const revoked = new Set(['MOBILE_PERSON_INACTIVE', 'MOBILE_SALES_REVOKED', 'MOBILE_CREDENTIAL_REVOKED',
  'MOBILE_BINDING_REVOKED', 'MOBILE_BOARD_FORBIDDEN', 'MOBILE_ACCESS_REVOKED', 'MOBILE_LOGOUT', 'SESSION_REVOKED']);

/**
 * 军师流里的 error 事件（HTTP 已是 200）也可能是撤权：
 * session 表示登录已失效，要清会话回登录；customer 表示这位客户已不可见，要清掉页面内容；其余返回 null。
 */
export function streamRevocation(code) {
  if (typeof code !== 'string') return null;
  if (/^MOBILE_SESSION_/.test(code) || revoked.has(code)) return 'session';
  if (code === 'CUSTOMER_ACCESS_REVOKED' || code === 'CUSTOMER_NOT_FOUND') return 'customer';
  return null;
}

export function invalidatesSession(status, code, path) {
  return (status === 401 && /^MOBILE_SESSION_/.test(code)) || (status === 403 && (revoked.has(code)
    || (code === 'FORBIDDEN' && path.split('?')[0] === '/wecom/jssdk-sign')));
}
