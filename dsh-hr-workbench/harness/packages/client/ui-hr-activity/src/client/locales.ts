import { auditEn, auditZh } from './audit-copy.ts'

/** Activity page copy. */
export const en = {
  ...auditEn,
  nav: 'Activity log',
  title: 'Activity log',
  subtitle: 'Every recorded change, newest first. Search by title or person.',
  today: 'Today',
  yesterday: 'Yesterday',
  search: 'Search title or person',
  searchButton: 'Search',
  clear: 'Clear',
  loading: 'Loading…',
  retry: 'Retry',
  empty: 'No activity matches.',
  emptyAll: 'Nothing has been recorded yet.',
  by: '{name} · {time}',
  blank: 'empty',
  otherAction: 'Workbench activity',
  automaticSync: 'Automatically sync Feishu changes',
  attendanceStatus: 'Attendance status',
} as const

/** Chinese counterpart of the activity dictionary. */
export const zh: Record<keyof typeof en, string> = {
  ...auditZh,
  nav: '操作记录',
  title: '操作记录',
  subtitle: '全部操作记录，最新的在前。可按标题或操作人搜索',
  today: '今天',
  yesterday: '昨天',
  search: '搜索标题或操作人',
  searchButton: '搜索',
  clear: '清除',
  loading: '正在读取…',
  retry: '重试',
  empty: '没有符合条件的记录。',
  emptyAll: '还没有任何记录。',
  by: '{name} · {time}',
  blank: '空',
  otherAction: '工作台操作',
  automaticSync: '自动同步飞书变更',
  attendanceStatus: '考勤状态',
}
