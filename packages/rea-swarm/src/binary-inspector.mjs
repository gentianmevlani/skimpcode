/**
 * Sandboxed Read-Only REA Binary & Bundle Surface Inspector (`rea-surface`).
 *
 * Inspects 64-bit / 32-bit Mach-O executables & dylibs, Universal ("Fat") Mach-O binaries,
 * macOS `.app` bundles (including XPCServices, AppExtensions, custom Frameworks & FFI dylibs),
 * and W3C WebAssembly (`.wasm`) modules strictly read-only with zero external dependencies,
 * zero iCloud dataless hangs (`SF_DATALESS`), and zero process execution.
 *
 * Produces content-addressed `ev_<sha256>` REA evidence receipts identifying CPU slices,
 * linked frameworks/dylibs, segments/sections, embedded Rust crate manifests, Objective-C / Swift
 * class descriptors, Wasm zero-ambient-authority surfaces, and cleanroom architectural facets.
 */

import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';

export const REA_EVIDENCE_SCHEMA = 'islx.rea-evidence/v1';

const MAX_BINARY_INSPECT_BYTES = 64 * 1024 * 1024; // 64 MiB bounded read-only window

// Mach-O Magic Constants
const MH_MAGIC_64 = 0xfeedfacf;
const MH_CIGAM_64 = 0xcffaedfe;
const MH_MAGIC = 0xfeedface;
const MH_CIGAM = 0xcefaedfe;
const FAT_MAGIC = 0xcafebabe;
const FAT_CIGAM = 0xbebafeca;

// Mach-O CPU Types
const CPU_TYPES = Object.freeze({
  0x0100000c: 'arm64',
  0x0200000c: 'arm64_32',
  0x01000007: 'x86_64',
  0x00000007: 'x86',
  0x0000000c: 'arm',
});

// Mach-O File Types
const MH_FILETYPES = Object.freeze({
  0x1: 'MH_OBJECT',
  0x2: 'MH_EXECUTE',
  0x6: 'MH_DYLIB',
  0x8: 'MH_BUNDLE',
  0xb: 'MH_KEXT_BUNDLE',
});

// Mach-O Load Commands
const LC_SYMTAB = 0x02;
const LC_LOAD_DYLIB = 0x0c;
const LC_ID_DYLIB = 0x0d;
const LC_LOAD_WEAK_DYLIB = 0x80000018;
const LC_SEGMENT_64 = 0x19;
const LC_UUID = 0x1b;
const LC_RPATH = 0x8000001c;
const LC_CODE_SIGNATURE = 0x1d;
const LC_REEXPORT_DYLIB = 0x8000001f;
const LC_LAZY_LOAD_DYLIB = 0x20;
const LC_MAIN = 0x80000028;
const LC_BUILD_VERSION = 0x32;

const DYLIB_COMMANDS = new Set([
  LC_LOAD_DYLIB,
  LC_ID_DYLIB,
  LC_LOAD_WEAK_DYLIB,
  LC_REEXPORT_DYLIB,
  LC_LAZY_LOAD_DYLIB,
]);

const GENERIC_VENDOR_FRAMEWORKS = new Set([
  'Electron Framework.framework',
  'Mantle.framework',
  'ReactiveObjC.framework',
  'Squirrel.framework',
  'Sparkle.framework',
  'Sentry.framework',
]);

