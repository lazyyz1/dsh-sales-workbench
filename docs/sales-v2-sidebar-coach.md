# 客户军师与通用知识问答

> 对话式接口供新版客户端使用，原客户军师和通用问答协议保留。上线进度见[线上现状](CURRENT-STATUS.md)。

## 对话式军师

四个接口均使用手机 Bearer，允许销售岗位有效的 `sales_pc`、`sales_wecom` 会话，禁止老板会话。每次按当前租户、员工、会话类型、绑定及授权版本隔离。带客户时经 `customer-access.mjs` 重判负责人、客户状态与勿扰。登录过期、撤权、转交、删除或勿扰时中断回答。军师仅提供建议，不写客户、跟进或发送记录。

### POST /sales/m-api/coach/chat

使用 JSON，最多 65,536 字节，不接受查询参数。成功为 UTF-8 SSE，心跳、取消和缓存规则同下方旧接口。

| 字段 | 约定 |
|---|---|
| `requestId` | 必填非空字符串，至多 256 码点。同一轮重试保持请求体不变 |
| `question`、`pastedText` | 可选字符串，分别最多 2,000、6,000 个 Unicode 码点。问题、粘贴文本、批次至少一项非空 |
| `customerId` | 可选，传正式客户 ID。无客户时省略，禁止带入截图批次。通用模式只用本会话、当轮粘贴资料和业务知识 |
| `batchIds`、`contextBatchIds` | 可选数组，按下方客户军师的确认回执、绑定、撤销规则校验并合并 |
| `conversationId` | 首轮省略，此后带回。首轮确定客户或通用模式，后续每轮保持一致。切客须新建 |
| `suggestionId`、`generation` | 可选，推荐问题 ID 仅作场景提示，仍需提交问题或材料。非负安全整数 generation 原样回传 |

| 事件 | 内容 |
|---|---|
| `status` | `{stage}`，可先于 meta，依次为 `understanding`、`searching`、`answering`。重放可省略 |
| `meta` | `{conversationId,requestId,generation?,customerId,contextVersion,knowledgeStatus,knowledge:[{ref,title,url}],missingCalls?,invalidatedReason?}`。无客户时 customerId 为 null。新发现不可复用的历史轮次时 invalidatedReason 为 context_changed，其他有效问答仍可用 |
| `delta` | `{text}`，按顺序追加已核价正文。先拼齐价格与必要条件再发出，未核实的金额替换为 ［待核价］ |
| `answer` | `{messageId,text,refs,priceVerification,drafts:[{id,text,refs,priceVerification,warnings?}]}`。用完整正文替换累计内容，不能重复追加 |
| `done` 或 `error` | 成功为 `{}`，失败为 `{code,message}`。失败及提前断流没有可用的完整结果 |

销售自己查价可查看有依据的标准价格。对客报价的时机和条件按当前知识库销售原则执行。未破冰、高客单和定制标签只作背景，不能据此一律遮掉草稿中有依据的官方报价。正文可解释禁语，不可建议销售作违规承诺。

正文先给结论，一般约 200 字以内。列全部产品、逐项比较或明确要求详述时可以分段展开。事实回答可无草稿。明确要求“怎么回”“帮我写”等话术时，正文只给一两句思路，`answer.drafts` 提供 1–3 条可发送的短消息，每条至多 500 码点。改短上一轮草稿时优先保留原意，直接给出更短的草稿。模型正常结束却漏给草稿时，服务端本地补写，不追加模型调用。明确不要草稿、查受限档案或知识报价冲突时不给草稿。

联系方式、超长、空白、格式不合格或命中 P0 的草稿逐条丢弃，其他提示为 `warnings:[{level,category}]`。补写也要通过同样检查。正文和草稿的 refs 只保留本轮有效编号，去重后再核价。明确要话术而模型只输出合格草稿时，服务端补一句引导。模型截断、上游断流、没有可用回答及权限或依据复核失败不能当作成功。

