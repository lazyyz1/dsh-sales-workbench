# 同事接入与二次开发快速指南

本仓库是 **DeepSeek Harness 完整底座 + 销售工作台 + 老板看板**，拉下来即可在本地一键跑起和线上一致的 Harness 环境。

## 1. 拉取代码并一键启动

环境要求：**Node.js 24.x**（Windows PowerShell）

```powershell
git clone https://github.com/lazyyz1/dsh-sales-workbench.git
cd dsh-sales-workbench
git checkout main
git pull origin main

# 1) 安装 Harness 底座依赖（只需执行一次，或 runtime/ 变更时执行）
npm ci --prefix runtime

# 2) 启动本地 Harness（自动挂载销售工作台、老板看板和 plugins/ 下你的自定义插件）
powershell -NoProfile -File scripts/dev.ps1 -Port 3083
```

启动完成后打开终端输出的 `http://127.0.0.1:3083/?token=...`，左侧栏直接能看到 **「老板看板」**。

> 如果你之前跑过老版本：直接拉最新 `main` 再跑 `scripts/dev.ps1`，脚本会自动给旧的 `.local/profile` 补齐 `dsh-boss-board` 插件，无需手动清理或改配置。

## 2. 分支与分工

- **`main`**：线上正在运行的最新稳定版，拉代码、看文档以它为准。
- **`integration/sales-rebuild`**：日常开发与合流分支；每次部署上线后同步到 `main`。新功能请从它开 `feat/a-*`、`feat/b-*` 分支，合入后删除。
- 两条线的文件分工、线上服务拓扑和运维开关，统一见 [CURRENT-STATUS.md](CURRENT-STATUS.md)。
- `plugins/<你的插件>/` 可自由新增（`scripts/dev.ps1` 自动挂载，见 [plugins/README.md](../plugins/README.md)）；改 `boss-board/client-src/` 后跑 `node scripts/build-boss-board-client.mjs` 重新生成 `client.js`。

## 3. 本地开发权限说明

- **Harness 侧边栏**：点击左侧「老板看板」默认拥有全权限。
- **独立网页入口（`http://127.0.0.1:3083/boss-board`）**：通过 `scripts/dev.ps1` 启动时，默认开启了本地免鉴权（`DSH_BOSS_BOARD_DEV_OPEN=1`，**仅限本机 `127.0.0.1`/`localhost` 生效，绝对不会影响云端生产环境的权限校验**），方便你直接打开页面联调老板看板与人事看板。
- 如需在本地测试线上 401/403 无权限引导页，启动时加上 `-StrictAuth` 即可：
  ```powershell
  powershell -NoProfile -File scripts/dev.ps1 -Port 3083 -StrictAuth
  ```

## 4. 在老板看板中挂载你的人事（或其他部门）自定义页面

在你的前端插件或 `boss-board/` 里注册部门视图即可：

```js
window.__DSH_BOSS_BOARD__?.registerDepartmentView('hr', {
  label: '人事',
  order: 20,
  render({ range, period, timezone, data, board, loading, refresh, onNavigate }) {
    // 返回 React Element，自由设计人事看板界面
  },
});
```

如需通过 HTTP 协议把独立后端服务数据接入老板看板，可参考 [docs/department-plugin-contract.md](./department-plugin-contract.md)。
