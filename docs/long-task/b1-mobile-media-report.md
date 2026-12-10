# Batch 1 第四项后端交付

2026-12-10，分支 `integration/sales-rebuild`，工作区基线 `c5e4c27`。以下接口供前端 A 联调。验证使用临时 SQLite、合成媒体和本机回环网关。线上发布及 Caddy 配置由部署方处理。

## 手机录音上传

`POST /sales/m-api/customers/:id/recordings?extension=m4a&occurredAt=…&callId=…`。使用当前移动 Bearer，直接发送音频文件字节。浏览器使用同源请求，Content-Type 可用对应的 `audio/*` 或 `application/octet-stream`。请求体上限 **52,428,800 字节（50 MiB）**，声明长度和实际流入字节均受限。

| 参数 | 约定 |
| --- | --- |
| `extension` | 必填，小写。沿用 PC 的 `m4a/mp3/wav/ogg/aac/amr`，校验文件头、实际音轨和解码时长，最长 4 小时。 |
| `occurredAt` | 建议传实际通话时间，使用带时区的 ISO 时间。省略时取服务端收到请求的时间。 |
| `callId` | 可选，关联同客户、同一分钟且有效的电话补录。客户 ID 取自路径。 |

新录音返回 **202**，同租户、同客户、同 SHA-256 的重传返回 **200**。重传即使提交另一通话时间也返回原记录的时间、时长和当前状态。PC 的去重口径继续包含通话时间。一次新录音只创建一个转写任务，后续处理走现有录音证据流程。

```json
{
  "recording": {
    "recordingId": "6f149a2c-5fd2-4557-b304-15d74459acf9",
    "state": "queued",
    "occurredAt": "2026-12-10T02:00:00.000Z",
    "duration": 18.5
  },
  "version": 3
}
```

`duration` 单位为秒。`version` 是客户当前版本。A 方可按 `recordingId` 合并本地列表，收到 202 后提示“已上传，等待转写”，刷新 `GET /sales/m-api/customers/:id/evidence` 取得 `recordings[].mediaUrl`。转写状态沿用 `queued/running/ready/failed`。

| HTTP / code | 含义与客户端处理 |
| --- | --- |
| 400 | 检查时间格式、重复或未知参数、关联的电话补录。 |
| 401 | 移动会话失效，重新登录。 |
| 403 `READ_ONLY` | 当前客户可读，写入受限。响应附 `readOnly:true, canEdit:false`。 |
| 404 `CUSTOMER_NOT_FOUND` | 客户不存在或超出范围。接收文件期间发生转交或托管到期，提交时会再次验权。 |
| 409 | 原录音已撤销，或通话发生时的负责人待核对。 |
| 413 / 415 / 422 | 分别表示超出字节上限、文件类型或封装不支持、音频无法解码或时长超限。共用 PC 校验器的错误可按 HTTP 状态和 `error` 处理。 |
| 429 `RATE_LIMITED` | 按租户和实际操作人统计滚动 60 秒，最多 6 次。换客户或换票仍共享额度。通过权限检查的尝试计数，包括重复及格式、大小校验失败。 |
| 503 | 工作台录音只读，或本机缺少解码工具。缺少工具时附 `MEDIA_TOOLS_MISSING`。 |

权限沿用第 3 项的 `authorizeWrite`。本人和有效托管人还需具备客户写权限。托管受原白名单、工作号和到期时间约束，`uploadedBy` 记录实际上传人。

## 截图上传与确认

`POST /sales/m-api/customers/:id/screenshots` 沿用 multipart，提交顺序以文件 part 为准。服务端先检查原始请求的数量、字节和配额，再按图片 SHA-256 保留每组第一张。每个保留的文件只保存和送识别一次。确认仍由销售在选定客户后主动提交。

| 待确认响应字段 | 前端 A 的用法 |
| --- | --- |
| `duplicateImages: number[]` | 被跳过的原始文件下标，**从 0 开始**。例如上传 `[甲, 甲, 乙]` 返回 `[1]`。 |
| `messages[].imageIndex` | 仍指向原始选图列表。上例中乙图的消息返回 `2`。多图识别无法确定归属时可为 `null`。 |
| `alreadyUploaded: boolean` | 本批至少一张图片与该客户有效的已确认批次相同。可以继续确认。 |
| `messages[].alreadyUploaded` | 消息所属图片命中跨批重复时为 `true`。缺省时按 `false` 处理。 |
| `pendingBatchId` | 继续传给 `/screenshots/confirm` 或 `/screenshots/discard`。 |

`POST /sales/m-api/customers/:id/screenshots/confirm` 返回 `insertedCount`、`dedupedCount` 及同值的 `dedupSkippedCount`。三者单位均为**消息条数**。跳过的图片数取 `duplicateImages.length`。跨批提示仅比较同租户、同企业、同客户的有效确认记录。

