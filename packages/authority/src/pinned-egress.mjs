/**
 * TOCTOU-Free Pinned-IP HTTP/HTTPS Egress (`@islx/authority/pinned-egress`).
 *
 * Prevents SSRF and DNS-rebinding attacks:
 *   1. Validates URL scheme (`http:` / `https:`), domain allowlist (`allowedDomains`),
 *      and blocks raw IP literals, `localhost`, `.local`, `.internal`, and metadata hosts.
 *   2. Resolves DNS ONCE per hop (`all: true`) and rejects any loopback, RFC1918,
 *      link-local, CGNAT, cloud-metadata (`169.254.169.254`), unique-local (`fc00::/7`),
 *      link-local (`fe80::/10`), IPv4-mapped (`::ffff:127.0.0.1`, `::ffff:7f00:1`),
 *      or reserved IPv4/IPv6 address.
 *   3. Pins the validated public IP directly into `http.request` / `https.request`'s
 *      custom `lookup` callback so no second DNS resolution occurs (zero TOCTOU window).
 *   4. Follows 3xx redirects manually (`maxRedirects`), re-validating `allowedDomains`
 *      and DNS/IP safety on every redirect hop fail-closed.
 *   5. Enforces strict `timeoutMs` and `maxResponseBytes` bounds.
 */

import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

function parseIpv6ToWords(ip) {
  let clean = String(ip || '').trim().toLowerCase();
  if (!clean) return null;
  // Any scoped/zoned IPv6 (e.g. fe80::1%lo0) is non-public
  if (clean.includes('%')) return null;

  // Handle embedded dotted-quad IPv4 suffix (e.g. ::ffff:127.0.0.1)
  const lastColon = clean.lastIndexOf(':');
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes('.')) {
    const v4Part = clean.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const octets = v4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    clean = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const dblIdx = clean.indexOf('::');
  let parts;
  if (dblIdx !== -1) {
    if (clean.indexOf('::', dblIdx + 2) !== -1) return null;
    const left = clean.slice(0, dblIdx) ? clean.slice(0, dblIdx).split(':') : [];
    const right = clean.slice(dblIdx + 2) ? clean.slice(dblIdx + 2).split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    parts = [...left, ...new Array(missing).fill('0'), ...right];
  } else {
    parts = clean.split(':');
  }

  if (parts.length !== 8) return null;
  const words = [];
  for (const p of parts) {
    if (!/^[0-9a-f]{1,4}$/i.test(p)) return null;
    words.push(parseInt(p, 16));
  }
  return words;
}