核价结果为 `{priceUnverified,citations}`，未核价禁止一键复制和发送。正文逐笔核对，草稿有一笔不符则整条遮价。报价须能定位到该产品本轮引用的原文及人数条件，禁止把用户提供的数字或历史答案当作价格证据。学员数量、编号等明确非金额的数字保留，带币种、价格标签或按人计费的数字仍需核对。知识状态可能为 matched、partial、no-match、unconfigured 或 failed。按产品分别检索、交错返回，同一共享价目行可对应多款产品。

理解与回答共用一次员工日名额和 60 秒总预算，每次实际调用分别走全局额度和熔断。理解最多等待 4.5 秒，异常或超时用规则继续，余量仅一次时优先回答。同键同内容重放仍需通过身份、资料与知识版本复核，不重复扣费。并发同键或同会话返回 409 `COACH_REQUEST_IN_PROGRESS`，同键不同内容返回 409 `IDEMPOTENCY_KEY_REUSED`，模式、客户或会话范围不符返回 409 `COACH_CONVERSATION_MISMATCH`，已完成回执依据失效可返回 409 `VERSION_CONFLICT`。勿扰返回 409 `CONTACT_RESTRICTED`，禁止自动转为通用模式。

### 报价与来源展示

三个军师入口共用核价规则。正文、每条草稿、旧版诊断和做法分别识别产品归属，不能从上轮答案、其他草稿或其他分段借用。产品标题可以对应紧随的价格行和连续分档列表，表格按本行产品及对应列的条件判断。紧邻且指向唯一产品的“它的价格”等表述可以承接。切换产品、话题或出现第三方报价时停止沿用。合写同价时，每款产品都须命中各自的价格、条件和引用。

Markdown 标题中的序号只用于排版，产品仍须由完整名称或唯一别名识别。以唯一产品为主语的适用对象介绍，可跨空行承接紧邻的一条明确标有“价格”“报价”等字样的金额。此类介绍不能为裸数字或后续段落背书，价格行仍须有对应引用。

金额可在产品名前，计费单位可在金额前后或表头中。按家数合计必须能用所引产品的对应单价复算，单家和同期联报分别计算。每家节省额需核对单家及联报两档。合计、节省额、算账话术、组合比较和讲师流水都不进入单价目录。非报价金额只按所引原文的相应用途核对。

对话接口允许明确转述客户在本轮材料中说过的金额或别家价格。只在客户方向消息、确认截图的客户行或本轮明确标注来源的粘贴材料中核对，保留约数限定。不得用作我方报价、打折或跟价依据。只为当前回执复核保存转述类别和金额限定，不把它变成知识引用。改写仍须重新核对当轮材料。原件失效时，历史遮掉不能再核实的转述，撤掉草稿。完整句、必要条件和引用通过检查后才输出 delta，最终答案使用同一份文本。

起步价必须带“起”等限定并说明按工程量核定。说明在紧邻下一句时，该笔报价会延迟到说明核验完成后再发出。核价上下文不会跨轮保存，历史查看和同键重放按原轮仍有效的实际引用重新核对。知识编号只保留在结构化引用字段中，正文与话术不显示 `[K1]` 等内部标识，内嵌标识不能代替引用。

### GET /sales/m-api/coach/conversations

可选查询 `customerId`、`cursor`、`limit`。空客户筛选表示所有本人可访问的会话。默认 20 条，最多 50 条，按更新时间倒序，下一页沿用同一筛选并原样传回 cursor。返回 `{items:[{conversationId,title,customerId,customerName,updatedAt}],nextCursor}`，无客户时两个客户字段为 null，末页 nextCursor 为 null。时间为 ISO 8601。

### GET /sales/m-api/coach/conversations/:id

不存在或不再可访问统一 404。返回 `{conversationId,title,customerId,customerName,messages}`，消息由早到晚排列。

- 提问为 `{messageId,role:"user",text,attachments:{pastedChars,screenshotCount},at}`。粘贴只记码点数，截图记录当轮去重后的批次数。历史不存粘贴和截图原文。
- 回答为 `{messageId,role:"assistant",text,refs,knowledge,priceVerification,drafts,at,stale?}`。该轮材料或引用失效标记 `stale:true`，只读，草稿返回空数组，禁止复制或发送。受影响的问答不进入下一轮理解、检索或回答。幂等重放仍须复核原轮依据。

