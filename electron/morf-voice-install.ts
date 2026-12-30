import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const voiceFiles = {
  'morf-clone-v1.onnx': '768a466ab123d75b8f21946b0da946921be135dfb48d5fe1e2e2e995efbb2ddf',
  'morf-clone-v1.onnx.json': '7f148fbd2f9ec7af2bb464af3229fed50acb51038d2769b0b802e98826a5b4ae',
};
export const voiceDir = (root: string) => join(root, 'voices', 'morf-clone-v1');
export async function installVoice(root: string, legacy: string, download: (name: string) => Promise<Uint8Array>, pins: Record<string,string> = voiceFiles) {
  const dir = voiceDir(root);
  const valid = (bytes: Uint8Array, digest: string) => createHash('sha256').update(bytes).digest('hex') === digest;
  const pending = new Map<string,Uint8Array>();
  for (const [name, digest] of Object.entries(pins)) {
    const existing = await readFile(join(dir,name)).catch(() => null);
    if (existing && valid(existing,digest)) continue;
    const old = await readFile(join(voiceDir(legacy),name)).catch(() => null);
    const data = old && valid(old,digest) ? old : await download(name);
    if (!valid(data,digest)) throw Error('Voice checksum mismatch. No files installed.');
    pending.set(name,data);
  }
  await mkdir(dir,{recursive:true,mode:0o700});
  for (const [name, data] of pending) {
    const tmp = join(dir, randomUUID() + '.tmp');
    try {
      await writeFile(tmp,data,{flag:'wx',mode:0o600,flush:true});
      await rename(tmp,join(dir,name));
    } finally { await rm(tmp,{force:true}); }
  }
}