沿用截图入口的错误处理。超过 9 张、单张 10 MiB 或整批 30 MiB 时返回 413 `BODY_TOO_LARGE`，格式不支持为 415，识别结果为空为 422 `EMPTY_EXTRACTION`，触发截图频控为 429 `RATE_LIMITED`，重复确认为 409 `ALREADY_RESOLVED`。200 中的 `SCREENSHOT_MISMATCH` 表示客户名称需人工核对，与重复图提示可同时出现。

图片摘要以 JSON 数组存放在 `pending_screenshot_batches.image_hashes_json`，通过已有确认回执关联批次。启动证据模块时幂等加列。首次再上传该客户截图时，历史有效批次中仍留存的原图会补算摘要。升级前已清理且未留摘要的图片无法追溯比对。新批次的摘要在原图清理后仍可用于提示。原图沿用既有 30 天清理任务。

## 截图原图

详情的 `customer.events[].imageUrl` 和证据页的 `messages[].imageUrl`、`latestActive.imageUrl` 提供同源相对地址。详情最近动态最多 20 条。一次响应中，同一图片的多条消息共用一个 URL。缺少有效图片引用时，按文字消息展示。

`GET /sales/m-api/customers/:id/screenshot-media?ref=…&expires=…&sig=…`。使用**取得 URL 时的同一个 Bearer** 鉴权 fetch，将返回的 Blob 显示为图片，预览关闭后释放对象 URL。签名最长有效 5 分钟，也受会话到期时间限制。`expires` 为 Unix 毫秒。HMAC 绑定租户、会话 tokenHash、客户、图片引用和过期时间，使用独立的 `sales-mobile-screenshot-url-v1` 派生密钥。

| 响应 | 前端处理 |
| --- | --- |
| 200 | 图片类型为 `image/jpeg`、`image/png` 或 `image/webp`。响应含 `Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff` 及当前客户权限标头。 |
| 403 `MEDIA_LINK_INVALID` | 过期、跨票、串客户或签名参数被修改。重新读取详情或证据页获取新地址。 |
| 404 `CUSTOMER_NOT_FOUND` / `MEDIA_NOT_FOUND` | 客户权限已变化，或原图引用不属于该客户当前有效的确认批次。 |
| 410 `MEDIA_EXPIRED` | 已确认的原图文件已清理，保留消息文字，提示“原图已过留存期”。 |

验签后，在同一数据库事务中复查客户权限、核对批次和库内相对路径并记录查看。只读穿透查看他人原图成功时，审计使用 `resourceType=screenshot`、`resourceId=ref`。同一查看者重复打开同一客户的同图，5 分钟内记一次。

## Caddy 待部署方配置

请在现有 PC 录音规则旁，为 **`POST /sales/m-api/customers/*/recordings`** 单独设置 `request_body { max_size 52428800 }`，放在通用小请求体处理规则之前，沿用 PC 录音的上游和响应超时。销售入口使用 `deploy/linux/caddy/Caddyfile` 的 `sales_gateway`。若同时开放人事 VPN 入口，`deploy/linux/caddy/hr.Caddyfile` 的 VPN 分支也需要同一路径和上限。

原图使用 `GET /sales/m-api/customers/*/screenshot-media`，沿用当前移动 API 反代，无需提高请求体上限。后端销售网关和插件代理已识别上传和原图路径。本次未修改 Caddy、前端或构建脚本，未连接部署服务器。

## 本地验证

专项文件 `tests/b1-mobile-media.test.mjs` 的 7 个用例全部通过，覆盖真实 WAV 解码、磁盘字节、SHA-256 重传、单次入队与转写入档、声明长度和无长度流超限、滑动限流、托管与上传中转交，以及截图去重、历史摘要补算、签名、权限收回、审计、文件清理和网关透传。截图识别使用模拟模型响应，录音转写使用本地测试文本。测试没有调用外部模型。

已执行要求的 `node --test tests/*.test.mjs`。本机为 Windows、Node v24.20.0，默认运行器创建测试子进程时返回 `spawn EPERM`，改动前 137 个文件和改动后 138 个文件均未进入测试体。

为取得全量实测，用外层进程逐文件启动 `node --test --test-isolation=none`，每个文件独占一个 Node 进程。基线取本地 `git archive c5e4c27`，交付版取最终工作区。两版使用相同的临时预加载适配，只将异步 FFmpeg / ffprobe 命令的输出交给临时文件描述符，执行实际二进制并读取其输出。适配未加入仓库。

| 同环境逐文件全量 | 文件 | 用例 | 通过 | 失败 | 跳过 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 修改前 | 137 | 1206 | 1165 | 37 | 4 |
| 修改后 | 138 | 1213 | 1173 | 37 | 3 |

按文件名和用例名比对，**37 个失败完全相同，新增失败 0 个**。任务单的“约 16 个”是参考值。跳过数相差 1 项，原因为基线归档缺少本地 runtime 依赖，工作区的个人目录用例实际运行通过。

前端基线失败为 `tests/mobile-client.test.mjs` 的构建产物 `--check` 用例，两版均在启动 Node 子进程时遇到 `EPERM`。后端契约测试和截图确认集成测试已同步断言新增字段与路由。最终工作区的 `git diff --check` 通过。