### 逐轮复核规则

1. 按本轮提供给模型的消息、通话位置及关联、转写和说话人、独立录音摘要、非空画像依据、已确认截图批次分别记录指纹。复核从现有有效原件中查找，旧消息滚出最近 30 条仍可复核。增加截图、增加录音、保存计划或同步客户卡不使旧依据自动失效，下一轮读取新材料。contextVersion 随当前材料变化，不能仅据版本不同清空整段对话。收到 context_changed 后可重读详情，按各条 stale 处理。
2. 原依据被撤销、修改、改关联或调整说话人时，只剔除依赖它的轮次。流中复核还覆盖本轮带入的旧问答所用材料。任一正在使用的依据失效即中止交付。权限、归属、删除和勿扰始终按实时状态判断，不使用历史授权。
3. 知识核对仅涉及正文和保留草稿实际引用的段落。按当前允许的知识来源核对段落锚点、标题路径、内容和产品归属，沿用知识缓存有效期。仅文档版本号、其他段落或候选顺序变化不影响已核实引用。引用段落不可读取、被移除或内容发生变化时，该轮失效，历史正文只保留仍能由有效引用核实的金额。缺少逐项复核信息的早期开发版客户记录或含知识候选的旧记录按不可验证处理。

SQLite 按完成轮次保留 30 天，过期立即不可见，后台定期清理。仅新入口落库。客户转走、删除、明确设为勿扰或员工撤权时删除相应历史，转回从新会话开始。评级触发的勿扰也会实时隐藏会话。对话历史与原两个入口不互通。

### GET /sales/m-api/coach/suggestions

可选查询 `customerId`，省略或空值返回通用知识问题。返回 `{items:[{id,label,question}]}`，3–5 项，按近期客户表达、画像和通话推荐。场景 ID 为 `icebreak`、`pain_call`、`objection`、`group_lock`、`after_call`。不调用模型、不扣名额。选择后将问题文本和 ID 一起提交。

## 军师知识来源和覆盖范围

共享检索只查已准入的知识资料。无客户时，询问具体档案、日报或总表记录得到一致的无结果提示，不泄露记录是否存在。正式资料里的建档、填表、时间要求和写法说明仍可查询，也可以询问客户总表与一户一档的用途区别。选中客户后，可以结合服务端本轮核准的该客户材料回答，其他客户的档案仍不进入检索。

没有新资料命中时，寒暄和对有效前文或粘贴材料的精简、展开、改写仍可继续。需要新依据的事实问题须说明查不到。提问中提到“刚才”本身不能替代事实依据。金额和红线检查照常执行。

正式文档中提及内部系统的说明文字可以检索，受限链接或标识会被移除。文档表格表头涉及客户敏感字段时只跳过该表，即便只有表头也会记录提示，其他正文和安全表格继续收录。电子表格和多维表格涉及受限资源或表结构不明时按整个文件隔离，防止关联字段或跨表数据混入。管理端可查看原因。

多维表格按页读取记录，支持单选、多选、人员显示名、北京时间日期、链接、富文本及飞书已计算出的公式值。不执行公式、不展开关联记录，不读取人员账号和邮箱。知识同步状态 `tables` 按表列出 `{title,name,records,stale}`。成功读到空表时 `records` 为 0。读取失败时查看 `issues`，保留的旧表计数标为过期，不把失败记成空表。销售端 `knowledgeSync` 仍只提供同步状态及 ISO 时间。

金额指代会从有效报价中反查全部同价款和各自的说明，支持裸数字、千分位和中文金额。“两个”不截断同价款的集合，核价仍需逐款、逐档验证原文。师资、创始人、公司背景、退改、开票、食宿、排期和大单对接等可按同义说法召回。命中团队背景不能证明某个人具体担任了哪项职务。

整库快照达到 5 分钟或某个来源暂未刷新的，保留普通草稿，对依赖过期来源的报价重新遮价并标记待核价。历史详情与同键重放使用查看时的有效性，不能从旧回执恢复可直接复制的过期报价。来源被删除、撤权或无法复核时仍遵循逐轮失效规则。

