#!/usr/bin/env node
// 使用当前工作台签发的管理员销售会话；显式 --apply 才将名单加入持久队列。
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({ allowPositionals: true,
  options: { origin: { type: 'string' }, apply: { type: 'boolean', default: false } } });
const ids = [...new Set(positionals)];
if (!values.origin || !ids.length || ids.some(id => !/^[A-Za-z0-9_.-]{1,128}$/.test(id))) {
  throw new Error('用法：node scripts/regrade-sabc.mjs --origin <工作台地址> [--apply] 客户编号 [客户编号…]');
}
const origin = new URL(values.origin);
if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname))) {
  throw new Error('请使用 HTTPS 或本机回环地址');
}
const token = process.env.DSH_SALES_ADMIN_SESSION;
if (!token) throw new Error('缺少 DSH_SALES_ADMIN_SESSION 管理员销售会话');
for (const id of ids) {
  const response = await fetch(new URL('/sales/m-api/customers/' + id + '/crm/regrade', origin.origin), {
    method: 'POST', redirect: 'error', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ apply: values.apply }) });
  if (!response.ok) throw new Error(id + ' 请求失败 HTTP ' + response.status);
  console.log(id, (await response.json()).status);
}