export function isPrivateOrReservedIp(ip) {
  const cleaned = String(ip || '').trim().toLowerCase();
  if (!cleaned) return true;

  if (net.isIPv4(cleaned)) {
    const [a, b, c] = cleaned.split('.').map(Number);
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol / TEST-NET-1
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // multicast / reserved / broadcast
    return false;
  }

  if (net.isIPv6(cleaned)) {
    const words = parseIpv6ToWords(cleaned);
    if (!words) return true;

    const allZeroPrefix = words.slice(0, 7).every((w) => w === 0);
    // :: and ::1
    if (allZeroPrefix && (words[7] === 0 || words[7] === 1)) return true;

    // ::ffff:0:0/96 (IPv4-mapped IPv6, e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0xffff) {
      const v4 = `${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`;
      return isPrivateOrReservedIp(v4);
    }

    // ::0:0/96 (deprecated IPv4-compatible IPv6)
    if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) {
      const v4 = `${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`;
      return isPrivateOrReservedIp(v4);
    }

    // fc00::/7 (Unique Local Addresses)
    if ((words[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-Local)
    if ((words[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (Deprecated Site-Local)
    if ((words[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (Multicast)
    if ((words[0] & 0xff00) === 0xff00) return true;
    // 100::/64 (Discard-Only)
    if (words[0] === 0x0100 && words[1] === 0 && words[2] === 0 && words[3] === 0) return true;
    // 2001:db8::/32 (Documentation)
    if (words[0] === 0x2001 && words[1] === 0x0db8) return true;
    // 2002::/16 (6to4 — inspect embedded IPv4)
    if (words[0] === 0x2002) {
      const v4 = `${words[1] >> 8}.${words[1] & 0xff}.${words[2] >> 8}.${words[2] & 0xff}`;
      if (isPrivateOrReservedIp(v4)) return true;
    }

    return false;
  }

  return true;
}

export function isDomainAllowed(hostname, allowedDomains) {
  if (!allowedDomains) return true;
  const list = Array.isArray(allowedDomains) ? allowedDomains : [...allowedDomains];
  if (list.length === 0) return true;
  const host = String(hostname || '').toLowerCase();
  for (const patternRaw of list) {
    const pattern = String(patternRaw || '').trim().toLowerCase();
    if (!pattern) continue;
    if (pattern.startsWith('*.')) {
      const base = pattern.slice(2);
      if (host.endsWith(`.${base}`) && host.length > base.length + 1) {
        return true;
      }
    } else if (host === pattern) {
      return true;
    }
  }
  return false;
}

export async function validatePublicTargetUrl(
  rawUrl,
  { allowedDomains = null, resolveDnsFn = null } = {},
) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, code: 'INVALID_URL', reason: `Malformed URL: ${rawUrl}` };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, code: 'SSRF_BLOCKED_SCHEME', reason: `Blocked URL scheme: ${parsed.protocol}` };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, code: 'SSRF_BLOCKED_HOST', reason: `Blocked hostname: ${host}` };
  }

  if (net.isIP(host) !== 0) {
    return { ok: false, code: 'SSRF_BLOCKED_IP_LITERAL', reason: `Raw IP literal disallowed: ${host}` };
  }

  if (!isDomainAllowed(host, allowedDomains)) {
    return { ok: false, code: 'SSRF_DOMAIN_NOT_ALLOWED', reason: `Domain "${host}" is not in allowedDomains.` };
  }

  const resolver =
    resolveDnsFn ??
    (async (h) => {
      const records = await dns.lookup(h, { all: true });
      return records.map((r) => r.address);
    });

  let resolvedIps = [];
  try {
    resolvedIps = await resolver(host);
  } catch (err) {
    return { ok: false, code: 'DNS_RESOLUTION_FAILED', reason: String(err?.message || err) };
  }

  if (!Array.isArray(resolvedIps) || resolvedIps.length === 0) {
    return { ok: false, code: 'DNS_EMPTY_RESPONSE', reason: `No DNS records returned for ${host}` };
  }

  for (const ip of resolvedIps) {
    if (isPrivateOrReservedIp(ip)) {
      return {
        ok: false,
        code: 'SSRF_PRIVATE_OR_RESERVED_IP',
        reason: `Host "${host}" resolved to private/reserved IP "${ip}".`,
      };
    }
  }

  const pinnedIp = resolvedIps[0];
  const pinnedFamily = net.isIPv6(pinnedIp) ? 6 : 4;
  return {
    ok: true,
    code: 'ALLOWED_PUBLIC_HOST',
    host,
    resolvedIps,
    pinnedIp,
    pinnedFamily,
  };
}

export function singlePinnedSocketRequest({
  url,
  pinnedIp,
  pinnedFamily,
  method = 'GET',
  timeoutMs = 8_000,
  maxResponseBytes = 2 * 1024 * 1024,
  headers = {},
  body = null,
}) {
  return new Promise((resolvePromise, rejectPromise) => {
    const parsed = new URL(url);
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;

    const reqOpts = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers: {
        host: parsed.host,
        ...headers,
      },
      // Pin socket directly to pre-validated public IP (zero second DNS lookup)
      lookup: (_hostname, opts, cb) => {
        if (typeof opts === 'function') {
          opts(null, pinnedIp, pinnedFamily);
          return;
        }
        if (opts && opts.all) {
          cb(null, [{ address: pinnedIp, family: pinnedFamily }]);
          return;
        }
        cb(null, pinnedIp, pinnedFamily);
      },
      ...(isHttps ? { servername: parsed.hostname } : {}),
    };

    const req = transport.request(reqOpts, (res) => {
      const respHeaders = {};
      for (const [k, v] of Object.entries(res.headers)) {
        respHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
      }
      if (method === 'HEAD') {
        res.resume();
        resolvePromise({ status: res.statusCode || 0, headers: respHeaders, body: '' });
        return;
      }
      const chunks = [];
      let totalBytes = 0;
      let exceeded = false;
      res.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > maxResponseBytes) {
          exceeded = true;
          res.destroy(new Error(`RESPONSE_SIZE_EXCEEDED:${maxResponseBytes}`));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (!exceeded) {
          resolvePromise({
            status: res.statusCode || 0,
            headers: respHeaders,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        }
      });
      res.on('error', rejectPromise);
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`timeout_after_${timeoutMs}ms`));
    });
    req.on('error', rejectPromise);
    if (body !== null && body !== undefined) {
      req.write(body);
    }
    req.end();
  });
}

