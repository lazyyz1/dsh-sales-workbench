# 办公平台媒体入口运维

## 分清首次装载与日常开关

现有 Core 和网关不具备在线装入新代码的能力。不得对在用销售进程直接执行交接包里的 restart 命令。首次装载只能随另行批准的平台版本一同准备，并在隔离环境完成验证。若要求在既有进程从未装载本版本的情况下不停服升级，当前不具备发布条件。禁止同一生产数据目录运行两个调度器。

只在装载新代码时设置两服务的 OFFICE_MEDIA_ENABLED。模板初始值 false。将该值设为 true 仅表示预装能力，两端均配置 OFFICE_MEDIA_STATE_FILE 后，文件缺失、损坏或为 disabled 时不会放行。正式激活前先在预装且关闭状态完成销售登录、录音、长流、侧栏、日报及进线验证。

## 预装条件

- 仅使用平台仓库的两个独立 systemd drop-in、办公域路径规则及媒体子域示例。保留原有办公来源限制、录音大小、超时及军师压缩排除。子域必须使用 forward_auth。外部不得直连 3083、3093、3460 或内部路径。Caddy 只在鉴权通过后直连本机媒体服务。禁止对公共文件整份覆盖。
- /etc/office-private 由 root 持有，权限 0700。独立的 Ed25519 签名文件 exchange.pem、events.pem 以及三个独立随机 32 字节 base64url 凭据 principal、api、worker 均为 root:root 0600。使用具名 OpenFile 注入，缺文件允许销售启动、媒体不可用。仅将两把公钥及各自需要的服务凭据提供给媒体。不得通过共享环境文件或个人工作区传入。核验员工进程与服务用户、父进程和凭据目录隔离。
- /etc/dsh-office-media 由 root:root 持有，权限 0755，state 文件由平台控制工具原子写入，普通服务账号只读。媒体配置目录需允许媒体服务账号穿越，禁止开放销售配置。旧 /run/dsh-office/media-disabled 只作兼容否决，恢复前须核对，不得用它替代持久关闭。
- 将平台自有的 deploy/linux/office-media-disable 安装为 root 持有的 /usr/local/sbin/office-media-disable，权限 0755。禁止由媒体发布覆盖。默认关闭手工授权和媒体管理。确认两仓会话契约后再配通知开关。禁止开无限预算或借用销售密钥。

## 本机操作语义

由本机运维人员在已批准的环境调用 deploy/linux/office-media-control.mjs。status 使用本机独立服务身份访问网关 /internal/office-media/status，并核实 Core 的存储、调度器、密钥通道及状态代次。匿名请求返回 404，公网禁止访问。不得使用未登录的 /office-healthz 作为成功依据。

- enable 先确认受保护的状态、媒体 /readyz、数据库模式和四个前端产物。通过后生成新的启用标识，原子替换状态并再次复核。失败退回关闭。首次启用前还须实测子域授权链、身份权限、外发开关和媒体资源配额。
- disable 先持久关闭，再验证两端状态。健康检查失败仍保留关闭文件。缺失或不可读视为关闭。重新启用必须产生新代次，旧会话不能复活。已建立的媒体长流及后台任务由媒体方停用。单独关闭和重新开放不重启销售服务。
- 状态切换后记录实际版本、开关和回退点，核查队列、销售健康及在途操作。若公共程序需回退，保留最新数据库、队列和外部回执，另行按平台发布流程处理。

## 离线回归

使用模拟数据和独立临时目录。先运行 `node docs/frontend-handoff/verify.mjs --checks`，再与同环境基线逐项对比全量失败名称。两仓联调前由媒体组构建 frontend/dist/live。指定 MEDIA_TEST_ROOT 为该独立副本目录，MEDIA_TEST_CADDY 为测试 Caddy 可执行文件，执行 `node --test tests/office-media-joint.mjs tests/office-media-platform.test.mjs`。测试只使用回环端口。未指定测试 Caddy 时仅覆盖直接鉴权分支。
