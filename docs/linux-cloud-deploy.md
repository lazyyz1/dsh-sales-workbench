# Linux 销售工作台部署与迁移

## 运行模式

工作台和独立进线分开发布。部署前先核对[线上版本和开关](CURRENT-STATUS.md)。[销售分级管理](sales-v4-accounts.md)与[M1 分步接入](sales-v4-intake.md)需要独立配置。仅设置 `intakeMaster.claimDbFile` 只读核验接待关系，配齐事件地址与内部凭据后才会切换工作台消费来源。含新版正式增量的库必须走兼容回退流程。

| 模式 | 私有监听 | 公网入口 | 数据目录写入者 |
| --- | --- | --- | --- |
| 独立 Core | `127.0.0.1:3093` | TLS 443 → `127.0.0.1:3443` | Core |
| Core + Harness 代理 | Harness `127.0.0.1:3083`，Core `127.0.0.1:3093` | TLS 443 → `127.0.0.1:3443` | Core |
| Harness 进程内 | Harness `127.0.0.1:3083` | TLS 443 → `127.0.0.1:3443` | Harness |

将 3083、3093、3443 留在回环地址。管理员通过 VPN 后的 SSH 转发访问 Harness，例如 `ssh -L 3083:127.0.0.1:3083 ops@server`。每个数据目录只允许一个工作台调度器。systemd 冲突声明和 SQLite 调度锁会约束模式切换。

## 安装与配置

### 已运行环境的升级检查

- 主工作台与独立 M1 分开升级。独立进线的工作目录和启动脚本在 `/opt/dsh-sales-intake`，可写数据目录为 `/var/lib/dsh-sales/intake`。仓库通用进线单元使用主工作台路径，不能直接覆盖独立单元。核对服务实际启动路径、写入范围和数据源后再发布。
- 保留 Core 的跟进池服务覆盖配置和 `DSH_SALES_FOLLOWUP_HOLD_FILE` 指向的受保护名单。名单和凭据不进仓库。升级前核对程序支持、配置及读取权限，避免历史客户误入日常跟进。
- 线上 Caddy 主配置额外引入 `hr.Caddyfile`。保留人事入口，对照路由后做增量更新。备份程序单独维护，主应用更新不能替换备份服务覆盖配置。

### 基础安装

1. 准备 Linux、Node.js 24、FFmpeg 和 ffprobe。若希望 Linux 云端飞书跟进纪要同样自动生成全景档案与跟进脉络 PNG 配图，另安装轻量矢量渲染器与中文字体：`sudo apt-get install -y librsvg2-bin fonts-noto-cjk`（未安装时自动安全降级为结构化文本）。部署审核后的源码到 `/opt/dsh-sales-workbench`，发布目录由 root 所有且服务账号只读。需要 Harness 时，在准备发布目录时运行 `npm ci --prefix runtime` 和 `npm install --prefix deploy/linux/harness --ignore-scripts --no-package-lock`。
2. 创建无登录权限的系统用户及组 `dsh-sales`。代理模式另建 `dsh-harness` 用户及组。把 `deploy/linux/systemd/` 下对应的单元安装到 `/etc/systemd/system/`。
3. 从 `deploy/linux/config/` 安装 `core.json.example` 和 `core.env.example` 为 `/etc/dsh-sales/core.json` 和 `core.env`。JSON 需允许 `dsh-sales` 读取。有秘密的环境文件由 root 持有并设为 `0600`，由 systemd 注入。填写 HTTPS 域名、反代凭据与飞书 OAuth。Core 的代理令牌和反代密钥各用 `openssl rand -hex 32` 独立生成。代理模式安装 `harness.env`，与 Core 使用相同代理令牌。进程内模式使用 `core.env`。
4. 加密配置使用 `DSH_SALES_CONFIG_KEY`（64 位十六进制）。全新实例也可让 Core 生成服务用户持有的 `0600` 文件密钥。已有加密配置时，预检会尝试解密全部配置段。密钥资料单独保管。
5. 运行 `systemctl daemon-reload` 后选择一种模式。服务自动运行预检。若 Node.js 24 不在 `/usr/bin/node`，在对应环境文件用 `DSH_NODE` 指定绝对路径，预检和启动会共用该路径。在私有 Harness 设置向导核对公司租户、飞书 App、企微客户联系 CorpID/Secret 与员工身份。Boss Board 的公网 API 根据团队会话及账号角色返回结果。

