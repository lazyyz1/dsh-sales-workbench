# 仓库约束

给 Codex、Claude 等编码代理和新同事看。动手前先读 [docs/CURRENT-STATUS.md](docs/CURRENT-STATUS.md)（线上现状）和 [docs/sales-sop-rules.md](docs/sales-sop-rules.md)（业务规则）。本文件只写不能违反的约束。

## 分工与分支

- 2026-12-13 起，销售工作台的前端、后端、联调和发布由同一个开发组负责。电脑端界面以 2026-12-22 定稿的改版原型为准：白底、细线、单一蓝色，保留左侧多级目录（目录由外层 Harness 提供，工作台只改右侧内容区）。按页落地，还没改到的页面维持现状；定稿以外的风格或操作改动要先确认。
- `main` 是线上正在运行的版本，只在部署后同步。
- 日常开发从 `integration/sales-rebuild` 开 `feat/*` 分支，合入后删除。不要在 `main` 上开发或解决冲突。
- 推送、合并、部署都要人确认，代理不要自行操作。

## 环境与命令

- Node 24.20.0（线上 24.18.0），Windows 开发。部分测试要用 Git Bash。
- 全量测试：`node --test --test-reporter=tap tests/*.test.mjs`。测试会起子进程和本机回环端口，不能在禁止子进程的沙箱里跑。
- 判断有没有回归：和基线逐条比对失败用例的名字，不要只看通过率。已知的长期失败见 CURRENT-STATUS。
- 改了前端源码要重建并提交产物，每个脚本都可以加 `--check`，校验产物和源码是否一致：

  | 脚本 | 源码 | 产物 |
  |---|---|---|
  | `node scripts/build-client.mjs` | `sales-inbox/client-src/` | `sales-inbox/client.js` |
  | `node scripts/build-mobile-client.mjs` | `mobile-client/src/` | `mobile-client/dist/` |
  | `node scripts/build-boss-board-client.mjs` | `boss-board/client-src/`、`boss-board/web-src/` | `boss-board/client.js`、`boss-board/web-entry.js` |

- 合并分支后先跑 `node docs/frontend-handoff/verify.mjs --checks`，它做构建检查并导入服务端路由。语法检查发现不了缺失的具名导出。

## 权限

服务端每次请求都要重新判断权限，统一用 `sales-inbox/modules/mobile-api/customer-access.mjs`，不要另写一套。

- 同公司、有销售工作台资格的人能看全部客户，包括列表、详情、证据、原图和录音。看别人的客户只读，并且要写查看记录（5 分钟内重复查看只记一次）。
- 只有负责人本人、在销售会话里才能写。写别人的客户返回 403 `READ_ONLY`。跨公司、跨租户或已撤销资格的人一律看不到。
- 客户列表默认 `scope=mine`，传 `scope=all` 才看全部。
- 代管已经下线，不要恢复。旧的代管数据保留，但不再生效。
- 老板看板只认 `core.json` 里 `office.employeeRoles` 显式配置的 `boss` 角色，旧的 admin、manager、owner 角色不会自动拿到看板。`focus=saPipeline` 下钻只给看板会话。

## 业务口径

改下面任何一条，都要先和业务确认。

- 日报和有效沟通都按 22:00 切日。
- 有效沟通：客户当天满足任一条就算 1 次，同一客户一天最多 1 次：
  - 上传并确认有新增聊天的截图，不要求勾选「挖出痛点」；
  - 正式保存跟进速记或粘贴（未接通除外）；
  - 上传通话录音或核实电话、双向语音通话的 MD 转录。

  按上传或保存的业务日统计，次日有新跟进重新计。打电话单独凭录音或核实的通话转录计次，截图及只标已接通不增加电话数。
- 未接通只算一次联系尝试：不算首次联系，不推进阶段，也不改最近跟进时间。
- 勿扰客户不出回复草稿和军师建议（返回 409 `CONTACT_RESTRICTED`），也不进到期和逾期提醒。
- AI 输出里的金额，只保留知识库原文里出现过的，其余替换成 `［待核价］`。未核价的草稿不能一键复制，也不能直接发送。
- S/A/B 评级必须有客户本人说的原话。说话人不明的录音只能当背景。
- 以下功能已经下线，禁止恢复：首响考核、销售电脑本地企微采集。

## 数据与安全

- 不在生产数据目录跑测试或脚本。核查生产库时用副本（`VACUUM INTO`），只读。
- 不要提交密钥、令牌、`core.env`、`.env`、数据库、客户原图和录音。`.local/` 是本地草稿区，已被 git 忽略。
- 新增错误码时，同时在 `mobile-client/src/errors.js` 补中文提示。测试会检查契约文档里的每个错误码都有中文提示。
- `docs/sales-v2-mobile-auth.md`、`docs/sales-v2-mobile-api.md`、`docs/sales-v2-sidebar-coach.md` 会被测试读取，不要改路径。

## 文档

- 每次部署或切换开关后，更新 `docs/CURRENT-STATUS.md`。
- 业务规则有变化，写进 `docs/sales-sop-rules.md`；接口有变化，写进对应的契约文档。
- 方案稿、过程稿和交付报告不进仓库，放 `.local/` 或 PR 描述里。
