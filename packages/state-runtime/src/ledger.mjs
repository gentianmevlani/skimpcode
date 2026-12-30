/**
 * Durable O(1) Hash-Chained Event Ledger & Content-Addressed Snapshots (`@islx/state-runtime`).
 */

import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  GENESIS_HASH,
  canonicalJson,
  sha256Hex,
  verifyReceiptSignature,
} from './crypto.mjs';

export const SNAPSHOT_SCHEMA = 'islx.state-snapshot/v1';
export const SNAPSHOT_POINTER_SCHEMA = 'islx.state-snapshot-pointer/v1';

function writeFileAtomic(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
    throw err;
  }
}

export function computeSnapshotHash(snapshotCore) {
  return sha256Hex(
    canonicalJson({
      schema: SNAPSHOT_SCHEMA,
      seq: snapshotCore.seq,
      lastEventHash: snapshotCore.lastEventHash,
      rootStateHash: snapshotCore.rootStateHash,
      entities: snapshotCore.entities,
      dependencies: snapshotCore.dependencies,
    }),
  );
}

export function computeEventHash(eventCore) {
  return sha256Hex(canonicalJson(eventCore));
}

export function verifyEventRecord(event, expectedSeq, expectedPrevHash, { publicKeyPem = null, requireSignatures = false } = {}) {
  if (!event || typeof event !== 'object') {
    return { valid: false, errorCode: 'LEDGER_INVALID_RECORD', reason: 'Event record is not an object' };
  }
  if (event.seq !== expectedSeq) {
    return {
      valid: false,
      errorCode: 'LEDGER_SEQUENCE_MISMATCH',
      reason: `Expected seq ${expectedSeq}, got ${event.seq}`,
    };
  }
  if (event.prevEventHash !== expectedPrevHash) {
    return {
      valid: false,
      errorCode: 'LEDGER_BROKEN_HASH_CHAIN',
      reason: `Broken prevEventHash at seq ${event.seq}: expected ${expectedPrevHash}, got ${event.prevEventHash}`,
    };
  }

  const { eventHash, receiptSignature, ...core } = event;
  const recomputedHash = computeEventHash(core);
  if (eventHash !== recomputedHash) {
    return {
      valid: false,
      errorCode: 'LEDGER_TAMPERED_EVENT_HASH',
      reason: `Tampered eventHash at seq ${event.seq}: expected ${recomputedHash}, got ${eventHash}`,
    };
  }

  if (requireSignatures && !receiptSignature) {
    return {
      valid: false,
      errorCode: 'MISSING_RECEIPT_SIGNATURE',
      reason: `Missing Ed25519 receiptSignature at seq ${event.seq}`,
    };
  }

  if (receiptSignature) {
    if (!publicKeyPem) {
      if (requireSignatures) {
        return {
          valid: false,
          errorCode: 'PUBLIC_KEY_REQUIRED',
          reason: `Public key required to verify receiptSignature at seq ${event.seq}`,
        };
      }
    } else {
      const sigCheck = verifyReceiptSignature(event, publicKeyPem);
      if (!sigCheck.valid) {
        return {
          valid: false,
          errorCode: 'INVALID_RECEIPT_SIGNATURE',
          reason: `Invalid Ed25519 receiptSignature at seq ${event.seq}: ${sigCheck.reason}`,
        };
      }
    }
  }

  return { valid: true, errorCode: null, reason: null };
}

export class DiskStateLedger {
  #stateDir;
  #eventsPath;
  #snapshotsDir;
  #latestSnapshotPath;