const FRAMEWORK_FACET_RULES = [
  { pattern: /ScreenCaptureKit/i, facet: 'screen-capture', blueprint: 'bounded-frame-ring-codec' },
  { pattern: /VideoToolbox|CoreMedia|AVFoundation/i, facet: 'video-codec', blueprint: 'nalu-frame-budget-codec' },
  { pattern: /AVFAudio|CoreAudio|AudioToolbox|Accelerate/i, facet: 'audio-dsp', blueprint: 'pcm-watchdog-ring-ledger' },
  { pattern: /LiveKit|WebRTC|Iroh|quinn|Network\.framework|CFNetwork/i, facet: 'realtime-transport', blueprint: 'idempotent-packet-sequencer' },
  { pattern: /ApplicationServices|Accessibility|CoreGraphics|Carbon|PointerGuard|ComputerUse/i, facet: 'ui-automation', blueprint: 'pointer-coordinate-bounds-clamp' },
  { pattern: /nucleo|command_palette|fuzzy/i, facet: 'fuzzy-search', blueprint: 'fuzzy-prefix-match-scorer' },
  { pattern: /Sparkle|Squirrel/i, facet: 'auto-update', blueprint: 'monotonic-release-build-guard' },
  { pattern: /Virtualization|Hypervisor/i, facet: 'virtualization', blueprint: 'guest-memory-page-aligner' },
  { pattern: /WidgetKit|ChronoKit|WidgetExtension/i, facet: 'widget-timeline', blueprint: 'widget-refresh-budget-clamp' },
  { pattern: /Security\.framework|CryptoKit|libcrypto/i, facet: 'cryptography', blueprint: 'epoch-ttl-replay-verifier' },
  { pattern: /sqlite3|CoreData|SwiftData/i, facet: 'persistence-kv', blueprint: 'monotonic-cas-kv-guard' },
  { pattern: /Electron Framework|WebKit/i, facet: 'hybrid-webview-host', blueprint: 'ipc-payload-frame-guard' },
];

// Files only: APFS reports zero blocks for every directory, evicted from iCloud or not.
export function isDatalessStat(st) {
  return Boolean(st && st.isFile() && st.size > 0 && st.blocks === 0);
}

