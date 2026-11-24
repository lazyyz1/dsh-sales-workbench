# 任务 R1：身份重构——一个人一个人员 ID

工作目录是独立 worktree，分支 `codex/redesign-v2`，基于 `ea1707d`（任务 A、B、C1、C2 完成，147 项测试全部通过）。Node 24，测试命令 `node --test tests/*.test.mjs`。开工前先读 `docs/long-task/workbench-phases-3-5-summary.md`、各任务进度记录，以及 `docs/long-task/codex-brief-D-deploy-blockers.md`（上一个被中止的任务，问题描述仍然有效，本任务取代它）。

这是一次重构的第一步。整体设计（用户已确认）：
- **登录**：飞书登录 → 校验是本公司飞书租户的人 → 首次登录强制企微扫码绑定 → 生成唯一人员 ID。**新成员不需要审批，自动开通，默认角色「销售」**。第一个完成配置的人（现有的老板身份）是管理员。
- **Harness 框架保留**，工作台继续作为 Harness 插件运行（插件模式为正式运行方式；C2 的独立模式保留但不是本任务重点）。
- 后续任务（不在本任务范围）：R2 进线回调与飞书梯度提醒、R3 员工采集助手与匹配优化、R4 设置向导与测试实例。本任务的数据模型要为它们打好基础。

## 已核实的真实数据事实（来自真实数据副本，只给数量）

真实数据副本：`D:\codex-data\worktrees\dsh-workbench-briefs\realdata-copy`（**只读**；需要写时先整个复制到你自己的临时目录）。

- `leads.json`：111 位企微接口客户，`owner.id` 是 `wecom-<hash(corpId, userid)>`，分属三位企微成员：显示名「段局教培AI-助理晴天」77 位、「段局教培AI～助理杨杨」31 位、「李俊恒」3 位。110 位是「待首联」。全部有 `wecom.externalId` 和 `enteredAt`，没有 `remark`。
- `employee_chat_leads`（在 `employee-wecom-chats.sqlite`）：138 位本机导入客户，`owner.id` 全是同一个 `feishu-<...>`，对应账号「周佳玥」。共 1443 条消息（外发 971）。
- `sales-accounts.json` 只有 2 个账号：键 `wecom-...` 的「李俊恒」（老板，有飞书身份）；键 `feishu-...` 的「周佳玥」，`member` 只有 `{ name }`，**从未做过企微绑定**。
- 已和用户确认：**周佳玥使用的企微账号就是「段局教培AI-助理晴天」**（即 leads.json 里那个 `wecom-...` 负责人）。
- 杨杨没有工作台账号；同步器对她的 userid 报 84061（无客户联系权限）。
- 同步器状态里有 76 位存量客户只建了基线、未导入。
- 现有代码：`sales-accounts.mjs` 的 `loginCompanyFeishu` 已做租户校验，账号 id 由飞书身份派生为 `feishu-<hash>`；`linkWeCom` + `sales-wecom-login.mjs`（`qrConnect` 扫码）已能把企微 userid 关联到账号，但人员 id 不变，客户负责人仍用 `wecom-...`；`salesPerson()` 在有绑定时返回企微 ownerId。三套 id（`feishu-*`、`wecom-*`、本机客户 `local-wecom-*`）混用是当前所有问题的根源。
- `core/leads.mjs` 的 `load()` 只返回 `isWeComCustomerId` 的客户，未统一的 `local-wecom-*` 客户会从页面上消失。
- 插件启动会自动做 JSON → SQLite 迁移，而 `migrate-customer-identity.mjs` 在 SQLite 切换后拒绝运行。

## 要做的事

### 1. 人员表（新的唯一身份）
- 在 `workbench.sqlite` 新建 `people` 表：`id`（形如 `P-<随机>`，与飞书、企微都无关）、`name`、`role`（`admin` / `sales`，可扩展 `manager`）、`status`（`active` / `disabled`）、`feishu_tenant`、`feishu_app_id`、`feishu_open_id`（唯一）、`wecom_corp_id`、`wecom_user_id`（同一企业内唯一）、`created_at`、`updated_at`。另建 `people_events` 审计表（绑定、换绑、改角色、停用、迁移）。
- 约束：一个飞书身份只对应一个人员；一个企微 userid 只对应一个人员；换绑必须由 admin 操作并留审计。
- 提供 `resolvePerson({ feishuOpenId })`、`resolvePerson({ wecomUserId })`、`resolvePerson({ legacyOwnerId })`（兼容 `feishu-*` / `wecom-*` 旧 id，迁移期间使用）。

### 2. 登录与绑定流程
- 飞书登录（插件模式用现有 dsh-feishu 扫码；独立模式用现有网页授权）→ 校验租户 → 找到或**自动创建**人员（默认 `sales`、`active`）→ 若未绑定企微，会话处于「待绑定企微」状态：除了绑定页和退出，所有业务接口返回 409「请先绑定企业微信」，前端自动跳到绑定页。
- 企微扫码（复用现有 `sales-wecom-login.mjs` 的 `qrConnect` + `user/get` 校验）→ 写入人员的 `wecom_user_id` → 自动进入工作台。若该 userid 已属于别的人员，提示「此企微账号已被某某绑定，请联系管理员」，不自动抢占。
- 现有老板身份（`sales-team-owner.json` 指向的飞书身份）迁移为 `admin`。之后 admin 可以在人员页改角色、停用、解除绑定。
- 停用的人员：会话立即失效，不能登录；其客户保留，在人员页提示「有 N 位客户待转交」（转交动作本任务只做手动转交给另一位人员，离职继承接口留给后续）。

