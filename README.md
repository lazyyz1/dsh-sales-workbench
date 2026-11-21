# Harness 销售工作台

DeepSeek Harness 的销售工作台插件，提供客户档案、企微单聊同步、聊单分析和人员日报。3083 主机按销售身份管理访问范围，同事版插件在各自电脑上采集、选择客户并提交单聊文字。

## 项目目录

- `sales-inbox/` 是 3083 工作台和业务接口。
- `sales-inbox/setup/employee-harness/` 是同事版的本机插件和启动脚本。
- `runtime/` 锁定 Harness 的 npm 依赖。
- `scripts/dev.ps1` 启动本机开发预览。

## 本机开发

在 Windows 上安装 Node.js 24，然后在仓库根目录运行：

```powershell
npm ci --prefix runtime
powershell -NoProfile -File scripts/dev.ps1 -Port 3097
```

打开终端输出的本机地址，从 Harness 主界面进入侧栏的「我的客户」。默认预览使用模拟记录和独立的 `.local/preview-data`。

## 团队部署

正式配置在主机本地管理。用 `scripts/dev.ps1 -Live -Port 3083` 启动开发服务，并在本机配置公司飞书应用、公司身份和内网团队地址。飞书扫码需要在 Harness 的本机插件环境中安装 `dsh-feishu` 及其二维码依赖。企微同步配置从 `sales-inbox/wecom-sync.config.example.json` 开始。本机采集组件使用部署方提供的 WeComArchive，内网桥接使用部署方的证书。

飞书表格和知识库通过以下环境变量配置：

- `DSH_SALES_FEISHU_BASE_TOKEN`、`DSH_SALES_FEISHU_BASE_URL`、`DSH_SALES_FEISHU_LEADS_TABLE`
- `DSH_SALES_FEISHU_DAILY_TABLE`、`DSH_SALES_FEISHU_FOCUS_TABLE`、`DSH_SALES_FEISHU_MASTER_TABLE`
- `DSH_SALES_FEISHU_WECOM_REPORT_TABLE`、`DSH_SALES_FEISHU_PILOT_RECORD`、`DSH_SALES_FEISHU_TEST_GROUP`
- `DSH_SALES_FEISHU_WIKI_URL`、`DSH_SALES_FEISHU_WIKI_SPACE`、`DSH_SALES_FEISHU_PRODUCT_NODE`、`DSH_SALES_FEISHU_PRINCIPLES_NODE`
- `DSH_SALES_TEAM_ORIGIN` 是同事版的内网 HTTPS 团队地址。

仓库包含源码、依赖锁文件和配置示例。业务数据、访问凭据、证书、安装包和运行目录留在部署环境。
