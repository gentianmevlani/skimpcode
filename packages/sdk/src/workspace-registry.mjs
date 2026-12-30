import { randomUUID } from 'node:crypto';
import { closeSync, constants, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SCHEMA = 'islx.crystallized-index/v1';

export function readWorkspaceCapabilities(islxDir) {
  if (!islxDir) return [];
  let fd;
  try {
    if (lstatSync(islxDir).isSymbolicLink()) throw new Error('Workspace capability registry cannot be a symlink.');
    fd = openSync(join(islxDir, 'crystallized.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
    const record = JSON.parse(readFileSync(fd, 'utf8'));
    if ((record.schema !== undefined && record.schema !== SCHEMA) || !Array.isArray(record.items)) {
      throw new Error('Unsupported workspace capability registry format.');
    }
    return record.items;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function saveWorkspaceCapability(islxDir, record) {
  if (!islxDir) return;
  if (lstatSync(islxDir).isSymbolicLink()) throw new Error('Workspace capability registry cannot be a symlink.');
  const path = join(islxDir, 'crystallized.json');
  const lock = path + '.lock';
  const temp = path + '.' + randomUUID();
  const fd = openSync(lock, 'wx', 0o600);
  try {
    const items = readWorkspaceCapabilities(islxDir).filter((item) => item.capId !== record.capId);
    items.push(record);
    writeFileSync(temp, JSON.stringify({ schema: SCHEMA, items }, null, 2) + '\n', {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    });
    renameSync(temp, path);
  } finally {
    closeSync(fd);
    rmSync(temp, { force: true });
    rmSync(lock, { force: true });
  }
}

export async function restoreWorkspaceCapabilities(islxDir, engine) {
  if (!engine) return;
  for (const item of readWorkspaceCapabilities(islxDir)) {
    await engine.captureAndPromoteJs({
      capId: item.capId,
      version: item.version || null,
      agentJsCode: item.agentJsCode,
      normativeContract: item.normativeContract,
      title: item.title || null,
      summary: item.summary || null,
      domainFacets: item.domainFacets || undefined,
      entityTargets: item.entityTargets || undefined,
      actionVerbs: item.actionVerbs || undefined,
      triggerPhrases: item.triggerPhrases || undefined,
      originKeyId: item.originKeyId || null,
      rehydrate: true,
      expectedHorizonRuns: 3,
    });
  }
}