~~~bash
# 独立 Core
sudo systemctl enable --now dsh-sales-core.service
# 需要 Harness 代理时再启用这一项
sudo systemctl enable --now dsh-sales-harness.service

# 若选择进程内模式，停用上面两个单元后单独启用
sudo systemctl enable --now dsh-sales-harness-inproc.service
~~~

切换模式时先用 `systemctl disable --now` 停用上一模式的单元，再启用下一模式，避免重启后争抢端口或数据目录。`journalctl -u <unit> -n 100` 可查看预检与启动日志。独立模式用 `curl --fail http://127.0.0.1:3093/healthz` 查看存储、调度和企微轮询状态。进程内模式检查 Harness 私有入口和公网团队页。

使用多用户办公网关的服务器在发布目录执行以下命令。重新启用网关会建立 Core 启动时拉起网关的依赖链接；网关按 `After` 在 Core 之后启动，`PartOf` 传递 Core 的停止和重启，网关自身异常退出仍由 `Restart=on-failure` 恢复。其他 Harness 模式保持各自的启用配置。

```bash
sudo install -m 0644 deploy/linux/systemd/{dsh-sales-core,dsh-office-gateway}.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl reenable dsh-office-gateway.service
sudo systemctl restart dsh-sales-core.service
sudo systemctl is-active dsh-sales-core.service dsh-office-gateway.service
```

### 独立 Core 录音转写

在 Core 私有环境文件设置 `DSH_SALES_DOUBAO_ASR_KEY`，使用豆包语音的录音文件识别 2.0 标准版（`volc.seedasr.auc`）。办公网关共用 `core.env` 时，用 `dsh-sales-core.service.d/doubao-asr.conf` 单独加载 `EnvironmentFile=/etc/dsh-sales/doubao-asr.env`，密钥文件由 root 持有、权限 0600。保留 DeepSeek 配置，不配置 `DSH_SALES_ASR_BRIDGE_TOKEN`。启用豆包后不会再将录音交给其他转写服务。重启 Core 后核对本机 `/healthz` 的 `recordingAsr.provider` 和 `paused`。已有失败任务需负责人手动重试。

豆包通过 `gateway.origin` 下的 `GET/HEAD /sales/asr-source` 拉取原音频。销售域的 HTTPS 反代须允许此路径和 Range，访问日志不得记录查询串。每个任务使用独立随机凭证，数据库只保留凭证摘要，最多 15 分钟有效，撤销、完成或失败即失效。不要将客户播放链接、会话信息或内部地址提供给转写服务。任务编号和查询进度保存在 `audio_doubao_tasks`，重启后接着查询，超过 3 小时 5 分钟标记超时。DeepSeek 按说话人编号判断角色，无法判断时保留原文并标记未知。

