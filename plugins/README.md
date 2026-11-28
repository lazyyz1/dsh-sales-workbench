# 自定义插件目录（Harness 底座扩展）

把你基于 DeepSeek Harness 开发的插件（例如人事看板、基于 Harness 架构的 AI 功能插件等）直接放到这个目录的子文件夹里即可，**`scripts/dev.ps1` 启动时会自动挂载并加载**，不用手动改任何 profile 配置文件。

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

> 提示：详细开发与启动说明见 [docs/colleague-quickstart.md](../docs/colleague-quickstart.md)。