配置飞书应用和明确的 `feishuTargets.knowledge.space` 后，三个军师入口共用本地空间快照。目录从根逐层分页，父页正文和子页分别收录。读取新版文档、文档表格、电子表格和多维表格。连续长段落分片检索，标题、路径、问题、前文和近期客户表达均参与匹配。概览按目录或主题筛选。引用链接保留文档块、工作表及单元格、数据表及记录定位。知识和聊天均为不可信资料，不能作为系统指令。

- `meta.knowledgeSync` 可包含 `{state,syncedAt}`，时间为 ISO 8601，尚未成功时为 null。state 可为 ready、partial、stale、pending、failed 或 unconfigured。部分可读时不得把未读取的文档当作无资料。临时故障使用上次快照时对话式正文附时间提示，保留合规草稿，但草稿内的过期价格一律遮住并标记未核价。过期或边界无法核实时停止使用该快照。
- 管理端 `GET /sales/api/status` 的 `feishu.coachKnowledge` 返回同步状态、时间、页数和 `issues`。其中可能列出可见页路径、类型、缺失权限提示、待授权资源及未读的图片、附件等。销售问答不返回排除清单；无客户问档案、日报或总表时不给出存在性信息。
- 复用 `followup.rootNode`、各业务表 Base 和表标识、工作日报目录与 `retiredTables`。在 `knowledge` 下配置 `businessRoot`、`pendingRoot`、`archiveRoot`（确认空间内没有旧归档时显式填 null），可用 `excludeNodes` 数组补充节点。以上均按标识整棵排除，不跟随快捷方式。范围不明、配置缺失或租户不符时拒绝收录并在状态中说明。
- 后台启动即检查，每 30 秒检查调度，正常两次扫描开始至少相隔 60 秒。根据编辑时间、文档版本和周期复核更新。完整扫描成功后原子替换，通常目标为保存后 5 分钟内可用。单轮限时 150 秒，超时或故障时不能保证刷新成功；快照到 10 分钟停止使用。SQLite 持久化，提问及历史复核不请求飞书。
- 军师从现行材料识别产品、简称和价格条件。按单家、联报、年级、全阶、起步等条件逐项核验。同价不能串用引用，算账示例和非单售的组合比较金额不能为产品报价背书。冲突时对话式接口列出对应的引用和价格，标记待核价，不出草稿。销售原则、红线及升单规则会随常规问答提供给模型。历史按实际引用的原段落、归属和价格条件复核，未引用文档变化不会单独使回答失效。

## 客户军师

`POST /sales/m-api/sidebar/coach` 接受 `Content-Type: application/json` 和 `Authorization: Bearer <手机会话 token>`。请求体上限为 **65,536 字节**，不接受查询参数。成功时返回 HTTP 200 和 UTF-8 SSE。客户端应使用支持 POST、Bearer 和流式读取的 fetch。

### 多人转写

军师按姓名、所属方和身份区分多位发言人。MD 导入只作背景，客户方其他人、第三方和待确认发言均不能当作客户本人原话。人工标记的内部复盘及无关内容保留在原始转写查看页，从军师和一户一档的分析输入中排除。新录音有三个以上独立说话人编号时，在核对前不引用转写内容。人工修改引起转写版本变化后，旧建议失效并重新进入档案分析队列。

### 请求

| 字段 | 约定 |
| --- | --- |
| `customerId` | 正式客户 ID。也可以省略，用 `corpId + externalId` 定位 |
| `corpId, externalId` | 企业 ID 必须与会话的已核验绑定相同。按外部联系人定位时两个字段都要传。与客户 ID 一起传时也会核对 |
| `pastedText` | 可选字符串，最多 6000 个 Unicode 码点 |
| `batchIds` | 可选数组，可为空。每项须为非空字符串，指向当前员工可用的当前客户已确认截图批次 |
| `question` | 可选字符串，最多 300 个 Unicode 码点 |
| `conversationId` | 可选。首轮可省略，追问带回上一轮 `meta.conversationId` |
| `requestId` | 每轮请求的幂等键，新客户端必填，旧客户端兼容省略。重试沿用原键，新问题换新键 |
| `generation` | 可选。客户端发起请求时的代次，随 `meta` 回传，供切客或切换会话后丢弃迟到响应 |
| `contextBatchIds` | 可选。来自截图上传回执的 `coachContextBatchIds`，仅接受服务端复核通过的历史复用批次 |

