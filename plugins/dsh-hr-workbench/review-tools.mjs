/** Attach model-facing review tools to authenticated HR workspace conversations. */
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { hrSessionId } from './reviews.mjs'
import { audit, fail, ok, saveSetting, setting, transaction } from './shared.mjs'

const bindingTtl = 90_000
const validLease = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value)
const toolsRequire = () => createRequire(process.argv[1])
const importRuntime = name => import(pathToFileURL(toolsRequire().resolve(name)).href)

function scopeToolVisibility(scope, names, availability) {
  const masks = new Map()
  const update = agent => {
    const shouldMask = !availability.when({ agent })
    if (masks.has(agent) === shouldMask) return false
    if (shouldMask) {
      // 新版若已执行 when，或会话已有更严格的限制，就没有需要隐藏的工具。
      if (!agent.ctx.tools.schemas(agent).some(tool => names.includes(tool.name))) return false
      masks.set(agent, agent.ctx.tools.restrict({ deny: names }))
    } else {
      masks.get(agent)()
      masks.delete(agent)
    }
    return true
  }
  const created = scope.on('agent/created', ({ agent }) => { update(agent) })
  const assemble = scope.on('system-prompt/assemble', (_assembly, context, next) => {
    const agent = context.agent
    // 0.2.1 的 register 忽略 when。绑定可能在同一会话内变化；只在掩码
    // 切换时重新组装，让原生工具列表和 run_code 的 SDK 说明同时更新。
    if (agent && update(agent)) return scope.systemPrompt.assemble(context)
    return next()
  }, { prepend: true })
  const disposed = scope.on('agent/disposed', ({ agent }) => { masks.delete(agent) })
  return () => {
    created()
    assemble()
    disposed()
    for (const release of masks.values()) release()
    masks.clear()
  }
}

