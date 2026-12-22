import { homePath } from '../router.js';
import { actionLink, element, emptyState, pageBack } from '../ui.js';

// 朋友圈功能已退役。保留旧地址，避免收藏的链接打开空白页；不再请求任何朋友圈接口。
export function momentsPage({ show, back }) {
  const main = emptyState('朋友圈功能已下线', '请前往客户列表或 AI 军师。');
  main.className = 'crm-page';
  main.prepend(pageBack('返回', back));
  const actions = element('div', undefined, 'inline-actions');
  actions.append(actionLink('打开客户列表', homePath, true));
  main.append(element('p', '在客户列表打开一位客户，即可使用 AI 军师。'), actions);
  show(main);
}