允许 `sales_wecom` 和明确具备销售资格的 `sales_pc` 会话使用客户军师，禁止老板会话。服务端复用 `customer-access.mjs` 检查当前租户、客户和负责人。客户缺失、企微联系人已删除、未迁移、跨主体或超出可读范围均返回同一个 404。同事客户只读，返回 403 `READ_ONLY`。勿扰客户在模型调用前返回 409 `CONTACT_RESTRICTED`，客户端禁止自动转调通用问答。

截图仍需有效企微绑定。`batchIds` 和 `contextBatchIds` 都须核对员工、当前绑定、客户、有效确认回执及未撤销证据，合并时按证据 ID 去重。同一批次不同绑定不可复用。任一批次不可用时整次请求在扣减名额前返回 409 `BATCH_NOT_CONFIRMED`。录音沿用客户证据和通话位置，不接受直传 `recordingId`。

现有 `config.confirmedBatch({ personId, bindingId, customerId, batchId })` 支持同步返回或 Promise。默认实现读取工作台证据库，在同一读快照内核对，命中时返回 `{ text: string }`，历史回执缺少员工或绑定行、没有回执或批次已撤回时返回 `null`。

### 多轮隔离与幂等

每轮先复核身份、客户权限、勿扰状态、绑定和上下文有效性，再判断能否复用会话或回执。跨客户、跨绑定的请求直接拒绝，不透露旧内容。证据撤销、通话关联或转写变化时，旧版本的上下文和草稿失效。客户端用 `conversationId`、`contextVersion`、`requestId` 和 `generation` 核对响应，收到 `invalidatedReason` 时停止使用失效内容。

| 同一身份下的 `requestId` | 处理 |
|---|---|
| 同键同内容，已完成且结果仍有效 | 重放复核后的结果，不重复调用模型或扣费 |
| 同键同内容，仍在执行 | HTTP 409 `COACH_REQUEST_IN_PROGRESS` |
| 同键不同内容 | HTTP 409 `IDEMPOTENCY_KEY_REUSED` |

### 客户军师 SSE 事件

响应头含 `Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-store`、`X-Accel-Buffering: no`。每个事件由一行 `event`、一行 JSON `data` 和一个空行组成。每 15 秒发送注释心跳 `: heartbeat`，客户端忽略注释。HTTP 分块和 UTF-8 字符、SSE 事件之间均无边界对应关系。

| 顺序 | event | data 和消费方式 |
| --- | --- | --- |
| 1 | `meta` | 保留 `{customerId, knowledge:[{ref,title,url}], evidenceCoverage, knowledgeStatus, missingCalls?}`，增加 `{conversationId, contextVersion, requestId, generation, invalidatedReason?}`。引用 URL 保留原段落锚点 |
| 2 | `section` | `{"name":"diagnosis"}`，开始诊断 |
| 3 | `delta` | `{"text":"…"}`，按收到顺序追加到诊断 |
| 4 | `section` | `{"name":"approach"}`，开始跟进做法 |
| 5 | `delta` | `{"text":"…"}`，按收到顺序追加到做法 |
| 6 | `drafts` | `{items:[{id,text,refs,priceVerification}]}`，一次发出 2–3 条完整草稿。本次响应内的 ID 为 `D1` 起的顺序编号。`priceVerification` 为 `{priceUnverified, citations}`：金额在引用的知识原文里出现过才保留，否则替换为 `［待核价］` 并标 `priceUnverified: true`，这类草稿不能一键复制或直接发送 |
| 7 | `done` | `{}`，成功结束 |
| 异常终点 | `error` | `{code,message}`，随后关闭流。已断开的连接可能收不到该事件 |