办公域使用 hr.Caddyfile 时，新路径 /sales/m-api/customers/*/recordings 和旧路径 /sales/team-api/recordings-upload 必须同时命中录音规则，早于 11 MiB 通用规则。同步主 Caddyfile、办公域片段和新版工作台，核对两域实际生效的路由。确认 /sales/team-static/recording-worker.js 和 /sales/team-static/mediabunny-1.66.8.js 可按同源 JavaScript 加载，无须外部 CDN。录音入档后即可切换客户或关闭页面。上传中的文件要等到收到入档回执。多个客户可同时转写，Core 有 3 个独立的提交和查询任务，每 2 秒调度一次；等待豆包结果期间会让出位置。同一客户在多个窗口重复上传相同文件时沿用已有录音。

正常查询间隔由前 5 分钟的 4 秒逐步延长至 10 秒，15 分钟后为 20 秒，网络错误另行退避。日志中的 `[sales-asr]` 使用匿名任务标识，记录提交、取音请求和结果处理耗时。识别等待包含服务商取音、排队与本机轮询。查看原音时电脑端使用登录会话访问现有的 `/sales/team-api/recording-media`，支持 Range；手机继续使用绑定会话的签名链接。

Caddy 全局日志过滤器对 `token` 和 `sig` 查询参数脱敏。部署时将模板中的 `log default` 同步到实际 Caddyfile，验证后平滑重载。夜间备份将相同的录音文件硬链接到备份盘的上一份完整快照，数据库仍独立备份。不要原地改写备份内的媒体文件，恢复时复制到独立位置并验证 `SHA256SUMS`。不改变已有备份的保留期。

**旧版 Harness 转写**。升级现有 Harness 时，在停服窗口备份 `$DSH_HOME/profiles/web` 的 `package.json` 和 `cordis.patch.yml`，用新版模板更新这两个文件。需要启用 SiliconFlow 电话转写时，在 Harness 服务的私有环境文件设置 `DSH_SALES_ASR_API_KEY`。代理模式使用 `harness.env`，并在 Core 和 Harness 的环境文件配置相同的独立 `DSH_SALES_ASR_BRIDGE_TOKEN`。进程内模式使用 `core.env`。

### 人事工作台

把完整构建包放入 `/opt/dsh-sales-workbench/plugins/dsh-hr-workbench/`，其中包含插件的 Node 入口、浏览器模块和文档依赖。Linux Harness 启动时自动装入插件。进程内模式可让老板看板直接读取本机人事提供方：此时不要设置 `DSH_BOSS_BOARD_CONFIG`，数据目录里也不要放含 `hr` 部门的 `boss-board-departments.json`。两者同时存在时人事插件会让出看板，并在日志提示移除旧的 HR HTTP 快照配置。

办公网关在同一入口提供岗位选择。员工用公司工作台飞书应用扫码后，可直接进入获准的人事岗位。网关为人事启动独立的 `hr-P-…` 实例，按请求签发短期身份声明。人事 AI 会话目录可放在 `/var/lib/dsh-sales/hr-ai-workspace`。[服务环境示例](../deploy/linux/config/core.env.example)

将人事 SQLite v36 和原数据密钥保存在 `/var/lib/dsh-sales/hr-data/`，由服务账号持有；目录权限为 0700，文件权限为 0600。在办公网关和核心服务的环境中配置相同的 `HR_WORKBENCH_NODE_DB`，并为人事实例配置 `HR_WORKBENCH_KEY_FILE`、`HR_WORKBENCH_PUBLIC_ORIGIN=https://<办公域>`。需要飞书云文档授权时，在云文档应用登记 `https://<办公域>/hr-archive/api/hr-documents/authorize/callback`，并填入 `HR_CLOUD_GRANT_REDIRECT_URI`。

将办公 HTTPS 入口转发到办公网关，在 `/office-login` 选择人事后进入 `/?panel=hr-workbench`。旧 `/hr-workbench` 仍可打开人事工作台。已有 VPN 或办公 IP 白名单可继续在反向代理层限制访问。员工账号绑定、角色配置及离职对账见[公司身份交接说明](office-feishu-identity.md)。


SiliconFlow 的单个转写请求最多接收 1 小时录音。音频压缩可降低上传体积，超时长录音需先拆分再上传。[SiliconFlow 转写接口](https://docs.siliconflow.cn/docs/api/audio-transcriptions-post)

纯 Core 首次引导时，可先在新的私有数据目录放置 `sales-feishu-company.json`，内容为公司已验证的 `tenantKey`。受信管理员可用 Core 代理令牌以 `Authorization: Bearer …` 调用回环 `/api/sales/setup` 和 `/api/sales/sales-accounts`。需要图形界面时临时启用私有 Harness 代理完成初始化。

### 企微与飞书

- Linux 在 Core 内轮询。正常首轮建立存量基线，随后导入新增。切换窗口需要补收时，把 `worker.intakeSince` 设置为带时区的 ISO 8601 时间。此模式按加好友时间补收并跳过旧联系人。核对完成后移除此字段，即可恢复生命周期同步。成员权限不足或扫描不完整时暂停判定移除。权限恢复后连续两次完整缺失才记为流失。
- 云端把 `feishuTargets` 写入 `core.json`，使 `tenantKey` 与已验证的公司租户一致。按需配置 `leads`、`wecom`、`master`、`daily`、`focus`。每项使用 `{ "base": "…", "table": "…", "url": "https://…/base/…" }`，日报可独立指定 Base。先核对租户和字段权限，再启用写入。
- `aiTable` 使用 `enabled: true`、`tenantKey`（可继承顶层值）、`base`、`table`、`at`，以及可选 `fieldMap`，例如 `{ "客户编号": "Customer ID" }`。`retiredTables` 使用 `[{ "tenantKey": "…", "base": "…", "table": "…", "replacementUrl": "https://…" }]`。同租户、同 Base、同表命中时停止访问。
- `knowledge` 使用 `space`、`url`、`product`、`principles` 和可选的行业速查节点 `industry`。跟进发布使用 `followup` 的 `enabled`、`space`、`rootNode`、`parents`（人员 ID 到节点的映射），以及适用的 `linkField`、`progressField`。可按原档案配置开启 `allowSalesSelfSelect`。Linux 装好 `librsvg2-bin` 与 `fonts-noto-cjk` 后会通过 SVG→PNG 渲染出与 Windows 一致的全景档案与脉络配图（未装时自动降级为原生表格、文本和纪要块）。FFmpeg 和 ffprobe 用于校验新录音，已有录音支持 HTTP Range。
- `groups` 使用 `notifications`、`daily`、`newFriend` 三个可选群聊 ID，分别对应原有通知开关。需要签名回调时，企微配置 `worker.intake.callback` 的 `enabled`、`token`、`encodingAESKey`。飞书配置 `worker.notify.cardCallback` 的 `enabled`、`encryptKey`、`verificationToken` 和同租户的播报应用。回调路径分别是 `/sales/callback/wecom` 与 `/sales/callback/feishu-card`。OAuth 使用单独的 `/sales/feishu-return`，其 HTTPS 源须与团队入口相同。
- 新库可在私有数据目录准备 `wecom-sync.config.json`，首启会导入加密配置。已迁移库读取加密的 `worker` 段。企微普通凭据可在设置向导更新。修改回调或补收起点时，在停服窗口用当前密钥环境读取 `createWorkbenchConfig()` 的 `worker`，合并所需字段后用 `setMany({ worker: … })` 保存。避免输出凭据和回调原文。
- 企业微信后台配置「可信域名」时，把下载的 `WW_verify_*.txt` 放进 `/etc/dsh-sales/wecom-verify/`（目录 `0755`，文件 `0644`，反代进程可读）。两套反代模板只放行根路径下这一种文件名，其余路径仍返回 404。「可信 IP」填服务器的固定出口 IP（`curl -s https://ifconfig.me`），先配可信域名再配可信 IP。

## Nginx 或 Caddy

选用一套反代。公网只转发团队资源、老板看板与已启用的签名回调。先装 TLS 证书，使公开域名与 `gateway.origin` 完全一致。反代覆盖 `X-Sales-Client-IP` 与 `X-Sales-Proxy-Auth`。Core 验证回环 CIDR、密钥和单值客户端 IP，再对登录及配对限流。员工会话 Cookie 保留 `Secure; HttpOnly; SameSite=Strict`。

- **Nginx** 使用 `sales.conf` 站点和 `/etc/nginx/dsh-sales/proxy-common.conf`。用 root 编辑 `0600` 的 `proxy-secret.conf`，内容为 `set $dsh_sales_proxy_auth "实际反代密钥";`。执行 `nginx -t` 后重载。
- **Caddy** 使用 2.10 或更高版本。Ubuntu 24.04 自带源里是 2.6，不认识 `{client_ip}`，网关会拒绝所有请求（「反向代理身份或客户端地址无效」）；按 Caddy 官方文档添加 `dl.cloudsmith.io/public/caddy/stable` 软件源后再安装。给 Caddy 服务单独配置 `DSH_SALES_DOMAIN`、`DSH_OFFICE_DOMAIN`（如 `office.ipcontenthub.com`）和 `DSH_SALES_REVERSE_PROXY_SECRET`。销售域名的 `GET /` 跳到办公登录，`GET /sales`、`/sales/team`、`/boss-board`、`/office-login` 按原 URI 和查询参数跳到办公域。若现场使用精简配置，将示例 Caddyfile 的两组精确 matcher 和 handle 放在销售域通用反代之前。加载与 Caddy 服务相同的环境后执行 `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`，通过后重载。办公域与销售域的录音路径均限制 100 MiB、上传超时 600 秒、平台回调体限制 64 KiB。 [Caddy 请求体限制](https://caddyserver.com/docs/caddyfile/directives/request_body)
- 使用 **Cloudflare** 时，把示例文档 CIDR 换成 Cloudflare 的完整当前网段，限制源站流量来自这些网段，并检查直连来源无法伪造客户端 IP。Caddy 将真实 IP 配置导入全局 `servers` 块。 [Caddy 受信代理配置](https://caddyserver.com/docs/caddyfile/options#trusted_proxies)
- 公网 `/sales/team` 和 `/boss-board` 应跳到办公域。用员工测试号核对销售面板、截图上传、录音 Range 及飞书与企微回调，老板接口应按未登录、普通销售、老板账号分别返回 401、403、200。办公域旧销售扫码 POST 返回 410，已发布员工本机 Harness 仍可使用销售域的同名接口。销售域的 `/api/hr/*`、`/internal/*`、`/healthz` 应为 404，公网 3083/3093/3443 应无法直连。

## Windows 导出、Linux 恢复与换钥

1. 在批准的维护窗口冻结源业务写入，停掉源工作台和旧企微 worker。用加密该库的 Windows 用户运行导出脚本，分别选择新的数据库备份目录和密钥目录，源目录留作回滚。

   ~~~powershell
   .\deploy\linux\migration\export-windows.ps1 -DataDir '<原数据目录>' -BackupDir '<新备份目录>' -KeyDir '<独立密钥目录>' -Node '<Node.js 可执行文件绝对路径>'
   ~~~

2. 经受限通道传输备份目录下的 `db/`。密钥 `workbench-key.bin` 走独立通道。SQLite 主库与通知账本的快照均包含已提交的 WAL 数据。按清单单独复制录音媒体（`recordings/`）和仍由文件保存的业务状态。Windows Archive 和 DPAPI 文件留在原机归档。
3. 在 Linux 上用服务用户从权限受控的父目录恢复到**新目录**。工具校验 staging 中两库的 SHA-256、大小、行数、`quick_check` 和 `foreign_key_check`，再同盘一次发布目录。随后复制上一步的附件。

   ~~~bash
   node deploy/linux/migration/verify.mjs /secure/import/db
   node deploy/linux/migration/restore.mjs /secure/import/db /var/lib/dsh-sales/data-next
   ~~~

4. 给 `workbench-key.bin` 设 `0600`，以 `DSH_SALES_CONFIG_KEY` 提供新生成的随机 32 字节十六进制密钥后运行以下命令。旧密钥也可通过 `DSH_SALES_OLD_CONFIG_KEY` 注入。所有配置段在同一事务中换钥，失败时整笔回滚。将新密钥写入目标服务的 `core.env`，退出临时换钥环境并清除临时副本。备份保留匹配的独立密钥。

   ~~~bash
   node scripts/workbench-key.mjs re-encrypt --data-dir /var/lib/dsh-sales/data-next \
     --file /secure/keys/workbench-key.bin
   ~~~

5. 用隔离数据验证通知目标、人员归属、历史客户和日报。正式切换时把 `DSH_SALES_LAB_DATA` 指向新目录，检查域名、网关、签名回调及 SaaS 白名单。启动云端进线前确认旧同步器已停止。调度锁文件 `.scheduler-lock.sqlite` 留在源目录。

## 备份、回滚与 HR 隔离

- 日常备份由 `dsh-sales-backup.timer` 于北京时间 03:30 加最多 10 分钟随机延迟触发。12 月 23 日起采用[独立备份程序和只报告模式](../deploy/linux/backup/README.md)。重装时先核对备份盘、数据盘和服务覆盖配置。旧版 `dsh-backup.sh` 带有自动清理逻辑，观察期不得单独运行，也不得只安装旧服务模板而遗漏覆盖配置。备份和原数据仍在同一台机器，需要单独核验异机副本。
- 在维护窗口冻结业务附件与两库写入。运行 `node deploy/linux/migration/backup.mjs DATA_DIR NEW_BACKUP_DIR`。工具持有调度锁并用 SQLite 备份 API 生成快照。用 `verify.mjs` 复核完整性。按保留周期加密存储快照、独立密钥与附件，并定期演练恢复。
- 回滚前停止目标入口及调度器，封存切换后的新增数据。回切前一发布目录时一并切回对应数据目录及密钥。回切 Windows 时从已验证的源快照与原密钥启动，再对账切换期间的新增数据。保持单边写入，检查进线、客户列表、日报和老板看板。
- 仍使用独立 HR 服务时，由单独的账号、端口、数据目录与签名密钥提供人事摘要。Boss Board 通过 `boss-board-departments.json` 接入，限制签发者、接收方、租户和角色。销售反代的 `/api/hr/*` 固定返回 404。 [部门 HTTP 合约](department-plugin-contract.md)

## 现有 Windows 3083

生产已全部运行在 Linux（`/opt/dsh-sales-workbench` 与独立 M1 `/opt/dsh-sales-intake`），Windows 3083 非云模式和销售本机采集助手均已停用，不再维护。
