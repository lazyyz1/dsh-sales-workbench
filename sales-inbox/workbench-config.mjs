import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { connect, databaseName, immediate } from './store/schema.mjs';
import { readLegacyJson } from './store/layout.mjs';
import { projectionValue } from './store/projection.mjs';

export const masterKeyFile = '.workbench-master-key';
const migration = 'legacy-config-v1';
const settings = {
  feishu: {
    appId: 'DSH_SALES_FEISHU_APP_ID', appSecret: 'DSH_SALES_FEISHU_APP_SECRET', mode: 'DSH_SALES_FEISHU_MODE',
    base: 'DSH_SALES_FEISHU_BASE_TOKEN', baseUrl: 'DSH_SALES_FEISHU_BASE_URL', leadsTable: 'DSH_SALES_FEISHU_LEADS_TABLE',
    wecomTable: 'DSH_SALES_FEISHU_WECOM_REPORT_TABLE', masterTable: 'DSH_SALES_FEISHU_MASTER_TABLE',
    dailyTable: 'DSH_SALES_FEISHU_DAILY_TABLE', focusTable: 'DSH_SALES_FEISHU_FOCUS_TABLE',
    dailyBase: 'DSH_SALES_FEISHU_DAILY_BASE', dailyUrl: 'DSH_SALES_FEISHU_DAILY_URL',
    wikiUrl: 'DSH_SALES_FEISHU_WIKI_URL', wikiSpace: 'DSH_SALES_FEISHU_WIKI_SPACE',
    product: 'DSH_SALES_FEISHU_PRODUCT_NODE', principles: 'DSH_SALES_FEISHU_PRINCIPLES_NODE', industry: 'DSH_SALES_FEISHU_INDUSTRY_NODE',
    cli: 'DSH_SALES_LARK_CLI_JS',
  },
  model: { apiKey: 'DEEPSEEK_API_KEY', model: 'SALES_PROFILE_MODEL' },
  sandbox: { enabled: 'DSH_SALES_SANDBOX', allowReads: 'DSH_SALES_SANDBOX_ALLOW_READS', allowModel: 'DSH_SALES_SANDBOX_ALLOW_MODEL' },
};
export const readOptionalConfig = (folder, file, fallback = {}) => {
  const path = join(folder, file);
  return existsSync(path) ? readLegacyJson(path) : fallback;
};

function protect(bytes, decrypt = false) {
  const verb = decrypt ? 'Unprotect' : 'Protect';
  return Buffer.from(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::ReadLine()); " +
    "[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::" + verb +
    "($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))"],
  { input: bytes.toString('base64') + '\n', windowsHide: true, timeout: 8000, stdio: ['pipe', 'pipe', 'ignore'] }).toString(), 'base64');
}

function masterKey(folder, env, create, platform = process.platform) {
  if (env.DSH_SALES_CONFIG_KEY) {
    const raw = env.DSH_SALES_CONFIG_KEY;
    if (!/^[a-f0-9]{64}$/i.test(raw)) throw new Error('DSH_SALES_CONFIG_KEY 须为 64 位十六进制');
    return Buffer.from(raw, 'hex');
  }
  const path = join(folder, masterKeyFile);
  const windows = platform === 'win32';
  if (!existsSync(path) && create) {
    const key = randomBytes(32);
    try {
      writeFileSync(path, windows ? protect(key) : key, { flag: 'wx', mode: 0o600, flush: true });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || (!windows && (stat.mode & 0o077))) throw new Error('工作台主密钥文件须为私有普通文件');
  const bytes = readFileSync(path);
  const key = windows ? protect(bytes, true) : bytes;
  if (key.length !== 32) throw new Error('工作台主密钥长度不正确');
  return key;
}

function schema(db) {
  db.exec('CREATE TABLE IF NOT EXISTS workbench_config (section TEXT PRIMARY KEY, payload TEXT NOT NULL)');
}

function encrypt(section, value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(section));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(part => part.toString('base64')).join('.');
}

function decrypt(section, payload, key) {
  const [iv, tag, ciphertext] = payload.split('.').map(part => Buffer.from(part, 'base64'));
  const cipher = createDecipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(section));
  cipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([cipher.update(ciphertext), cipher.final()]));
}

function validateKey(folder, key) {
  if (key.length !== 32) throw new Error('主密钥须为 32 字节');
  const db = connect(join(folder, databaseName), true);
  try {
    for (const row of db.prepare('SELECT section, payload FROM workbench_config').iterate()) decrypt(row.section, row.payload, key);
  } finally { db.close(); }
}