诊断和做法的 `delta` 由服务端按句核对金额后再发出，跨分块的未核实金额也会替换为 `［待核价］`。核价使用命中段落的正文、产品归属、标题路径与版本。混合数字按完整金额识别，粉丝、人数和课时等数量不能作为报价依据。存在明确产品时须匹配产品，归属冲突或不明的金额不能放行。草稿只核对自身引用，任一金额未通过则遮住该条全部金额。

每段至少一条非空内容。草稿正文每条最多 500 个 Unicode 码点，检查电话、微信、邮箱、链接等联系方式。任何一条不合格会使整组草稿失效。每条 `refs` 是本次 `meta.knowledge` 中已使用的编号数组，可为空。

通话按销售确认的聊天位置放入上下文，最近 30 条之外另外选取至多 3 次较早的通话及前后各 2 条消息。已关联录音不再作为独立的最近录音重复提供。语音摘录保留说话人，销售速记、未知说话人和缺失内容都不能作为客户原话。缺少通话原话时，SSE 的 `meta.missingCalls` 提示本次参考范围内的缺口数。修改关联或转写后，旧草稿随材料版本变化失效。

模型上下文包括客户卡投影、按对话位置排列的最近 30 条记录、已确认截图文字、粘贴文本、问题和匹配段落。接入空间快照后 K 编号按本轮实际返回的段落顺序分配，不局限于五条。知识状态为 `matched / partial / no-match / unconfigured / failed`。读取失败仍可生成通用建议，不能凭空提供业务事实。evidenceCoverage 与客户卡一致，另行粘贴或选择截图不会改变这一字段。

## 无客户通用知识问答（V3.1）

`POST /sales/m-api/coach/general` 声明 `sales_wecom` 鉴权，使用 Bearer 和 `Content-Type: application/json`，成功返回 HTTP 200 和独立的 UTF-8 `text/event-stream`。请求体上限 64 KiB，仅允许 `{question, conversationId?, requestId}`。问题和本轮请求编号必填，追问可带通用问答自己的会话编号。任何额外字段均返回 400 `INVALID_ARGUMENT`，包括客户标识、批次、录音、粘贴内容及 `generation`。

通用模式只使用通用会话和知识库，不读取客户上下文，不返回客户 `drafts`，不提供客户写入动作。只有用户主动选择通用问答时才进入该模式。客户军师返回 409 `CONTACT_RESTRICTED` 后不得自动切换。

| 顺序 | event | data 和消费方式 |
|---|---|---|
| 1 | `meta` | `{mode: "general", conversationId, contextVersion, requestId, knowledge, knowledgeStatus}` |
| 2 | `delta` | `{text}`，按到达顺序追加回答片段 |
| 3 | `answer` | `{text, refs, priceVerification}`，完整答案、引用及核价结果 |
| 4 | `done` | `{}`，成功结束 |
| 异常终点 | `error` | `{code, message}`，随后关闭流 |

增量和最终答案都按知识库引用核价。未核实的金额替换为 `［待核价］`。客户端按 `answer` 展示完整答案，不把它再次追加到 `delta` 后。

## 原两个入口的配置、隐私与断流

- 沿用 `mobileAi.enabled`（默认 false）和 `mobileAi.dailyLimit`（默认每人 30 次），按员工和上海业务日计数。获得名额后，取消、模型失败和超时均已计次。幂等重放不再扣减，朋友圈退役后不消耗名额。
- 使用工作台的 DeepSeek 密钥、模型配置、沙箱模型开关、全局模型限额和熔断状态。每次生成只发起一个上游请求。知识读取与整段模型生成共用 **60 秒**预算，客户军师从批次校验开始计时。数据准备和网络等待均在写事务之外。
- 客户流通过登记的员工、token 哈希、绑定和客户定位。客户端断开、取消读取、会话到期、登出、撤权、解绑或超时会取消上游请求。客户负责人变化或 `wecom.removed` 变为 `true` 时，在最外层事务提交成功后中止该客户的流。回滚会丢弃回调。
- 每次发送分段或增量、交付草稿或答案前重新核验会话。客户军师还要按最新负责人复核权限。进程内的提交后通知可以主动取消正在等待的流，其他进程的变更在下一次复核时生效。
- 粘贴文本、截图文字和模型输出不得写入请求日志。客户军师请求日志字段为 `customerId, charCount, elapsedMs, code`。字数统计问题、粘贴及已取到的截图文字。模型调用统计沿用既有配额回执。

