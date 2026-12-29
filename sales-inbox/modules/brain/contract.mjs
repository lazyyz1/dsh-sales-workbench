import { coachUpload } from '../sidebar/coach-upload.mjs';
import { VOICE_INPUT_MAX_BYTES, isWavContentType } from '../voice-input/contract.mjs';

export const BOSS_BRAIN_BODY_LIMIT = 16 * 1024;
export const BOSS_VOICE_BODY_LIMIT = VOICE_INPUT_MAX_BYTES;
export const isWav = isWavContentType;
export const BOSS_BRAIN_AUTH_HEADER = 'x-office-boss-brain-auth';
export const BRAIN_CONTEXT_HEADER = 'x-boss-brain-context';
export const brainRoot = '/api/boss-board/v1/brain';
export const bossVoicePath = brainRoot + '/voice-transcribe';
export const isBossVoicePath = path => path === bossVoicePath;
export const directivesRoot = '/api/boss-board/v1/directives';
const under = (path, root) => path === root || path?.startsWith(root + '/') === true;

// Reserve entire namespaces, including unknown descendants, before any fallback.
export const isBossBrainPath = path => under(path, brainRoot);
export const isBossDirectivesPath = path => under(path, directivesRoot);
export const isBossBusinessApiPath = path => isBossBrainPath(path) || isBossDirectivesPath(path);
export const salesDirectivesRoot = '/sales/m-api/directives';
export const isSalesDirectivesPath = path => under(path, salesDirectivesRoot);
// Only the boss namespace uses the dedicated Cookie proxy.
export const isDirectCorePath = path => isBossBusinessApiPath(path) || isSalesDirectivesPath(path) || Boolean(coachUpload(path));

export function conflictsWithProxyToken(token, env, ...otherTokens) {
  return Boolean(token && [...otherTokens, env.DSH_SALES_CORE_PROXY_TOKEN, env.DSH_SALES_ASR_BRIDGE_TOKEN,
    env.DSH_SALES_FOLLOWUP_BRIDGE_TOKEN, env.WORK_PULSE_SALES_BRIDGE_TOKEN,
    env.DSH_SALES_WORK_PULSE_BRIDGE_TOKEN, env.WORK_PULSE_PROXY_TOKEN].includes(token));
}

const id = /^[A-Za-z0-9_-]{1,128}$/;
export const validClientRequestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);
export function bossMethods(path) {
  if (path === brainRoot + '/meta' || path === brainRoot + '/conversations' || path === directivesRoot) return ['GET'];
  if (isBossVoicePath(path) || path === brainRoot + '/chat' || path === directivesRoot + '/draft') return ['POST'];
  const progress = brainRoot + '/progress/';
  if (path.startsWith(progress) && validClientRequestId(path.slice(progress.length))) return ['GET'];
  const conversation = brainRoot + '/conversations/';
  if (path.startsWith(conversation) && id.test(path.slice(conversation.length))) return ['GET', 'DELETE'];
  if (path.startsWith(directivesRoot + '/')) {
    const parts = path.slice(directivesRoot.length + 1).split('/');
    if (id.test(parts[0]) && parts[0] !== 'draft') {
      if (parts.length === 1) return ['PATCH'];
      if (parts.length === 2 && ['confirm','cancel'].includes(parts[1])) return ['POST'];
    }
  }
  return [];
}

export const isJson = type => type?.split(';')[0].trim().toLowerCase() === 'application/json';
