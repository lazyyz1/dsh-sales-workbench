/** Field registry for the employee profile and the existing 64-column workbook. */
export const employeeStatuses = ["待入职", "试用期", "在职", "待离职", "离职", "取消入职"]
export const employmentTypes = ["正式", "全职", "兼职", "实习", "外包", "劳务", "顾问", "承包商", "其他"]
export const sensitiveFields = new Set(["mobile", "personal_email", "birth_date", "nationality", "ethnicity", "hukou_type", "hukou_place", "native_place", "home_address", "political_status", "marital_status", "social_account", "fund_account", "source_user_id", "bank_name", "bank_holder", "bank_number", "identity_type", "identity_number", "identity_end", "emergency_name", "emergency_relation", "emergency_phone"])
export const profileFields = new Set(['name', 'number', 'department', 'job', 'status', 'hire_date', 'last_day',
  'employment_type', 'manager', 'email', 'work_location'])
export const feishuDetailFields = new Set(['mobile'])
export const detailGroups = [
  { key: "personal", label: "个人与联系信息", fields: [
    {"key": "english_name", "label": "姓名（英文）", "input": "text", "max_length": 240},
    {"key": "alias", "label": "别名", "input": "text", "max_length": 240},
    {"key": "gender", "label": "性别", "input": "select", "max_length": 240, "options": ["男", "女", "保密", "其他"]},
    {"key": "mobile", "label": "手机号码", "input": "tel", "max_length": 240},
    {"key": "personal_email", "label": "个人邮箱", "input": "email", "max_length": 240},
    {"key": "birth_date", "label": "出生日期", "input": "date", "max_length": 240},
  ] },
  { key: "work", label: "任职补充信息", fields: [
    {"key": "job_level", "label": "职级", "input": "text", "max_length": 240},
    {"key": "job_family", "label": "序列", "input": "text", "max_length": 240},
    {"key": "dotted_manager", "label": "虚线上级", "input": "text", "max_length": 240},
    {"key": "extension", "label": "分机号", "input": "text", "max_length": 240},
    {"key": "work_country", "label": "工作国家 / 地区", "input": "text", "max_length": 240},
    {"key": "workplace_seat", "label": "工位", "input": "text", "max_length": 240},
    {"key": "company", "label": "公司", "input": "text", "max_length": 240},
    {"key": "remarks", "label": "备注", "input": "textarea", "max_length": 1000},
  ] },
  { key: "onboarding", label: "入职与转正", fields: [
    {"key": "first_work_date", "label": "首次参加工作日期", "input": "date", "max_length": 240},
    {"key": "probation_months", "label": "试用期（月）", "input": "number", "max_length": 240},
    {"key": "conversion_date", "label": "转正日期", "input": "date", "max_length": 240},
    {"key": "conversion_status", "label": "转正状态", "input": "select", "max_length": 240, "options": ["无需转正", "待转正", "已转正"]},
  ] },
  { key: "education", label: "学历", fields: [
    {"key": "education_level", "label": "最高学历", "input": "select", "max_length": 240, "options": ["小学", "初中", "高中", "职业高级中学", "中等专业学校", "大专", "本科", "硕士", "博士"]},
    {"key": "school", "label": "最高学历学校", "input": "text", "max_length": 240},
    {"key": "education_start", "label": "最高学历开始日期", "input": "date", "max_length": 240},
    {"key": "education_end", "label": "最高学历结束日期", "input": "date", "max_length": 240},
    {"key": "major", "label": "最高学历专业", "input": "text", "max_length": 240},
    {"key": "degree", "label": "最高学位", "input": "select", "max_length": 240, "options": ["学士", "硕士", "博士", "其他"]},
  ] },
  { key: "emergency", label: "紧急联系人", fields: [
    {"key": "emergency_name", "label": "主要紧急联系人姓名", "input": "text", "max_length": 240},
    {"key": "emergency_relation", "label": "主要紧急联系人关系", "input": "select", "max_length": 240, "options": ["父母", "配偶", "子女", "兄弟姐妹", "朋友", "其他"]},
    {"key": "emergency_phone", "label": "主要紧急联系人电话", "input": "tel", "max_length": 240},
  ] },
  { key: "contract", label: "合同摘要", fields: [
    {"key": "contract_company", "label": "最新合同公司", "input": "text", "max_length": 240},
    {"key": "contract_type", "label": "最新合同类型", "input": "select", "max_length": 240, "options": ["固定期限劳动合同", "无固定期限劳动合同", "实习协议", "外包协议", "劳务派遣合同", "返聘协议", "其他"]},
    {"key": "contract_start", "label": "最新合同开始日期", "input": "date", "max_length": 240},
    {"key": "contract_end", "label": "最新合同到期日期", "input": "date", "max_length": 240},
    {"key": "contract_sign_count", "label": "劳动合同签订次数", "input": "number", "max_length": 240},
  ] },
  { key: "identity", label: "身份与居住信息", fields: [
    {"key": "nationality", "label": "国籍（地区）", "input": "text", "max_length": 240},
    {"key": "ethnicity", "label": "民族", "input": "text", "max_length": 240},
    {"key": "hukou_type", "label": "户口类型", "input": "text", "max_length": 240},
    {"key": "hukou_place", "label": "户口所在地", "input": "text", "max_length": 240},
    {"key": "native_place", "label": "籍贯", "input": "text", "max_length": 240},
    {"key": "home_address", "label": "现居住地址", "input": "text", "max_length": 240},
    {"key": "political_status", "label": "政治面貌", "input": "text", "max_length": 240},
    {"key": "marital_status", "label": "婚姻状况", "input": "text", "max_length": 240},
    {"key": "identity_type", "label": "证件类型", "input": "text", "max_length": 240},
    {"key": "identity_number", "label": "证件号", "input": "text", "max_length": 240},
    {"key": "identity_end", "label": "有效期至", "input": "text", "max_length": 240},
  ] },
  { key: "accounts", label: "证件与账户补充", fields: [
    {"key": "social_account", "label": "社保账号", "input": "text", "max_length": 240},
    {"key": "fund_account", "label": "公积金账号", "input": "text", "max_length": 240},
    {"key": "bank_name", "label": "开户行", "input": "text", "max_length": 240},
    {"key": "bank_holder", "label": "开户人姓名", "input": "text", "max_length": 240},
    {"key": "bank_number", "label": "银行卡号", "input": "text", "max_length": 240},
    {"key": "source_user_id", "label": "用户 ID", "input": "text", "max_length": 240},
  ] },
  { key: "experience", label: "前工作经历", fields: [
    {"key": "previous_company", "label": "前工作公司", "input": "text", "max_length": 240},
    {"key": "previous_department", "label": "前工作部门", "input": "text", "max_length": 240},
    {"key": "previous_job", "label": "前工作职位", "input": "text", "max_length": 240},
    {"key": "previous_start", "label": "前工作开始日期", "input": "date", "max_length": 240},
    {"key": "previous_end", "label": "前工作结束日期", "input": "date", "max_length": 240},
    {"key": "previous_description", "label": "前工作描述", "input": "textarea", "max_length": 1000},
  ] },
]
export const detailFields = new Map(detailGroups.flatMap(group => group.fields.map(field => [field.key, field])))
export const rosterColumns = [
  ["姓名（中文）", "name"], ["姓名（英文）", "english_name"], ["别名", "alias"], ["性别", "gender"],
  ["手机号码", "mobile"], ["个人邮箱", "personal_email"], ["出生日期", "birth_date"], ["国籍（地区）", "nationality"],
  ["民族", "ethnicity"], ["户口类型", "hukou_type"], ["户口所在地", "hukou_place"], ["籍贯", "native_place"],
  ["现居住地址", "home_address"], ["政治面貌", "political_status"], ["婚姻状况", "marital_status"], ["首次参加工作日期", "first_work_date"],
  ["社保账号", "social_account"], ["公积金账号", "fund_account"], ["工号", "number"], ["工作邮箱", "email"],
  ["职务", "job"], ["职级", "job_level"], ["序列", "job_family"], ["部门 (全路径)", "department"],
  ["直属上级", "manager"], ["虚线上级", "dotted_manager"], ["人员类型", "employment_type"], ["分机号", "extension"],
  ["国家 / 地区", "work_country"], ["工作地点", "work_location"], ["工位", "workplace_seat"], ["入职日期", "hire_date"],
  ["试用期（月）", "probation_months"], ["转正日期", "conversion_date"], ["转正状态", "conversion_status"], ["公司", "company"],
  ["用户 ID", "source_user_id"], ["备注", "remarks"], ["开户行", "bank_name"], ["开户人姓名", "bank_holder"],
  ["银行卡号", "bank_number"], ["证件类型", "identity_type"], ["证件号", "identity_number"], ["有效期至", "identity_end"],
  ["最高学历", "education_level"], ["最高学历学校", "school"], ["最高学历开始日期", "education_start"], ["最高学历结束日期", "education_end"],
  ["最高学历专业", "major"], ["最高学位", "degree"], ["前工作公司", "previous_company"], ["前工作部门", "previous_department"],
  ["前工作职位", "previous_job"], ["前工作开始日期", "previous_start"], ["前工作结束日期", "previous_end"], ["前工作描述", "previous_description"],
  ["主要紧急联系人姓名", "emergency_name"], ["主要紧急联系人关系", "emergency_relation"], ["主要紧急联系人电话", "emergency_phone"], ["最新合同公司", "contract_company"],
  ["最新合同类型", "contract_type"], ["最新合同开始日期", "contract_start"], ["最新合同到期日期", "contract_end"], ["劳动合同签订次数", "contract_sign_count"],
]
export const rosterLabels = new Map(rosterColumns.map(([label, field]) => [field, label]))
