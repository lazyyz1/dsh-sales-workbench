import { DatabaseSync } from 'node:sqlite';
import { statSync } from 'node:fs';
import { pauseIntake, resumeIntake, verifyPause } from '../sales-inbox/modules/intake-master/rollback.mjs';

const [mode, workbench, snapshot, token] = process.argv.slice(2);
if (!['pause','verify','resume'].includes(mode) || !workbench || (mode !== 'verify' && !snapshot) ||
    (mode === 'resume' && !token) || !statSync(workbench).isFile())
  throw Error('Usage: intake-rollback.mjs pause|verify|resume OFFLINE_WORKBENCH [M1_SNAPSHOT] [TOKEN]');
const db = new DatabaseSync(workbench, {readOnly:mode === 'verify'});
let source;
try {
  if (mode !== 'verify') source = new DatabaseSync(snapshot, {readOnly:true});
  console.log(JSON.stringify(mode === 'pause' ? pauseIntake(db, source) :
    mode === 'resume' ? resumeIntake(db, source, token) : verifyPause(db)));
} finally {
  source?.close();
  db.close();
}