export async function pinnedFetch(
  rawUrl,
  {
    timeoutMs = 8_000,
    method = 'GET',
    maxRedirects = 5,
    maxResponseBytes = 2 * 1024 * 1024,
    headers = {
      'user-agent': 'ISLX-Authority/1.0 (+https://islx.dev)',
      accept: 'application/json,text/html,text/plain;q=0.9,*/*;q=0.8',
    },
    body = null,
    allowedDomains = null,
    resolveDnsFn = null,
    transportRequestFn = singlePinnedSocketRequest,
  } = {},
) {
  let currentUrl = rawUrl;
  let redirected = false;
  const start = Date.now();
  const pinnedHops = [];

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const check = await validatePublicTargetUrl(currentUrl, { allowedDomains, resolveDnsFn });
    if (!check.ok) {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        redirected,
        durationMs: Date.now() - start,
        headers: {},
        body: '',
        code: `${hop > 0 ? 'REDIRECT_' : ''}${check.code}`,
        error: `${hop > 0 ? 'REDIRECT_' : ''}${check.code}:${check.reason}`,
        ssrfBlocked: true,
        pinnedHops,
      };
    }

    pinnedHops.push({ url: currentUrl, pinnedIp: check.pinnedIp, pinnedFamily: check.pinnedFamily });

    let resp;
    try {
      resp = await transportRequestFn({
        url: currentUrl,
        pinnedIp: check.pinnedIp,
        pinnedFamily: check.pinnedFamily,
        method,
        timeoutMs,
        maxResponseBytes,
        headers,
        body,
      });
    } catch (err) {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        redirected,
        durationMs: Date.now() - start,
        headers: {},
        body: '',
        code: 'EGRESS_TRANSPORT_ERROR',
        error: String(err?.message || err),
        ssrfBlocked: false,
        pinnedHops,
      };
    }

    if ([301, 302, 303, 307, 308].includes(resp.status) && resp.headers?.location) {
      if (hop === maxRedirects) {
        return {
          ok: false,
          status: resp.status,
          finalUrl: currentUrl,
          redirected: true,
          durationMs: Date.now() - start,
          headers: resp.headers,
          body: '',
          code: 'MAX_REDIRECTS_EXCEEDED',
          error: `MAX_REDIRECTS_EXCEEDED:${maxRedirects}`,
          ssrfBlocked: false,
          pinnedHops,
        };
      }
      try {
        currentUrl = new URL(resp.headers.location, currentUrl).href;
      } catch {
        return {
          ok: false,
          status: resp.status,
          finalUrl: currentUrl,
          redirected: true,
          durationMs: Date.now() - start,
          headers: resp.headers,
          body: '',
          code: 'REDIRECT_INVALID_URL',
          error: `REDIRECT_INVALID_URL:Malformed redirect Location "${resp.headers.location}"`,
          ssrfBlocked: true,
          pinnedHops,
        };
      }
      redirected = true;
      continue;
    }

    return {
      ok: resp.status >= 200 && resp.status < 300,
      status: resp.status,
      finalUrl: currentUrl,
      redirected,
      durationMs: Date.now() - start,
      headers: resp.headers || {},
      body: resp.body ?? '',
      code: resp.status >= 200 && resp.status < 300 ? 'EGRESS_OK' : `HTTP_${resp.status}`,
      error: null,
      ssrfBlocked: false,
      pinnedHops,
    };
  }

  return {
    ok: false,
    status: 0,
    finalUrl: currentUrl,
    redirected,
    durationMs: Date.now() - start,
    headers: {},
    body: '',
    code: 'UNEXPECTED_REDIRECT_LOOP',
    error: 'UNEXPECTED_REDIRECT_LOOP',
    ssrfBlocked: false,
    pinnedHops,
  };
}