  constructor(stateDir) {
    this.#stateDir = stateDir;
    this.#eventsPath = join(stateDir, 'events.jsonl');
    this.#snapshotsDir = join(stateDir, 'snapshots');
    this.#latestSnapshotPath = join(stateDir, 'latest-snapshot.json');
    mkdirSync(this.#stateDir, { recursive: true });
    mkdirSync(this.#snapshotsDir, { recursive: true });
  }

  get stateDir() {
    return this.#stateDir;
  }

  get eventsPath() {
    return this.#eventsPath;
  }

  get snapshotsDir() {
    return this.#snapshotsDir;
  }

  getEventsFileSize() {
    if (!existsSync(this.#eventsPath)) return 0;
    return statSync(this.#eventsPath).size;
  }

  /** Changes on any write to events.jsonl, including an atomic replace or a utimes() reset. */
  getEventsFileStamp() {
    if (!existsSync(this.#eventsPath)) return 'none';
    const { ino, size, ctimeNs } = statSync(this.#eventsPath, { bigint: true });
    return `${ino}:${size}:${ctimeNs}`;
  }

  assertCurrentSize(expectedBytes, fd = null) {
    const size = fd === null ? this.getEventsFileSize() : fstatSync(fd).size;
    if (size !== expectedBytes) {
      throw Object.assign(new Error('Workspace changed in another process. Quit other copies and reopen the app.'), {
        code: 'LEDGER_STALE_WRITER',
      });
    }
  }

  /** Append one event and return its size in bytes. */
  appendEvent(event, expectedBytes) {
    const line = `${JSON.stringify(event)}\n`;
    const fd = openSync(this.#eventsPath, 'a', 0o600);
    try {
      const buf = Buffer.from(line, 'utf8');
      if (expectedBytes !== undefined) this.assertCurrentSize(expectedBytes, fd);
      writeSync(fd, buf, 0, buf.length);
      fsyncSync(fd);
      return buf.length;
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Write a content-addressed snapshot atomically and update `latest-snapshot.json`.
   */
  writeSnapshot(snapshot) {
    const seqPadded = String(snapshot.seq).padStart(10, '0');
    const fileName = `seq-${seqPadded}-${snapshot.snapshotHash.slice(0, 16)}.json`;
    const snapshotPath = join(this.#snapshotsDir, fileName);

    writeFileAtomic(snapshotPath, JSON.stringify(snapshot, null, 2));

    const pointer = {
      schema: SNAPSHOT_POINTER_SCHEMA,
      snapshotHash: snapshot.snapshotHash,
      fileName,
      seq: snapshot.seq,
      lastEventHash: snapshot.lastEventHash,
      rootStateHash: snapshot.rootStateHash,
      eventsFileByteOffset: snapshot.eventsFileByteOffset,
      createdAt: snapshot.createdAt,
    };
    writeFileAtomic(this.#latestSnapshotPath, JSON.stringify(pointer, null, 2));

    return { fileName, snapshotPath, pointer };
  }

  /**
   * Load the latest snapshot in O(1) via `latest-snapshot.json` pointer.
   */
  loadLatestSnapshot() {
    if (!existsSync(this.#latestSnapshotPath)) return null;
    const pointer = JSON.parse(readFileSync(this.#latestSnapshotPath, 'utf8'));
    if (!pointer || !pointer.fileName) {
      throw new Error('SNAPSHOT_CORRUPTED: Missing fileName in latest-snapshot.json');
    }
    const snapshotPath = join(this.#snapshotsDir, pointer.fileName);
    if (!existsSync(snapshotPath)) {
      throw new Error(`SNAPSHOT_CORRUPTED: Referenced snapshot missing: ${pointer.fileName}`);
    }
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
    const recomputed = computeSnapshotHash(snapshot);
    if (recomputed !== snapshot.snapshotHash || recomputed !== pointer.snapshotHash) {
      throw new Error(`SNAPSHOT_CORRUPTED: Hash mismatch for ${pointer.fileName}`);
    }
    return { pointer, snapshot };
  }

  /**
   * Find and verify the nearest snapshot at or before `targetSeq`.
   */
  findNearestSnapshot(targetSeq) {
    if (!existsSync(this.#snapshotsDir)) return null;
    const files = readdirSync(this.#snapshotsDir)
      .filter((name) => /^seq-\d{10}-[0-9a-f]{16}\.json$/.test(name))
      .sort();

    let bestFile = null;
    let bestSeq = -1;
    for (const fileName of files) {
      const seqPart = Number.parseInt(fileName.slice(4, 14), 10);
      if (seqPart <= targetSeq && seqPart >= bestSeq) {
        bestSeq = seqPart;
        bestFile = fileName;
      }
    }
    if (!bestFile) return null;

    const snapshotPath = join(this.#snapshotsDir, bestFile);
    const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
    const recomputed = computeSnapshotHash(snapshot);
    if (recomputed !== snapshot.snapshotHash) {
      throw new Error(`SNAPSHOT_CORRUPTED: Hash mismatch for ${bestFile}`);
    }
    return snapshot;
  }

  /**
   * Read ONLY bytes `[startByteOffset, EOF)` from `events.jsonl` for O(1) tail reload.
   */
  readEventsFromOffset(startByteOffset = 0, { maxSeq = Infinity } = {}) {
    if (!existsSync(this.#eventsPath)) {
      return { events: [], totalBytes: 0, skippedBytes: 0, tailBytesRead: 0 };
    }
    const fd = openSync(this.#eventsPath, 'r');
    try {
      const { size: totalBytes } = fstatSync(fd);
      if (startByteOffset > totalBytes) {
        throw new Error(
          `LEDGER_CORRUPTED: Snapshot byte offset ${startByteOffset} exceeds events.jsonl size ${totalBytes}`,
        );
      }
      if (startByteOffset === totalBytes) {
        return { events: [], totalBytes, skippedBytes: startByteOffset, tailBytesRead: 0 };
      }

      const tailBytesRead = totalBytes - startByteOffset;
      const buf = Buffer.allocUnsafe(tailBytesRead);
      let bytesRead = 0;
      while (bytesRead < tailBytesRead) {
        const n = readSync(fd, buf, bytesRead, tailBytesRead - bytesRead, startByteOffset + bytesRead);
        if (n === 0) break;
        bytesRead += n;
      }

      const text = buf.toString('utf8', 0, bytesRead);
      const lines = text.split('\n');
      const events = [];
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].trim();
        if (!line) continue;
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch (err) {
          const e = new Error(`LEDGER_CORRUPTED_JSON: Invalid JSON in events.jsonl: ${err.message}`);
          e.code = 'LEDGER_CORRUPTED_JSON';
          throw e;
        }
        if (parsed.seq <= maxSeq) {
          events.push(parsed);
        } else {
          break;
        }
      }

      return { events, totalBytes, skippedBytes: startByteOffset, tailBytesRead: bytesRead };
    } finally {
      closeSync(fd);
    }
  }
}
