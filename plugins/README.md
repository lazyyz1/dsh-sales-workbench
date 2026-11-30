# 自定义插件目录（Harness 底座扩展）

把构建完成的 Harness 插件放到此目录。Windows 的 `scripts/dev.ps1` 和 Linux 的 `deploy/linux/launch-harness.sh` 会在启动时识别插件并自动写入 Web profile 的加载清单。移出插件目录后重启即可卸载。插件包应包含 `package.json`、其声明的 Cordis 补丁和运行所需文件。

## 目录结构示例

```text
plugins/
  dsh-hr-board/
    package.json        # 必填，含唯一的 name 字段（如 "dsh-hr-board"）
    cordis.patch.yml    # Harness 插件挂载声明
    index.js            # 后端入口（可选）
    client.js           # 前端入口（可选，可注册侧边栏或老板看板部门视图）
```

## 最小 `package.json` 示例

```json
{
  "name": "dsh-hr-board",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",
    "./package.json": "./package.json"
  },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": { "platform": "web", "inject": ["@deepseek-ai/dsh-client-ui-slots"] }
  }
}
```

本地开发见 [Windows 启动说明](../docs/colleague-quickstart.md)，部署人事入口见 [Linux 部署说明](../docs/linux-cloud-deploy.md#人事工作台)。
