# 老板上手指南

## 第一次设置

用老板登录的 Harness 打开工作台设置。公司飞书先填自建应用凭据并检测。确认应用已发布，销售在应用可用范围内，并能以公司身份扫码。企业微信填企业 ID 和客户联系 Secret，确保该凭据能读客户联系成员和成员姓名。出现 84061 时，在企微管理后台的「客户与上下游 → 客户联系 → 权限配置 → 使用范围」加入对应人员。出现 60020 时，复制向导显示的出口 IP，加入「应用管理 → 自建应用 → 企业可信 IP」，等同步恢复后再检测。配置了网页授权回调和自建应用的环境优先显示企微扫码，办公室 IP 入口可以直接选姓名。

点一次「自动创建表格」。系统会创建客户主表、人员日报表和首响字段。提示字段类型冲突时，核对飞书原字段后再检测。播报群可以选择现有群或创建「销售首响播报」。设置工作时段和三档时间，再开启提醒。正式实例上点通知检测会在所选群发一条测试消息。

公司飞书、企业微信、飞书表格、员工开通都通过后，系统会标记首次设置完成。通知和模型按需开启。同步器的 IP 变化会进入通知台账，开启通知后由飞书发给管理员。

在「员工开通」检测安装引导和安装文件。把链接或二维码连同根证书指纹发到公司飞书群。需要独立核对下载文件时，也从公司飞书发「安装文件 SHA-256」。首次使用采集前，在「待认领会话」导入企微存量客户。员工完成第一次采集后，引导显示就绪。显示账号不一致时请员工核对电脑上的登录账号并重新选择。新入职员工没有足够的既有客户供自动核对时，管理员先核对本人身份与企微账号，再到人员页面确认该绑定。

## 办公室安装入口

1. 用已核验的 Windows Node.js 24 和 WeComArchive 0.0.18 生成新版助手。版本号须高于已发布版本。以正式数据目录下的 `collector-release` 为发布目录，将生成的 ZIP 和 `release.json` 一起发布。

   ~~~powershell
   node scripts/build-collector.mjs --version 1.1.0 --archive $ArchiveExe --out (Join-Path $DataDir 'collector-release')
   ~~~

2. 保留团队网关的 HTTPS、办公 IPv4 地址和网段。安装引导默认在同一个地址的 3444 端口。如果与团队端口冲突，默认 3445。只在办公网段的防火墙规则里开放该 HTTP 端口，员工工作台仍使用原 HTTPS 入口。PFX 未携带根证书时，为网关配置增加 `lan.rootCertificate`，指向服务账号可读的公开根证书 CER 或 PEM 文件。自定义端口使用 `lan.installerPort`。已导入 R4 的实例需要在配置存储更新网关项。

   ~~~powershell
   @'
   import { createWorkbenchConfig } from './sales-inbox/workbench-config.mjs';
   const [folder, port, rootCertificate] = process.argv.slice(2);
   const config = createWorkbenchConfig(folder);
   const gateway = config.stored('gateway');
   if (!gateway?.lan) throw new Error('请先核对团队 HTTPS 和办公网段配置');
   config.setMany({ gateway: {
     ...gateway, lan: { ...gateway.lan, installerPort: Number(port), rootCertificate },
   } });
   '@ | node --input-type=module - $DataDir $InstallerPort $OfficeRootCer
   ~~~

3. 重启 Harness，再走四个必做检测。用一台普通员工电脑验证下载文件的 SHA-256、安装时的 Windows 提示、桌面快捷方式和登录自启动。随后用员工身份核对飞书登录、企微绑定、配对、首次采集。证书轮换后刷新安装包，新包固定新证书，已固定旧证书的电脑需重新下载。

## 先开测试实例

从仓库根目录运行。$DataDir 指向要复制的数据目录。原数据在采集或写入时请先使用一致性备份作为复制源。

~~~powershell
npm.cmd ci --prefix runtime
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/start-sandbox.ps1 -DataDir $DataDir -BlockModel
~~~

访问脚本给出的地址，默认是 http://127.0.0.1:3097/sales/team。打开客户列表、客户卡、日报、首响和设置检测。测试实例写飞书、写企微或发消息时会记录拦截。真实读取默认关闭，确认需要读取后用 -AllowReads 启动。希望在授权范围内调用模型时可省略 -BlockModel。继续使用已有副本时加 -Reuse。配套 R4 页面合并前，可通过 Harness 已认证的管理接口核对这些结果。

手头只有旧 3083 数据时，可以在启动命令后加 -SourcePlugin $OldPlugin -Link $Link，同时升级复制出来的那份数据。$OldPlugin 是旧插件目录，$Link 是已确认的飞书账号与企微负责人关联。

## 升级与回滚

先在测试副本上试一轮。正式切换时，停旧工作台、同步器和写入入口，再由正式服务使用的 Windows 账号运行。把 apply 输出的备份目录保存下来。

~~~powershell
node scripts/upgrade-3083.mjs --source $OldPlugin --data-dir $DataDir --dry-run --link $Link
node scripts/upgrade-3083.mjs --source $OldPlugin --data-dir $DataDir --apply --link $Link
~~~

启动新版 Harness 后，核对人员、客户、待认领、日报和首响。升完级发现问题时，先停新版并留存升级后新增业务，再用 apply 输出的备份路径恢复。

~~~powershell
node scripts/upgrade-3083.mjs --data-dir $DataDir --rollback $BackupDir
~~~

恢复成功后按原部署配置重启旧版本。复制服务配置到另一台机器或换 Windows 服务账号前，先安排主密钥随备份安全迁移。需要跨账号运行时，由部署环境提供受管的 DSH_SALES_CONFIG_KEY，并在写入配置前确定使用哪一种密钥。
