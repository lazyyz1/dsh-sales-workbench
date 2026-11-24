# 老板上手指南

## 第一次设置

用老板登录的 Harness 打开工作台设置。公司飞书先填自建应用凭据并检测。已配置网页授权时，复制 HTTPS 回调地址到飞书开发后台，再用公司账号登录一次确认。企业微信填企业 ID、客户联系 Secret 和需要扫码绑定时的自建应用凭据。检测出现 84061 时，按提示在企微后台给对应成员开通客户联系。出口 IP 有值时可直接复制到可信 IP 白名单。

点一次「自动创建表格」。系统会创建客户主表、人员日报表和首响字段。提示字段类型冲突时，核对飞书原字段后再检测。播报群可以选择现有群或创建「销售首响播报」。设置工作时段和三档时间，再开启提醒。正式实例上点通知检测会在所选群发一条测试消息。

保存模型密钥和名称后检测一次。AI 默认只给建议，员工在日报或客户卡确认采纳或改判。最后把员工登录链接或二维码发给同事，同事登录公司飞书并绑定企微后自动开通。完成一次配对和采集后，员工引导会显示就绪。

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
