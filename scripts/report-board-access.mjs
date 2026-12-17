import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { configuredOfficeRoles, pluginRolesFor } from '../sales-inbox/plugins-registry.mjs';

// Snapshot of the former fallback, kept out of the live authorization path.
function previousAccess(roles, configured) {
  if (Object.hasOwn(configured, 'boss')) return ['boss', 'hr'].includes(configured.boss);
  // The former office plugin checked the underlying employee roles before sales overrides.
  if (!roles.some(role => ['boss', 'hr_admin', 'super_admin', 'admin', 'owner', 'manager'].includes(role))) return false;
  if (Object.hasOwn(configured, 'sales')) {
    roles = roles.filter(role => !['super_admin', 'admin', 'owner', 'manager', 'sales', 'sales_manager', 'sales_rep'].includes(role));
    if (['admin', 'manager', 'sales'].includes(configured.sales)) roles.push(configured.sales);
  }
  return roles.some(role => ['boss', 'hr_admin', 'admin', 'owner', 'manager'].includes(role));
}

export function reportBoardAccess(database, configPath) {
  const config = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
  const office = config.office ?? config;
  // Avoid creating sidecars for a checkpointed database. Never ignore an existing WAL.
  const wal = existsSync(database + '-wal');
  if (wal && !existsSync(database + '-shm')) throw new Error('Incomplete WAL snapshot');
  const location = wal || existsSync(database + '-journal') ? database : new URL('?immutable=1', pathToFileURL(database));
  const db = new DatabaseSync(location, { readOnly: true });
  try {
    const people = db.prepare(`SELECT p.id,p.name,p.status,p.role,p.feishu_tenant,p.feishu_user_id,a.roles
      FROM people p LEFT JOIN people_access a ON a.person_id=p.id
      WHERE p.status='active' AND p.placeholder=0 AND p.roster_dismissed=0 ORDER BY p.id`).all();
    return people.map(person => {
      const roles = person.roles == null ? [person.role] : JSON.parse(person.roles);
      const configured = configuredOfficeRoles(person, office);
      const boardRole = pluginRolesFor(person, roles, office).boss ?? null;
      return { personId: person.id, name: person.name, roles, boardRole,
        explicit: ['boss', 'hr'].includes(configured.boss),
        oldAccess: previousAccess(roles, configured), newAccess: Boolean(boardRole) };
    });
  } finally { db.close(); }
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true,
      options: { db: { type: 'string' }, office: { type: 'string' } } });
    const database = values.db ?? positionals[0], office = values.office ?? positionals[1];
    if (!database || !office) throw new Error('Missing path');
    console.log(JSON.stringify(reportBoardAccess(database, office), null, 2));
  } catch {
    console.error('请检查只读数据库快照和办公配置。用法为 node scripts/report-board-access.mjs --db workbench.sqlite --office office.json');
    process.exitCode = 1;
  }
}