### 3. 全系统负责人改用人员 ID
- 客户的 `owner.id`、事件里的 `employeeId` / `fromOwner`、日报人员、通知收件人、采集来源绑定（`employee_chat_sources` 等）、待认领、参与者绑定、业务事实的 `by` / `businessOwner`、分级记录、上传回执里的人员键、会话等，**全部改用人员 ID**。请 grep 全仓库找出所有使用 `owner.id`、`ownerId`、`employeeId`、`weComOwnerId(`、`feishu-`、`wecom-` 作为人员标识的地方，逐一列出并处理。
- 企微侧需要 userid 的地方（同步器归属、通知、接口调用）通过人员表查 `wecom_user_id`，不再从 `wecom-<hash>` 反推。
- 同步器导入新客户时：按 follow_user 的 userid 找人员；找不到（该企微成员还没登录绑定过）就先创建一条「未登录」的占位人员（`status: 'pending-login'`，只有 `wecom_user_id` 和企微显示名），客户挂在它名下；这个人第一次飞书登录并扫码绑定同一 userid 时，**自动合并**到这条占位人员上（不是新建）。这样杨杨这种还没登录的人，客户也有确定归属。
- 日报、看板按人员 ID 汇总，保证每人一行。

### 4. 数据迁移（真实数据要能一次迁好）
- 新脚本 `scripts/migrate-people.mjs --data-dir <目录> [--dry-run|--apply] [--link <飞书账号姓名或 id>=<企微 owner id 或企微显示名>]...`。
  - 从 `sales-accounts.json`（或已迁移的 SQLite 账号数据）、`sales-team-owner.json`、`leads.json` 的 owner、同步器 state、本机客户 owner 中收集所有旧身份，生成人员。
  - 已做过企微绑定的账号，按绑定合并；没做过的（周佳玥）通过 `--link 周佳玥=段局教培AI-助理晴天` 合并到对应的企微负责人；企微负责人没有对应账号的（杨杨）生成 `pending-login` 占位人员。
  - 合并后把所有引用改成人员 ID（第 3 节的清单）。
  - `--apply` 前完整备份（JSON + SQLite 一致性快照），失败整体回滚，幂等。
- **迁移顺序问题必须解决**：插件启动时，如果检测到人员迁移或客户身份迁移尚未完成，**暂缓** JSON → SQLite 自动迁移和所有写入型后台任务（同步器导入、AI 队列、通知），页面只读可用，并在顶部提示「数据升级未完成，请运行 scripts/migrate-people.mjs」。或者让所有迁移脚本都能直接在 SQLite 上运行——二选一，选更稳的，说明理由。最终必须保证：无论先跑哪一步，都不会出现「某个迁移再也跑不了」。
- **未统一的本机客户必须可见**：`local-wecom-*` 客户在身份统一前照常出现在列表、客户卡、聊天、日报里，标注「待统一身份」，可以正常跟进。

### 5. 真实数据副本演练（必须做）
- 在副本的临时拷贝上按部署顺序完整走一遍：`migrate-people --dry-run` → `--apply --link 周佳玥=段局教培AI-助理晴天` → 启动核心（或用核心模块）加载客户列表和日报人员。
- 报告给出（**只给数量，不贴姓名和聊天内容**）：迁移前后的人员数、每位人员名下客户数（用「人员 1/2/3/4」代称）、本机客户 138 位全部可见、消息总数前后一致、日报人员行数、`pending-login` 人员数、任何报错。
- 演练有问题就修，修到干净为止。

## 硬性约束
- 不访问 `D:\Documents\ChatGPT\拆解\`，不请求 127.0.0.1:3083，不调用企微、飞书、DeepSeek 真实接口，不 `git push`。
- 不改业务口径（首响、日报、AI 规则不在本任务范围）。
- 按功能分几次提交（人员表 / 登录绑定 / 负责人改造 / 迁移脚本 / 启动保护与兼容 / 文档），英文祈使句提交信息，这份说明一起提交。不新增 npm 依赖。

## 防偷懒要求
1. 不留 `TODO` / `FIXME` / 占位实现 / 空 catch，完成后 grep 并贴结果。
2. 已有测试全部继续通过；因为人员 ID 改造而必须修改的已有断言，只改 id 的来源，不改业务含义，逐条列出。
3. 每项都有自动化测试，至少覆盖：自动开通与默认角色；租户外拒绝；未绑定企微时业务接口 409；企微 userid 冲突不抢占；占位人员在首次登录绑定同 userid 时自动合并；停用后会话失效；admin 换绑和改角色留审计；全系统引用改为人员 ID（用一个含全部引用类型的合成数据集验证迁移后不存在任何 `feishu-*` / `wecom-*` 人员引用）；日报每人一行；迁移 dry-run 不写、apply 备份与回滚、幂等；启动保护（未迁移时写入型任务暂停、页面只读可用）；未统一的本机客户可见可跟进。
4. 完整运行 `node --test tests/*.test.mjs`，统计行原样贴出。
5. 在 `docs/long-task/` 新增本任务记录，并更新 summary 的上线步骤。

## 报告格式（中文）
1. 提交列表。2. 改动文件清单。3. 验收对照表。4. 人员引用改造的完整清单。5. 迁移顺序方案及理由。6. 真实数据副本演练的全部数量结果（不含姓名）。7. 修改过的已有断言。8. 完整测试统计行、grep 结果。9. 部署时要执行的确切命令顺序。10. 没做完或有意不做的部分。