export function createReviewTools(ctx, db, reviews, path, features = {}) {
  let ready = false
  let sessions
  let workspaceReady
  const links = new Map(), turns = new Map()
  if (!path) return { ready: false, workspaceIdentity: () => undefined, bind: () => fail(503, '尚未配置人事 AI 会话目录') }
  if (!isAbsolute(path)) throw new Error('请提供人事 AI 工作目录的绝对路径')
  const directory = realpathSync(path)
  ctx.inject(['workspaceRegistry'], scope => {
    scope.effect(() => {
      const pending = scope.workspaceRegistry.create(directory, '人事 AI').then(workspace => workspace.id, error => {
        console.error('[hr-workbench-native] workspace registration failed', error.code ?? error.name)
      })
      workspaceReady = pending
      return () => { if (workspaceReady === pending) workspaceReady = undefined }
    }, 'hr-workbench: register the configured workspace')
  })
  const fromWorkspace = session => {
    const cwd = session?.header?.cwd
    if (!cwd) return false
    try { return relative(directory, realpathSync(cwd)) === '' }
    catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  }
  const getBinding = (id, session) => {
    const binding = links.get(id)
    if (!binding || binding.expiresAt <= Date.now() || binding.peer.signal?.aborted || binding.session !== session) return null
    return binding
  }
  const bindingIdentity = binding => {
    if (!binding) return null
    const identity = binding.identity
    return identity.status === 200 && identity.identityId === binding.owner &&
      identity.actor.review_employee_imports && identity.active() ? identity : null
  }
  ctx.inject(['sessions', 'tools', 'sessionProjections', 'systemPrompt'], scope => {
    scope.effect(async () => {
      const [{ defineTool, ToolArgsError }, { HarnessError }, { z }] = await Promise.all([
        importRuntime('@deepseek-ai/dsh-tools'), importRuntime('@deepseek-ai/dsh-llm'), importRuntime('zod'),
      ])
      const refs = z.record(z.string(), z.string())
      const projection = await scope.sessionProjections.register({
        key: 'hrReview', stateVersion: 2, stateSchema: z.object({ inherited: z.number(), refs }),
        init: (_header, inherited) => ({ inherited, refs: {} }),
        apply(state, event) {
          if (event.seq < state.inherited || event.type !== 'tool/result' || event.data.message.isError) return state
          const id = event.data.meta?.hr_review
          if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return state
          const original = event.data.meta.hr_review_turn
          if (original === undefined) {
            return Object.hasOwn(state.refs, event.data.turn) ? state : { ...state, refs: { ...state.refs, [event.data.turn]: id } }
          }
          if (!Number.isInteger(original) || original < 0 || original > event.data.turn) return state
          const next = Object.fromEntries(Object.entries(state.refs).filter(([, value]) => value !== id))
          return { ...state, refs: { ...next, [original]: id, [original + ':update']: String(event.seq) } }
        },
        wire: { summary: false, viewSchema: refs, view: state => state.refs },
      })
      const listener = scope.on('agent/pre-step', async ({ agent, turn, messages }, next) => {
        const binding = getBinding(agent.id, agent.session)
        const identity = bindingIdentity(binding)
        const fromOwner = messages.length ? messages.every(({ source }) => !source?.principal &&
          (source?.kind === 'user' || source?.kind === 'retry')) : turns.get(agent.id) === turn
        if (fromOwner && identity && await identity.revalidate()) turns.set(agent.id, turn)
        else turns.delete(agent.id)
        return next()
      })
      const disposed = scope.on('agent/disposed', ({ agent }) => {
        turns.delete(agent.id)
        links.delete(agent.id)
      })
      const registrations = new Map()
      const currentIdentity = async exec => {
        exec.signal.throwIfAborted()
        const agent = exec.agent
        const binding = agent && getBinding(agent.id, agent.session)
        if (!binding || !fromWorkspace(agent.session) || !turns.has(agent.id)) {
          throw new HarnessError('请在人事 AI 工作区打开当前会话，完成自动身份校验', 'HR_AI_SESSION_UNBOUND')
        }
        const identity = bindingIdentity(binding)
        if (!identity || !await identity.revalidate()) {
          throw new HarnessError('人事登录或会话授权已失效', 'HR_AI_ACCESS_CHANGED')
        }
        return identity
      }
      const availability = { when: ({ agent }) => Boolean(agent &&
        bindingIdentity(getBinding(agent.id, agent.session)) && fromWorkspace(agent.session)) }
      const register = tool => registrations.set(tool.name, scope.tools.register(defineTool(tool), availability))
      const addDataTool = (tool, execute) => register({
        ...tool,
        output: {
          schema: { type: 'object', additionalProperties: false, properties: { data: { type: 'string', required: true } } },
          render: (_args, result) => [{ type: 'text', text: result.data }],
        },
        presentCall: () => ({ card: 'generic', title: '人事工作台' }),
        async execute(args, exec) {
          const identity = await currentIdentity(exec)
          const result = await execute(identity, args, exec)
          await currentIdentity(exec)
          if (result.status === 422) throw new ToolArgsError([result.body.detail])
          if (result.status !== 200) throw new HarnessError(result.body.detail, result.status === 403 ? 'HR_AI_ACCESS_DENIED' : 'HR_AI_QUERY_UNAVAILABLE')
          return { data: JSON.stringify(result.body) }
        },
      })
      const page = { type: 'integer', description: '从 1 开始。结果有 next_page 时可继续。' }
      const date = { type: 'string', description: '日期 YYYY-MM-DD、today 或 yesterday。' }
      const person = {
        employee_number: { type: 'string', description: '准确员工工号。' },
        employee_name: { type: 'string', description: '准确姓名，同名请用工号。' },
        feishu_id: { type: 'string', description: '已关联的飞书员工 Open ID。' },
        subject_name: { type: 'string', description: '未建档人员姓名。' },
        values: { type: 'object', additionalProperties: true, properties: {}, description: '用户明确提供的可填写字段。' },
      }
      const templateId = { type: 'string', required: true, description: '通过模板搜索获得的已发布模板 ID。' }
      if (features.query) {
        addDataTool({
          name: 'hr_query',
          description: '查询员工档案、合同原件索引、花名册、考勤、待办、备用金或飞书知识，并返回来源。',
          parameters: {
            kind: { type: 'string', required: true, enum: ['headcount', 'on_roll_list', 'synced_count', 'feishu_count', 'current_user',
              'employee', 'archived_employee', 'contract', 'attendance', 'tasks', 'cash', 'documents', 'knowledge'] },
            query: { type: 'string', description: '员工或合同填写准确姓名或工号，备用金填写账户名，文档与待办填写关键词。' },
            employee: { type: 'string', description: '查考勤和待办时可填写准确姓名或工号。' },
            feishu_id: { type: 'string', description: '员工、合同或待办可用已关联的飞书 Open ID。' },
            department: { type: 'string', description: '限制考勤部门。' },
            start: date, end: date, page,
            scope: { type: 'string', enum: ['all', 'abnormal', 'missing'], description: '考勤明细范围，默认全部。' },
            month: { type: 'string', description: '备用金流水月份 YYYY-MM、本月或上月。' },
            status: { type: 'string', enum: ['issues', 'entries'], description: '考勤异常用 issues；指定账户的备用金流水用 entries。' },
            mode: { type: 'string', enum: ['search', 'link', 'company', 'my_documents', 'my_assignments', 'tables', 'my_tables'],
              description: '飞书知识查询方式。' },
            url: { type: 'string', description: '用 link 读取的飞书原文链接。' },
          },
        }, (identity, args, exec) => features.query(identity, args, exec.signal))
        addDataTool({ name: 'hr_query_attendance', description: '查询登记考勤或分页列出异常、漏登人员。',
          parameters: { start_date: date, end_date: date, page,
            scope: { type: 'string', enum: ['all', 'abnormal', 'missing'], description: '明细范围，默认全部。' },
            employee: { type: 'string', description: '准确姓名或工号。' }, department: { type: 'string', description: '准确部门名称。' },
          } }, (identity, args, exec) => features.query(identity, { ...args, kind: 'attendance', start: args.start_date, end: args.end_date }, exec.signal))
        addDataTool({ name: 'hr_query_cash', description: '查询获权的备用金余额和历史流水。',
          parameters: { view: { type: 'string', required: true, enum: ['accounts', 'ledger'] }, page,
            account: { type: 'string', description: '流水账户准确名称，只有一个账户时可省略。' },
            month: { type: 'string', description: 'YYYY-MM、本月或上月，省略时查所有月份。' },
          } }, (identity, args, exec) => features.query(identity, { ...args, kind: 'cash', query: args.account,
            status: args.view === 'ledger' ? 'entries' : undefined }, exec.signal))
      }
      if (features.tableQuery) addDataTool({ name: 'hr_query_feishu_table', description: '读取当前账号获权的飞书多维表格或电子表格记录。',
        parameters: {
          target: { type: 'string', ...(!features.recruitmentLink && { required: true }),
            description: '工作台关联 ID、关联名称或带视图的飞书表格链接。' + (features.recruitmentLink ? '省略时使用已配置的招聘表。' : '') },
          fields: { type: 'array', items: { type: 'string' }, description: '最多八个准确字段名称或标识。' },
          keyword: { type: 'string', description: '可选关键词，招聘表按准确候选人姓名过滤。' },
          date: { type: 'string', description: '按完整业务日期 YYYY-MM-DD 过滤多维表格。' },
          date_field: { type: 'string', description: '有多个日期列时指定用于筛选的列。' },
          record: { type: 'string', description: '多维表格的稳定记录 ID。' },
          worksheet: { type: 'string', description: '仅电子表格需要工作表名称或标识。' }, page,
        } }, (identity, args, exec) => features.tableQuery(identity, args, exec.signal))
      if (features.searchTemplates) addDataTool({ name: 'hr_search_templates', description: '按名称或用途检索已发布的 Word 模板。',
        parameters: { keyword: { type: 'string', description: '模板名称或用途关键词。' },
          category: { type: 'string', description: '可选模板分类。' } } }, features.searchTemplates)
      if (features.generateWord) {
        const include_images = { type: 'boolean', description: '是否保留模板内已审核的图片。' }
        addDataTool({ name: 'hr_generate_document', description: '用已发布的模板生成一份可下载的 Word 草稿，未填字段留空。',
          parameters: { template_id: templateId, ...person, include_images } },
        (identity, args, exec) => features.generateWord(identity, exec.agent.id, turns.get(exec.agent.id), args))
        addDataTool({ name: 'hr_generate_documents', description: '用同一模板为两至十人生成可下载的 Word 草稿。',
          parameters: { template_id: templateId, include_images, people: { type: 'array', required: true,
            items: { type: 'object', additionalProperties: false, properties: person } } } },
        (identity, args, exec) => features.generateWord(identity, exec.agent.id, turns.get(exec.agent.id), args, true))
      }
      const add = (tool, kind) => {
        register({
          ...tool,
          output: {
            schema: { type: 'object', additionalProperties: false, properties: {
              id: { type: 'string', required: true }, count: { type: 'number', required: true },
            } },
            render: (_args, result) => [{ type: 'text', text: '已生成 ' + result.count + ' 条项目的审核卡，请由用户核对确认。' }],
            presentationMeta: (_args, result) => ({ hr_review: result.id }),
          },
          presentCall: () => ({ card: 'generic', title: '准备人事审核' }),
          async execute(args, exec) {
            const identity = await currentIdentity(exec)
            const agent = exec.agent
            const outcome = kind === 'contract_template' ? features.templateReview(identity, agent.id, turns.get(agent.id)) :
              kind === 'cloud' ? await reviews.proposeCloud(identity, agent.id, turns.get(agent.id), args,
              () => Boolean(getBinding(agent.id, agent.session) && !exec.signal.aborted)) :
              reviews.propose(identity, agent.id, turns.get(agent.id), kind, args)
            if (outcome.status !== 200) throw new HarnessError(outcome.body.detail,
              outcome.status === 409 ? 'HR_AI_REVIEW_CONFLICT' : outcome.status === 403 ? 'HR_AI_ACCESS_DENIED' : 'HR_AI_PROPOSAL_INVALID')
            return outcome.body
          },
        })
      }
      add({ name: 'hr_preview_change', description: '按准确名称生成待办完成审核卡。用户在工作台核对后确认。',
        parameters: { task_titles: { type: 'array', required: true, description: '一至十条未完成的手工待办的准确名称。', items: { type: 'string' } } } }, 'tasks')
      add({ name: 'hr_preview_attendance_week', description: '生成异常与漏登记的考勤核对卡，按用户明确指定的更改预填选择。',
        parameters: {
          start: { type: 'string', required: true, description: '开始日期，YYYY-MM-DD。' },
          end: { type: 'string', required: true, description: '结束日期，YYYY-MM-DD。最多覆盖 14 天。' },
          department: { type: 'string', description: '只查看该部门时填写。' },
          changes: { type: 'array', description: '仅填写用户明确提供的值。', items: {
            type: 'object', additionalProperties: false, properties: {
              employee_number: { type: 'string', required: true }, work_date: { type: 'string', required: true, description: 'YYYY-MM-DD。' },
              status: { type: 'string', required: true, enum: ['present', 'personal_leave', 'sick_leave', 'business_trip', 'rest', 'absent'] },
              late: { type: 'boolean', description: '仅 present 可标记迟到。' },
              early_leave: { type: 'boolean', description: '仅 present 可标记早退。' },
            },
          } },
        } }, 'attendance_week')
      add({ name: 'hr_prepare_document_review', description: '用已审核发布的 Word 模板生成文档审核卡。确认前可下载预览。',
        parameters: {
          template_id: { type: 'string', required: true, description: '模板库的模板 ID。' },
          employee_number: { type: 'string', description: '关联并归档至员工时填写准确工号。' },
          subject_name: { type: 'string', description: '无员工档案时使用的填写人姓名。' },
          category: { type: 'string', description: '要归档到的员工资料分类。省略时按模板分类。' },
          values: { type: 'object', additionalProperties: true, properties: {}, description: '用户明确提供的模板字段与文字值。' },
        } }, 'document')
      add({ name: 'hr_save_document', description: '为当前会话的既有 Word 草稿创建补录与归档审核卡。',
        parameters: { draft_id: { type: 'string', description: '当前会话的 Word 草稿 ID。有多份草稿时必填。' } } }, 'word_archive')
      if (features.templateReview) add({ name: 'hr_preview_contract_template',
        description: '打开旧合同转空白模板的审核卡，供有权人员选择原件、核对脱敏预览并发布。', parameters: {} }, 'contract_template')
      if (features.onboarding) add({ name: 'hr_preview_onboarding', description: '用获批入职合同模板创建人事审核卡。合同字段和材料由人事在卡片中核对与填写。',
        parameters: {
          by: { type: 'string', required: true, enum: ['number', 'feishu', 'name'], description: '新员工用工号，已有员工可用准确工号、飞书关联标识或完整姓名。' },
          identifier: { type: 'string', required: true, description: '与查找方式对应的员工标识。' },
          template_title: { type: 'string', description: '指定另一份已审核的入职合同模板时填写完整名称。' },
        } }, 'onboarding')
      if (features.cloud) add({ name: 'hr_preview_cloud_change', description: '为获批飞书多维表格生成写回审核卡，经用户确认后执行。',
        parameters: {
          target: { type: 'string', required: true, description: '工作台已关联并授权写回的来源 ID。' },
          op: { type: 'string', required: true, enum: ['add', 'edit', 'delete'] },
          record: { type: 'string', description: '修改或删除时填写当前记录 ID。' },
          fields: { type: 'object', additionalProperties: true, properties: {}, description: '新增或修改的字段 ID 或名称。修改每次一个字段，删除时省略。' },
        } }, 'cloud')
      add({ name: 'hr_preview_maintenance', description: '为用户明确指定的人事档案、资料、待办或考勤调整生成审核卡。',
        parameters: {
          operation: { type: 'string', required: true, enum: ['employee_edit', 'file_void', 'file_restore', 'task_add', 'task_edit',
            'task_complete', 'task_reopen', 'task_delete', 'attendance_add', 'attendance_edit', 'attendance_clear'] },
          target_id: { type: 'string', description: '文件操作的资料 ID，或待办的 ID。' },
          task_title: { type: 'string', description: '没有目标 ID 时定位现有待办的准确标题。' },
          employee_number: { type: 'string', description: '员工工号。' },
          field: { type: 'string', enum: ['workplace_seat', 'extension', 'job_level'], description: '仅适用于员工字段修改。' },
          value: { type: 'string', description: '员工字段的新值。' },
          reason: { type: 'string', description: '作废资料的原因。' },
          new_title: { type: 'string', description: '新增或更改的待办名称。' },
          due_date: { type: 'string', description: '待办到期日，YYYY-MM-DD。' },
          due_time: { type: 'string', description: '待办到期时间，HH:MM。' },
          work_date: { type: 'string', description: '考勤日期，YYYY-MM-DD。' },
          status: { type: 'string', enum: ['present', 'personal_leave', 'sick_leave', 'business_trip', 'rest', 'absent'] },
          late: { type: 'boolean' },
          early_leave: { type: 'boolean' },
        } }, 'maintenance')
      const releaseMasks = scopeToolVisibility(scope, [...registrations.keys()], availability)
      sessions = scope.sessions
      ready = true
      const expire = setInterval(() => {
        for (const [id, binding] of links) if (binding.expiresAt <= Date.now() || binding.peer.signal?.aborted) {
          links.delete(id)
          turns.delete(id)
        }
      }, 30_000)
      expire.unref()
      return async () => {
        ready = false
        sessions = undefined
        clearInterval(expire)
        releaseMasks()
        for (const dispose of registrations.values()) dispose()
        listener()
        disposed()
        links.clear()
        turns.clear()
        if (typeof projection === 'function') await projection()
        else await projection.dispose()
      }
    }, 'hr-workbench: model-facing review tools')
  })

  return {
    get ready() { return ready },
    workspaceIdentity: () => workspaceReady,
    bind(identity, peer, input) {
      if (!ready) return fail(503, '人事 AI 工具尚未就绪')
      if (peer?.principal?.kind !== 'owner' || peer.signal?.aborted || !identity.actor.review_employee_imports || !identity.active()) {
        return fail(403, '当前浏览器的人事账号没有使用人事 AI 的权限')
      }
      const sessionId = input.session_id
      if (!hrSessionId(sessionId) || !validLease(input.lease_id) || !['enter', 'leave'].includes(input.action)) {
        return fail(422, '人事会话校验请求无效')
      }
      if (input.action === 'leave') {
        const current = links.get(sessionId)
        if (current?.leaseId === input.lease_id && current.owner === identity.identityId && current.loginHash === identity.loginHash) {
          links.delete(sessionId)
          turns.delete(sessionId)
        }
        return { status: 204 }
      }
      const session = sessions?.get(sessionId)
      if (!fromWorkspace(session)) return fail(403, '请先打开人事工作目录中的会话')
      const key = 'native_ai_owner:' + sessionId
      const outcome = transaction(db, () => {
        const owner = setting(db, key)
        const wrong = db.prepare('SELECT 1 FROM hr_ai_reviews WHERE session_id=? AND actor_id<>? LIMIT 1').get(sessionId, identity.actor.id)
        if (wrong || owner && owner !== identity.identityId) return fail(403, '当前会话属于另一人事账号')
        if (!owner) {
          saveSetting(db, key, identity.identityId)
          audit(db, identity, 'hr.review.session', sessionId, '授权人事审核会话', {})
        }
        return null
      }, true)
      if (outcome) return outcome
      const expiresAt = Date.now() + bindingTtl
      links.set(sessionId, { session, expiresAt, identity, peer, owner: identity.identityId, loginHash: identity.loginHash, leaseId: input.lease_id })
      return ok({ expires_at: Math.floor(expiresAt / 1000) })
    },
  }
}