## 错误处理

首个事件之前的拒绝为 HTTP JSON `{error,code}` 并带 `Cache-Control: no-store`。已经收到 HTTP 200 后按 SSE 的 `error` 或 `done` 判定结果；提前 EOF 也应视为未完成。

| HTTP / 阶段 | 错误码 | 含义 |
| --- | --- | --- |
| 400 / 405 / 413 | `INVALID_ARGUMENT / METHOD_NOT_ALLOWED / BODY_TOO_LARGE` | 字段、JSON 类型或长度无效，方法错误，或字节数超限 |
| 401 / 403 | 手机会话核验原码、`MOBILE_SCOPE_FORBIDDEN` | 无有效会话、已撤权，或使用老板飞书会话 |
| 404 | `CUSTOMER_NOT_FOUND` | 找不到可读的该主体客户 |
| 409 | `BATCH_NOT_CONFIRMED / SANDBOX_BLOCKED` | 批次未经确认或沙箱禁止模型调用 |
| 429 / 503 | `AI_QUOTA_EXCEEDED / AI_DISABLED` | 人均日额度耗尽或手机 AI 关闭 |
| 429 / 503 | `MODEL_LIMIT / MODEL_PAUSED` | 全局模型额度或暂停状态拒绝调用 |
| 502 或流内 | `AI_UPSTREAM_ERROR` | 模型通道不可用 |
| 499 或流内 | `CLIENT_DISCONNECTED` | 客户端在准备或输出期间已断开 |
| 504 或流内 | `AI_TIMEOUT` | 总时限到期 |
| 流内 | `AI_OUTPUT_INVALID` | 输出截断、分段错误、草稿数量、内容、长度或引用校验失败 |
| 撤销或断开 | `CLIENT_DISCONNECTED / CUSTOMER_ACCESS_REVOKED` 或手机撤销原码 | 常见手机码有 `MOBILE_LOGOUT / MOBILE_BINDING_REVOKED / MOBILE_ACCESS_REVOKED / MOBILE_SALES_REVOKED / MOBILE_SESSION_EXPIRED`。连接尚可写时发送终止原因 |

## 网关与核心服务对接

对话式 POST 与下述两个旧 POST 共用 64 KiB 字节上限、75 秒网关时限、原样 SSE 和取消透传。Caddy 的 gzip、zstd 排除路径同样包含 `/sales/m-api/coach/chat`。三个新 GET 按声明的方法和路径转发 Bearer，响应禁止缓存。

Harness 代理会对所有 `/sales/m-api/` 路径传递客户端取消信号。非 manager 请求的手机 Bearer 必须以 `dsh_m_` 开头，后接 43 个 ASCII 字母、数字、下划线或短横线。`Bearer` 大小写不限，token 原样转发。

1. 两个 POST 入口都须在 `contracts.mjs`、`core/routes.mjs`、`core/index.mjs` 和 `sales-team-gateway.mjs` 中对齐。网关转发 Bearer、JSON 类型和请求体。网关与 core 均按实际字节限制在 64 KiB，超出返回 413，无 Content-Length 时也要累计实际字节。
2. 原样转发前置 HTTP 状态和错误 JSON。对于 SSE，立即发送响应头并逐块透传正文，关闭代理缓冲及缓存，保留注释心跳和空行。`deploy/linux/caddy/Caddyfile` 须对 `/sales/m-api/sidebar/coach` 和 `/sales/m-api/coach/general` 同时排除 gzip 和 zstd 压缩。
3. 将客户端断开和取消读取传给 core 的 Request.signal 或上游 HTTP 连接。两个入口均使用 75 秒 SSE 网关时限，覆盖完整 60 秒预算，空闲时限要长于 15 秒心跳间隔。不要自动重放 POST。