function sha256Hex(bufOrStr) {
  return createHash('sha256').update(bufOrStr).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((x) => canonicalJson(x)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
    .join(',')}}`;
}

function readCString(buf, start, end) {
  const max = Math.min(buf.length, end);
  let pos = start;
  while (pos < max && buf[pos] !== 0) pos++;
  if (pos <= start) return '';
  return buf.subarray(start, pos).toString('utf8').replace(/[^\x20-\x7e]/g, '');
}

function readFixedAscii(buf, start, len) {
  return readCString(buf, start, start + len);
}

function readUleb128(buf, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result >>> 0, nextOffset: pos };
    shift += 7;
    if (shift > 35) throw new Error('Invalid LEB128 u32');
  }
  throw new Error('Truncated LEB128');
}

function readBoundedFileNoFollow(absPath, maxBytes = MAX_BINARY_INSPECT_BYTES) {
  const lst = lstatSync(absPath);
  if (lst.isSymbolicLink()) {
    throw new Error('REA read-only inspector refuses symbolic links.');
  }
  if (isDatalessStat(lst)) {
    throw new Error('File is an unmaterialized iCloud stub (SF_DATALESS); skipping read.');
  }
  if (!lst.isFile()) {
    throw new Error('Expected a regular file for binary inspection.');
  }
  const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(absPath, openFlags);
  try {
    const st = fstatSync(fd);
    const toRead = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, 0);
    return {
      bytes: buf.subarray(0, bytesRead),
      totalFileSize: st.size,
      truncated: st.size > bytesRead,
    };
  } finally {
    closeSync(fd);
  }
}

export function isBinaryMagic(buf) {
  if (!buf || buf.length < 8) return null;
  const u32be = buf.readUInt32BE(0);
  if (
    u32be === MH_MAGIC_64 ||
    u32be === MH_CIGAM_64 ||
    u32be === MH_MAGIC ||
    u32be === MH_CIGAM
  ) {
    return 'mach-o';
  }
  if (u32be === FAT_MAGIC || u32be === FAT_CIGAM) {
    const le = u32be === FAT_CIGAM;
    const nfat = le ? buf.readUInt32LE(4) : buf.readUInt32BE(4);
    if (nfat >= 1 && nfat <= 16 && buf.length >= 8 + nfat * 20) {
      const firstCpu = le ? buf.readUInt32LE(8) : buf.readUInt32BE(8);
      if (Object.hasOwn(CPU_TYPES, firstCpu)) return 'mach-o-universal';
    }
  }
  if (
    buf[0] === 0x00 &&
    buf[1] === 0x61 &&
    buf[2] === 0x73 &&
    buf[3] === 0x6d &&
    buf[4] === 0x01 &&
    buf[5] === 0x00 &&
    buf[6] === 0x00 &&
    buf[7] === 0x00
  ) {
    return 'wasm';
  }
  return null;
}

function extractNullSeparatedAsciiStrings(region, maxStrings = 64, filterFn = null) {
  const out = [];
  const seen = new Set();
  let start = 0;
  for (let i = 0; i < region.length && out.length < maxStrings; i++) {
    if (region[i] === 0) {
      if (i > start) {
        const s = region.subarray(start, i).toString('utf8');
        if (!seen.has(s) && (!filterFn || filterFn(s))) {
          seen.add(s);
          out.push(s);
        }
      }
      start = i + 1;
    }
  }
  return out;
}

function extractEmbeddedRustCrates(cstringRegion) {
  // Scan bounded `__cstring` bytes for `.cargo/registry/src/<index>/<crate-version>/`
  const text = cstringRegion.toString('latin1');
  const crates = new Set();
  const re = /cargo\/registry\/src\/[^/]+\/([a-zA-Z0-9_-]+-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\//g;
  let m;
  while ((m = re.exec(text)) !== null && crates.size < 48) {
    crates.add(m[1]);
  }
  return [...crates].sort();
}

function parseMachOSlice(buf, sliceOffset = 0, sliceLength = buf.length - sliceOffset) {
  const slice = buf.subarray(sliceOffset, sliceOffset + sliceLength);
  if (slice.length < 32) {
    return { ok: false, reason: 'Mach-O slice smaller than header' };
  }
  const magic = slice.readUInt32BE(0);
  const is64 = magic === MH_MAGIC_64 || magic === MH_CIGAM_64;
  const le = magic === MH_CIGAM_64 || magic === MH_CIGAM;
  const readU32 = (off) => (le ? slice.readUInt32LE(off) : slice.readUInt32BE(off));
  const readU64 = (off) => Number(le ? slice.readBigUInt64LE(off) : slice.readBigUInt64BE(off));

  const cpuTypeCode = readU32(4);
  const cpuSubtype = readU32(8);
  const fileTypeCode = readU32(12);
  const ncmds = readU32(16);
  const sizeofcmds = readU32(20);
  const flags = readU32(24);
  const headerSize = is64 ? 32 : 28;

  if (ncmds > 4096 || headerSize + sizeofcmds > slice.length) {
    return { ok: false, reason: 'Mach-O load commands exceed bounded slice size' };
  }

  const dylibs = [];
  const frameworks = new Set();
  const rpaths = [];
  const segments = [];
  const runtimeMarkers = new Set();
  const objcClasses = [];
  let rustCrates = [];
  let uuid = null;
  let hasCodeSignature = false;
  let entryOffset = null;
  let symbolCount = 0;
  const sampleSymbols = [];

  let cmdOffset = headerSize;
  const cmdLimit = headerSize + sizeofcmds;

  for (let i = 0; i < ncmds && cmdOffset + 8 <= cmdLimit; i++) {
    const cmd = readU32(cmdOffset);
    const cmdsize = readU32(cmdOffset + 4);
    if (cmdsize < 8 || cmdOffset + cmdsize > cmdLimit) break;

    if (DYLIB_COMMANDS.has(cmd) && cmdsize >= 24) {
      const strOff = readU32(cmdOffset + 8);
      if (strOff >= 8 && strOff < cmdsize) {
        const libPath = readCString(slice, cmdOffset + strOff, cmdOffset + cmdsize);
        if (libPath) {
          dylibs.push(libPath);
          const fwMatch = /\/([^/]+)\.framework\//.exec(libPath);
          if (fwMatch) frameworks.add(fwMatch[1]);
        }
      }
    } else if (cmd === LC_RPATH && cmdsize >= 12) {
      const strOff = readU32(cmdOffset + 8);
      if (strOff >= 8 && strOff < cmdsize) {
        const rp = readCString(slice, cmdOffset + strOff, cmdOffset + cmdsize);
        if (rp) rpaths.push(rp);
      }
    } else if (cmd === LC_SEGMENT_64 && is64 && cmdsize >= 72) {
      const segName = readFixedAscii(slice, cmdOffset + 8, 16);
      const nsects = readU32(cmdOffset + 64);
      const sections = [];
      let sectOff = cmdOffset + 72;
      for (let s = 0; s < Math.min(nsects, 128) && sectOff + 80 <= cmdOffset + cmdsize; s++) {
        const sectName = readFixedAscii(slice, sectOff, 16);
        const sectSize = readU64(sectOff + 40);
        const sectFileOff = readU32(sectOff + 48);
        if (sectName) {
          sections.push(sectName);
          if (sectName.startsWith('__swift5')) runtimeMarkers.add('swift');
          if (sectName.startsWith('__objc')) runtimeMarkers.add('objc');
          if (sectName.includes('rust')) runtimeMarkers.add('rust');

          if (
            sectName === '__objc_classname' &&
            sectFileOff > 0 &&
            sectFileOff < slice.length &&
            sectSize > 0
          ) {
            const end = Math.min(slice.length, sectFileOff + Math.min(sectSize, 262_144));
            const classes = extractNullSeparatedAsciiStrings(
              slice.subarray(sectFileOff, end),
              32,
              (cls) =>
                /^[A-Za-z_][A-Za-z0-9_.$]{2,80}$/.test(cls) &&
                !/^(?:NS|UI|CA|WK|OS_|CI|CG|AV|SC|MTK|MTL)/.test(cls),
            );
            for (const c of classes) {
              if (objcClasses.length < 32 && !objcClasses.includes(c)) objcClasses.push(c);
            }
          }

          if (
            sectName === '__cstring' &&
            rustCrates.length === 0 &&
            sectFileOff > 0 &&
            sectFileOff < slice.length &&
            sectSize > 0
          ) {
            const end = Math.min(slice.length, sectFileOff + Math.min(sectSize, 8 * 1024 * 1024));
            rustCrates = extractEmbeddedRustCrates(slice.subarray(sectFileOff, end));
            if (rustCrates.length > 0) runtimeMarkers.add('rust');
          }
        }
        sectOff += 80;
      }
      segments.push({ name: segName, sections });
    } else if (cmd === LC_UUID && cmdsize >= 24) {
      uuid = slice.subarray(cmdOffset + 8, cmdOffset + 24).toString('hex');
    } else if (cmd === LC_CODE_SIGNATURE) {
      hasCodeSignature = true;
    } else if (cmd === LC_MAIN && cmdsize >= 24) {
      entryOffset = readU64(cmdOffset + 8);
    } else if (cmd === LC_BUILD_VERSION && cmdsize >= 24) {
      const platform = readU32(cmdOffset + 8);
      if (platform === 1) runtimeMarkers.add('macos');
      else if (platform === 2) runtimeMarkers.add('ios');
    } else if (cmd === LC_SYMTAB && cmdsize >= 24) {
      const symoff = readU32(cmdOffset + 8);
      const nsyms = readU32(cmdOffset + 12);
      const stroff = readU32(cmdOffset + 16);
      const strsize = readU32(cmdOffset + 20);
      symbolCount = nsyms;
      const nlistSize = is64 ? 16 : 12;
      if (
        stroff + strsize <= slice.length &&
        symoff + Math.min(nsyms, 64) * nlistSize <= slice.length
      ) {
        for (let k = 0; k < Math.min(nsyms, 64) && sampleSymbols.length < 24; k++) {
          const entryOff = symoff + k * nlistSize;
          const strx = readU32(entryOff);
          if (strx > 0 && strx < strsize) {
            const sym = readCString(slice, stroff + strx, Math.min(stroff + strsize, stroff + strx + 128));
            if (sym && /^[A-Za-z_$][A-Za-z0-9_$.]{1,96}$/.test(sym)) {
              sampleSymbols.push(sym);
            }
          }
        }
      }
    }

    cmdOffset += cmdsize;
  }

  for (const lib of dylibs) {
    if (/libswift/i.test(lib)) runtimeMarkers.add('swift');
    if (/libobjc/i.test(lib)) runtimeMarkers.add('objc');
    if (/libc\+\+/i.test(lib)) runtimeMarkers.add('cxx');
    if (/Electron Framework/i.test(lib)) runtimeMarkers.add('electron');
  }

  return {
    ok: true,
    architecture: CPU_TYPES[cpuTypeCode] || `cpu_0x${cpuTypeCode.toString(16)}`,
    cpuSubtype,
    is64Bit: is64,
    littleEndian: le,
    fileType: MH_FILETYPES[fileTypeCode] || `MH_0x${fileTypeCode.toString(16)}`,
    flags,
    loadCommandCount: ncmds,
    uuid,
    hasCodeSignature,
    entryOffset,
    dylibs,
    frameworks: [...frameworks].sort(),
    rpaths,
    segments,
    runtimeMarkers: [...runtimeMarkers].sort(),
    rustCrates,
    objcClasses,
    symbolCount,
    sampleSymbols,
  };
}

function parseWasmBinarySurface(buf) {
  let offset = 8;
  const sections = [];
  const imports = [];
  const exports = [];
  const SECTION_NAMES = {
    0: 'custom',
    1: 'type',
    2: 'import',
    3: 'function',
    4: 'table',
    5: 'memory',
    6: 'global',
    7: 'export',
    8: 'start',
    9: 'element',
    10: 'code',
    11: 'data',
  };

  while (offset < buf.length) {
    const secId = buf[offset++];
    const { value: secLen, nextOffset } = readUleb128(buf, offset);
    if (nextOffset + secLen > buf.length) break;
    sections.push({ id: secId, name: SECTION_NAMES[secId] || `sec_${secId}`, byteLength: secLen });

    if (secId === 2 && secLen > 0) {
      let p = nextOffset;
      const { value: count, nextOffset: afterCount } = readUleb128(buf, p);
      p = afterCount;
      for (let i = 0; i < Math.min(count, 256) && p < nextOffset + secLen; i++) {
        const modLen = readUleb128(buf, p);
        const modName = buf.subarray(modLen.nextOffset, modLen.nextOffset + modLen.value).toString('utf8');
        p = modLen.nextOffset + modLen.value;
        const fieldLen = readUleb128(buf, p);
        const fieldName = buf.subarray(fieldLen.nextOffset, fieldLen.nextOffset + fieldLen.value).toString('utf8');
        p = fieldLen.nextOffset + fieldLen.value;
        const kind = buf[p++];
        imports.push({ module: modName, field: fieldName, kind });
        if (kind === 0) {
          p = readUleb128(buf, p).nextOffset;
        } else {
          break;
        }
      }
    } else if (secId === 7 && secLen > 0) {
      let p = nextOffset;
      const { value: count, nextOffset: afterCount } = readUleb128(buf, p);
      p = afterCount;
      for (let i = 0; i < Math.min(count, 256) && p < nextOffset + secLen; i++) {
        const nameLen = readUleb128(buf, p);
        const expName = buf.subarray(nameLen.nextOffset, nameLen.nextOffset + nameLen.value).toString('utf8');
        p = nameLen.nextOffset + nameLen.value;
        const kind = buf[p++];
        const idx = readUleb128(buf, p);
        p = idx.nextOffset;
        exports.push({ name: expName, kind, index: idx.value });
      }
    }

    offset = nextOffset + secLen;
  }

  return {
    format: 'wasm',
    zeroAmbientAuthority: imports.length === 0,
    sections,
    imports,
    exports,
  };
}

function classifyArchitecturalFacets(slices, targetLabel = '') {
  const facets = new Set();
  const blueprints = new Set();
  for (const sl of slices) {
    const signals = [
      targetLabel,
      ...(sl.dylibs || []),
      ...(sl.frameworks || []),
      ...(sl.rustCrates || []),
      ...(sl.objcClasses || []),
    ];
    for (const sig of signals) {
      for (const rule of FRAMEWORK_FACET_RULES) {
        if (rule.pattern.test(sig)) {
          facets.add(rule.facet);
          blueprints.add(rule.blueprint);
        }
      }
    }
    if ((sl.runtimeMarkers || []).includes('swift')) facets.add('swift-runtime');
    if ((sl.runtimeMarkers || []).includes('rust')) facets.add('rust-runtime');
    if ((sl.runtimeMarkers || []).includes('electron')) facets.add('electron-runtime');
  }
  if (facets.size === 0) {
    facets.add('native-binary');
    blueprints.add('idempotent-packet-sequencer');
  }
  return {
    facets: [...facets].sort(),
    recommendedBlueprints: [...blueprints].sort(),
  };
}

/**
 * Resolves a `.app` bundle directory to its primary executable inside `Contents/MacOS/`.
 */
export function resolveAppBundleExecutable(bundlePath) {
  const abs = resolve(bundlePath);
  const macosDir = join(abs, 'Contents', 'MacOS');
  if (!existsSync(macosDir)) return null;
  const entries = readdirSync(macosDir).sort();
  const preferred = basename(abs, extname(abs));
  if (entries.includes(preferred)) return join(macosDir, preferred);
  return entries.length > 0 ? join(macosDir, entries[0]) : null;
}

/**
 * Collects the primary executable PLUS first-party embedded dylibs, custom frameworks,
 * XPCServices, and PlugIns inside a macOS `.app` bundle (skipping generic Electron/Sparkle/Sentry vendor blobs).
 */
export function collectAppBundleBinaries(bundlePath) {
  const abs = resolve(bundlePath);
  const appName = basename(abs);
  const found = [];
  const pushIfRegular = (fullPath) => {
    try {
      const st = lstatSync(fullPath);
      if (!st.isSymbolicLink() && st.isFile() && !isDatalessStat(st)) {
        found.push({
          absPath: fullPath,
          relPath: `${appName}/${relative(abs, fullPath)}`,
        });
      }
    } catch {
      // ignore inaccessible paths
    }
  };

  // 1. Primary executables in Contents/MacOS
  const macosDir = join(abs, 'Contents', 'MacOS');
  if (existsSync(macosDir)) {
    for (const name of readdirSync(macosDir).sort()) {
      pushIfRegular(join(macosDir, name));
    }
  }

  // 2. First-party custom Frameworks & FFI dylibs in Contents/Frameworks
  const fwDir = join(abs, 'Contents', 'Frameworks');
  if (existsSync(fwDir)) {
    for (const name of readdirSync(fwDir).sort()) {
      if (GENERIC_VENDOR_FRAMEWORKS.has(name) || name.includes('Helper')) continue;
      const full = join(fwDir, name);
      try {
        const st = lstatSync(full);
        if (st.isSymbolicLink()) continue;
        if (st.isFile() && name.endsWith('.dylib')) {
          pushIfRegular(full);
        } else if (st.isDirectory() && name.endsWith('.framework')) {
          const stem = basename(name, '.framework');
          for (const candidate of [
            join(full, stem),
            join(full, 'Versions', 'A', stem),
            join(full, 'Versions', 'Current', stem),
          ]) {
            if (existsSync(candidate)) {
              pushIfRegular(candidate);
              break;
            }
          }
        }
      } catch {
        continue;
      }
    }
  }

  // 3. Embedded XPCServices and PlugIns (`.xpc`, `.appex`, `.plugin`, `.docktileplugin`)
  for (const sub of ['XPCServices', 'PlugIns']) {
    const dir = join(abs, 'Contents', sub);
    if (!existsSync(dir)) continue;
    for (const extBundle of readdirSync(dir).sort()) {
      const innerMacos = join(dir, extBundle, 'Contents', 'MacOS');
      if (!existsSync(innerMacos)) continue;
      for (const exe of readdirSync(innerMacos).sort()) {
        pushIfRegular(join(innerMacos, exe));
      }
    }
  }

  // 4. Known first-party native helpers under Contents/Resources (e.g. codex-cli, electron/native)
  for (const relHelperDir of [
    join('Contents', 'Resources', 'app', 'electron', 'native'),
    join('Contents', 'Resources', 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS'),
  ]) {
    const helperDir = join(abs, relHelperDir);
    if (!existsSync(helperDir)) continue;
    for (const exe of readdirSync(helperDir).sort()) {
      pushIfRegular(join(helperDir, exe));
    }
  }

  return found;
}

/**
 * Inspects a binary file, `.app` bundle, or raw byte buffer strictly read-only
 * and emits a deterministic `ev_<sha256>` REA Evidence Receipt.
 */
export function inspectBinaryReadOnly(targetPathOrBuffer, { label = null } = {}) {
  let bytes;
  let totalFileSize = 0;
  let truncated = false;
  let resolvedTarget = label || 'in-memory-buffer';

  if (Buffer.isBuffer(targetPathOrBuffer) || targetPathOrBuffer instanceof Uint8Array) {
    bytes = Buffer.from(targetPathOrBuffer);
    totalFileSize = bytes.length;
  } else {
    let absPath = resolve(String(targetPathOrBuffer));
    const lst = lstatSync(absPath);
    if (lst.isDirectory() && absPath.endsWith('.app')) {
      const exe = resolveAppBundleExecutable(absPath);
      if (!exe) {
        return { ok: false, reason: 'macOS .app bundle contains no executable in Contents/MacOS' };
      }
      absPath = exe;
    }
    resolvedTarget = label || basename(absPath);
    const readRes = readBoundedFileNoFollow(absPath);
    bytes = readRes.bytes;
    totalFileSize = readRes.totalFileSize;
    truncated = readRes.truncated;
  }

  const format = isBinaryMagic(bytes);
  if (!format) {
    return { ok: false, reason: 'Unrecognized binary header (expected Mach-O, Universal Mach-O, or Wasm)' };
  }

  const binarySha256 = sha256Hex(bytes);

  if (format === 'wasm') {
    const wasmSurface = parseWasmBinarySurface(bytes);
    const payload = {
      schema: REA_EVIDENCE_SCHEMA,
      inspectorVersion: 'rea-swarm@1.1.0',
      mode: 'read-only-static',
      targetLabel: resolvedTarget,
      binarySha256,
      totalFileSize,
      truncated,
      format: 'wasm',
      architectures: ['wasm32'],
      zeroAmbientAuthority: wasmSurface.zeroAmbientAuthority,
      wasmSurface,
      facets: wasmSurface.zeroAmbientAuthority ? ['pure-wasm-kernel'] : ['host-coupled-wasm'],
      recommendedBlueprints: ['pure-numeric-wasm-kernel'],
      epistemicLimits: [
        'Static Wasm section inspection identifies import/export surface and zero-ambient-authority status.',
        'Functional correctness requires Dual-SMT contract verification and witness vector execution.',
      ],
    };
    const evidenceId = `ev_${sha256Hex(canonicalJson(payload))}`;
    return { ok: true, evidenceId, ...payload };
  }

  const slices = [];
  if (format === 'mach-o-universal') {
    const magic = bytes.readUInt32BE(0);
    const le = magic === FAT_CIGAM;
    const readU32 = (off) => (le ? bytes.readUInt32LE(off) : bytes.readUInt32BE(off));
    const nfat = readU32(4);
    for (let i = 0; i < nfat; i++) {
      const base = 8 + i * 20;
      const offset = readU32(base + 8);
      const size = readU32(base + 12);
      if (offset + size <= bytes.length) {
        const parsed = parseMachOSlice(bytes, offset, size);
        if (parsed.ok) slices.push(parsed);
      }
    }
  } else {
    const parsed = parseMachOSlice(bytes, 0, bytes.length);
    if (!parsed.ok) return parsed;
    slices.push(parsed);
  }

  const { facets, recommendedBlueprints } = classifyArchitecturalFacets(slices, resolvedTarget);
  const allFrameworks = [...new Set(slices.flatMap((s) => s.frameworks))].sort();
  const allDylibs = [...new Set(slices.flatMap((s) => s.dylibs))].sort();
  const allRustCrates = [...new Set(slices.flatMap((s) => s.rustCrates || []))].sort();
  const allObjcClasses = [...new Set(slices.flatMap((s) => s.objcClasses || []))].sort();

  const payload = {
    schema: REA_EVIDENCE_SCHEMA,
    inspectorVersion: 'rea-swarm@1.1.0',
    mode: 'read-only-static',
    targetLabel: resolvedTarget,
    binarySha256,
    totalFileSize,
    truncated,
    format,
    architectures: slices.map((s) => s.architecture),
    frameworks: allFrameworks,
    dylibs: allDylibs,
    rustCrates: allRustCrates,
    objcClasses: allObjcClasses,
    slices,
    facets,
    recommendedBlueprints,
    epistemicLimits: [
      'Static Mach-O imports and sections identify client-side capabilities and ABI boundaries only.',
      'Imports cannot establish remote server behavior, private wire encryption keys, frame rate, or runtime latency.',
    ],
  };

  const evidenceId = `ev_${sha256Hex(canonicalJson(payload))}`;
  return {
    ok: true,
    evidenceId,
    ...payload,
  };
}