export function checkWorkbenchKey(folder, { env = process.env } = {}) {
  const file = join(folder, databaseName);
  if (!existsSync(file)) return;
  const db = connect(file, true);
  let configured;
  try {
    configured = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'workbench_config'").get() &&
      db.prepare('SELECT 1 FROM workbench_config LIMIT 1').get();
  } finally { db.close(); }
  if (!configured) return;
  const key = masterKey(folder, env, false);
  try { validateKey(folder, key); } finally { key.fill(0); }
}

export function exportWorkbenchKey(folder, output, { env = process.env } = {}) {
  const key = masterKey(folder, env, false);
  try {
    validateKey(folder, key);
    writeFileSync(output, key, { flag: 'wx', mode: 0o600, flush: true });
  } finally { key.fill(0); }
}

function privateKeyBytes(input) {
  const stat = lstatSync(input);
  if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077))) {
    throw new Error('导入密钥须为私有普通文件');
  }
  return readFileSync(input);
}

export function reEncryptWorkbenchConfig(folder, { input, env = process.env } = {}) {
  const raw = env.DSH_SALES_CONFIG_KEY;
  if (!/^[a-f0-9]{64}$/i.test(raw || '')) throw new Error('请提供新的 64 位十六进制 DSH_SALES_CONFIG_KEY');
  const next = Buffer.from(raw, 'hex');
  let previous;
  let db;
  try {
    const oldEnv = { ...env, DSH_SALES_CONFIG_KEY: env.DSH_SALES_OLD_CONFIG_KEY };
    previous = input ? privateKeyBytes(input) : masterKey(folder, oldEnv, false);
    if (previous.length !== 32 || next.equals(previous)) throw new Error('请使用有效的旧密钥和不同的新密钥');
    const file = join(folder, databaseName);
    if (!lstatSync(file).isFile()) throw new Error('工作台数据库须为普通文件');
    db = connect(file);
    return immediate(db, () => {
      const rows = db.prepare('SELECT section, payload FROM workbench_config ORDER BY section').all();
      if (!rows.length) throw new Error('工作台尚无可轮换的配置');
      const update = db.prepare('UPDATE workbench_config SET payload = ? WHERE section = ?');
      for (const { section, payload } of rows) update.run(encrypt(section, decrypt(section, payload, previous), next), section);
      return rows.length;
    });
  } finally {
    db?.close();
    previous?.fill(0);
    next.fill(0);
  }
}

export function resealWorkbenchKey(folder, { input, env = process.env } = {}) {
  const key = input ? privateKeyBytes(input) : masterKey(folder, env, false);
  try {
    validateKey(folder, key);
    writeFileSync(join(folder, masterKeyFile), process.platform === 'win32' ? protect(key) : key,
      { flag: 'wx', mode: 0o600, flush: true });
  } finally { key.fill(0); }
}

export function readLegacyDeployment(source) {
  const path = ['', 'sales-inbox'].map(sub => join(source, sub, 'deployment-overrides.local.mjs')).find(existsSync);
  if (!path) return {};
  if (!lstatSync(path).isFile()) throw new Error('部署覆盖配置须为普通文件');
  const input = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  if (!/\bexport\s+const\s+deployment\s*=/.test(input)) throw new Error('部署覆盖文件须声明 deployment 对象');
  const code = input.replace(/\bexport\s+const\s+deployment\s*=/, 'const deployment =') + '\nJSON.stringify(deployment);';
  const value = JSON.parse(runInNewContext(code, Object.create(null), {
    timeout: 300, contextCodeGeneration: { strings: false, wasm: false },
  }));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('部署覆盖配置格式有误');
  return value;
}

export function readLegacyConfig({ folder, workerHome = folder, oauth, env = {}, deployment = {}, sandbox = {}, modelKey }) {
  const aliases = {
    baseToken: 'base', baseUrl: 'baseUrl', leadsTable: 'leadsTable', wecomReportTable: 'wecomTable',
    masterTable: 'masterTable', dailyTable: 'dailyTable', focusTable: 'focusTable', wikiSpace: 'wikiSpace', wikiSpaceId: 'wikiSpace',
    wikiUrl: 'wikiUrl', productToken: 'product', principlesToken: 'principles', productNode: 'product', principlesNode: 'principles',
  };
  const feishu = { ...deployment.feishu };
  for (const [key, field] of Object.entries(aliases)) {
    if (typeof deployment[key] === 'string') feishu[field] = deployment[key];
  }
  for (const [field, variable] of Object.entries(settings.feishu)) {
    const value = env[variable] ?? deployment.env?.[variable] ?? deployment[variable];
    if (value !== undefined) feishu[field] = value;
  }
  const worker = readOptionalConfig(workerHome, 'wecom-sync.config.json');
  const login = readOptionalConfig(folder, 'sales-wecom-login.json',
    readOptionalConfig(folder, 'sales-wecom-login.json.migrated', null));
  return {
    feishu, worker, login, oauth: oauth ?? null,
    company: readOptionalConfig(folder, 'sales-feishu-company.json', null),
    gateway: readOptionalConfig(folder, 'sales-team-access.json', null),
    dossier: readOptionalConfig(folder, 'customer-dossier-target.json',
      readOptionalConfig(folder, 'customer-dossier-target.json.migrated', null)),
    model: { ...(modelKey && { apiKey: modelKey }), ...Object.fromEntries(Object.entries(settings.model)
      .filter(([, key]) => env[key] !== undefined).map(([field, key]) => [field, env[key]])) },
    sandbox: { ...worker.sandbox, ...sandbox },
  };
}

export function createWorkbenchConfig(folder, { env = process.env, legacy, readOnly = false, storage, platform, deployment = {}, onChange } = {}) {
  const file = join(folder, databaseName);
  let key;
  const cache = new Map();
  const keyFor = create => key ??= masterKey(folder, env, create, platform);
  function put(db, section, value) {
    db.prepare('INSERT OR REPLACE INTO workbench_config VALUES (?, ?)').run(section, encrypt(section, value, keyFor(true)));
  }
  function withDb(write, fn) {
    if (storage) return write ? storage.transaction(() => storage.read(fn)) : storage.read(fn);
    const db = connect(file, !write);
    try { return write ? immediate(db, () => fn(db)) : fn(db); }
    finally { db.close(); }
  }
  if (!readOnly) {
    mkdirSync(folder, { recursive: true });
    withDb(true, db => {
      schema(db);
      if (!db.prepare('SELECT 1 FROM workbench_config WHERE section = ?').get(migration) && legacy) {
        for (const [section, value] of Object.entries(legacy())) put(db, section, value);
        put(db, migration, true);
      }
    });
  }
  function stored(section) {
    return projectionValue([stored, section], () => readStored(section));
  }
  function readStored(section) {
    if (!storage?.sqlite && !existsSync(file)) return legacy?.()[section];
    return withDb(false, db => {
      if (readOnly && !db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'workbench_config'").get()) return legacy?.()[section];
      const row = db.prepare('SELECT payload FROM workbench_config WHERE section = ?').get(section);
      if (row) {
        const previous = cache.get(section);
        const value = previous?.payload === row.payload ? previous.value : decrypt(section, row.payload, keyFor(false));
        cache.set(section, { payload: row.payload, value });
        return structuredClone(value);
      }
      cache.delete(section);
      if (readOnly && !db.prepare('SELECT 1 FROM workbench_config WHERE section = ?').get(migration)) return legacy?.()[section];
    });
  }
  function get(section) {
    const overrides = Object.entries(settings[section] || {}).filter(([, variable]) => env[variable] !== undefined);
    const value = Object.hasOwn(deployment, section) ? structuredClone(deployment[section]) : stored(section);
    if (!overrides.length) return value;
    return { ...value, ...Object.fromEntries(overrides.map(([field, variable]) =>
      [field, section === 'sandbox' ? env[variable] === '1' : env[variable]])) };
  }
  function setMany(values) {
    if (readOnly) throw new Error('当前工作台配置只读');
    withDb(true, db => {
      assertBrowserWrite();
      for (const [section, value] of Object.entries(values)) put(db, section, value);
    });
    for (const section of Object.keys(values)) cache.delete(section);
    onChange?.(Object.keys(values));
  }
  const vars = new Map(Object.entries(settings).flatMap(([section, fields]) =>
    Object.entries(fields).map(([field, variable]) => [variable, [section, field]])));
  const effectiveEnv = new Proxy(env, {
    get(target, variable) {
      if (target[variable] !== undefined) return target[variable];
      const entry = vars.get(variable);
      return entry ? stored(entry[0])?.[entry[1]] : undefined;
    },
  });
  const recordingSigningKey = () => createHmac('sha256', keyFor(false)).update('sales-mobile-recording-url-v1').digest();
  const screenshotSigningKey = () => createHmac('sha256', keyFor(false)).update('sales-mobile-screenshot-url-v1').digest();
  return { get, stored, setMany, deploymentManaged: section => Object.hasOwn(deployment, section),
    recordingSigningKey, screenshotSigningKey, env: effectiveEnv, clear() { cache.clear(); key?.fill(0); key = undefined; } };
}
import { assertBrowserWrite } from './core/authorization.mjs';
