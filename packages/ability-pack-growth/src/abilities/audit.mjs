/**
 * Ability: `growth.audit` (v1.0.0)
 *
 * 100% Deterministic (0 LLM tokens), Read-Only website discovery & technical audit.
 * Supports both live HTTP/DNS auditing and deterministic offline HTML snapshot auditing.
 */
import dns from 'node:dns/promises';
import { sha256Hex } from '../pack-schema.mjs';
import { pinnedPublicHttpFetch } from '../security.mjs';

export const ABILITY_ID = 'growth.audit';
export const ABILITY_VERSION = '1.0.0';

function normalizeDomain(raw) {
  return String(raw || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
}

function extractTag(html, regex) {
  const m = regex.exec(html);
  return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}

function extractMeta(html, attrName, attrValue) {
  const re1 = new RegExp(
    `<meta[^>]*${attrName}=["']${attrValue}["'][^>]*content=["']([^"']*)["'][^>]*>`,
    'i',
  );
  const re2 = new RegExp(
    `<meta[^>]*content=["']([^"']*)["'][^>]*${attrName}=["']${attrValue}["'][^>]*>`,
    'i',
  );
  return extractTag(html, re1) ?? extractTag(html, re2);
}

function extractLinks(html, baseUrl) {
  const hrefs = [];
  const re = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith('mailto:') || raw.startsWith('tel:') || raw.startsWith('javascript:')) {
      continue;
    }
    try {
      const resolved = new URL(raw, baseUrl).href;
      hrefs.push(resolved);
    } catch {
      hrefs.push(raw);
    }
  }
  return [...new Set(hrefs)];
}

export function parseHtmlMetadata(html, baseUrl) {
  const title = extractTag(html, /<title[^>]*>([\s\S]*?)<\/title>/i);
  const description = extractMeta(html, 'name', 'description');
  const viewport = extractMeta(html, 'name', 'viewport');
  const robotsMeta = extractMeta(html, 'name', 'robots');
  const ogTitle = extractMeta(html, 'property', 'og:title');
  const ogDescription = extractMeta(html, 'property', 'og:description');
  const ogImage = extractMeta(html, 'property', 'og:image');
  const twitterCard = extractMeta(html, 'name', 'twitter:card');
  const canonical =
    extractTag(html, /<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["'][^>]*>/i) ??
    extractTag(html, /<link[^>]*href=["']([^"']+)["'][^>]*rel=["']canonical["'][^>]*>/i);

  const h1Matches = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) =>
    m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
  );

  const jsonLdBlocks = [];
  const ldRe = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch;
  while ((ldMatch = ldRe.exec(html)) !== null) {
    try {
      const parsed = JSON.parse(ldMatch[1].trim());
      jsonLdBlocks.push(parsed['@type'] || (Array.isArray(parsed['@graph']) ? 'Graph' : 'Unknown'));
    } catch {
      jsonLdBlocks.push('INVALID_JSON_LD');
    }
  }

  const links = extractLinks(html, baseUrl);
  const baseHost = new URL(baseUrl).hostname;
  const internalLinks = links.filter((u) => {
    try {
      return new URL(u).hostname === baseHost;
    } catch {
      return false;
    }
  });
  const externalLinks = links.filter((u) => !internalLinks.includes(u));

  const visibleText = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    title,
    titleLength: title ? title.length : 0,
    description,
    descriptionLength: description ? description.length : 0,
    viewport,
    robotsMeta,
    canonical,
    ogTitle,
    ogDescription,
    ogImage,
    twitterCard,
    h1Count: h1Matches.length,
    h1Text: h1Matches.slice(0, 3),
    jsonLdTypes: jsonLdBlocks,
    internalLinkCount: internalLinks.length,
    externalLinkCount: externalLinks.length,
    internalLinks: internalLinks.slice(0, 50),
    wordCount: visibleText ? visibleText.split(' ').length : 0,
    visibleTextSample: visibleText.slice(0, 4000),
  };
}

async function fetchWithTimeout(url, timeoutMs = 8000, method = 'GET', { resolveDnsFn = null } = {}) {
  return pinnedPublicHttpFetch(url, { timeoutMs, method, resolveDnsFn });
}

export function buildAuditFindings({ domain, status, metadata, crawlerAccess, securityHeaders, brokenLinks }) {
  const findings = [];
  const push = (code, severity, title, detail, category = 'technical') => {
    findings.push({
      evidenceId: `audit:${domain}:${code}`,
      code,
      severity,
      category,
      title,
      detail,
      permissionAction: 'production_mutation',
      requiresApproval: true,
    });
  };

  if (status === 0 || status >= 400) {
    push('HTTP_UNREACHABLE', 'critical', `Homepage returned HTTP ${status}`, `Unable to fetch https://${domain}/ cleanly.`);
    return findings;
  }

  if (!metadata.title) {
    push('MISSING_TITLE', 'high', 'Missing <title> tag', 'Pages without a title tag lose search click-through and entity clarity.', 'seo');
  } else if (metadata.titleLength < 20 || metadata.titleLength > 65) {
    push('SUBOPTIMAL_TITLE_LENGTH', 'low', 'Suboptimal <title> length', `Title is ${metadata.titleLength} chars (recommended 20–65).`, 'seo');
  }

  if (!metadata.description) {
    push('MISSING_META_DESCRIPTION', 'high', 'Missing meta description', 'Add a concise 120–160 char meta description to improve organic CTR.', 'seo');
  } else if (metadata.descriptionLength < 70 || metadata.descriptionLength > 165) {
    push('SUBOPTIMAL_META_DESCRIPTION', 'low', 'Suboptimal meta description length', `Meta description is ${metadata.descriptionLength} chars (recommended 70–165).`, 'seo');
  }

  if (!metadata.canonical) {
    push('MISSING_CANONICAL', 'medium', 'Missing canonical link tag', 'Declare <link rel="canonical"> to prevent duplicate-URL indexing splits.', 'seo');
  }

  if (metadata.h1Count === 0) {
    push('MISSING_H1', 'medium', 'Missing <h1> heading', 'Primary page has no <h1> heading for search and AI parsers.', 'seo');
  } else if (metadata.h1Count > 1) {
    push('MULTIPLE_H1', 'low', 'Multiple <h1> headings detected', `Found ${metadata.h1Count} <h1> elements; prefer one primary heading.`, 'seo');
  }

  if (!metadata.ogTitle || !metadata.ogDescription || !metadata.ogImage) {
    push('INCOMPLETE_OPEN_GRAPH', 'medium', 'Incomplete Open Graph social tags', 'Ensure og:title, og:description, and og:image are present for social/AI previews.', 'distribution');
  }

  if (metadata.jsonLdTypes.length === 0) {
    push('MISSING_JSON_LD', 'medium', 'No JSON-LD structured data found', 'Add Organization / SoftwareApplication JSON-LD to strengthen AI discovery & entity graphs.', 'ai_discovery');
  } else if (metadata.jsonLdTypes.includes('INVALID_JSON_LD')) {
    push('INVALID_JSON_LD', 'high', 'Malformed JSON-LD structured data', 'At least one application/ld+json block failed JSON.parse().', 'ai_discovery');
  }

  if (metadata.robotsMeta && /noindex/i.test(metadata.robotsMeta)) {
    push('NOINDEX_ACTIVE', 'critical', 'Page has noindex directive', `robots meta tag is "${metadata.robotsMeta}".`, 'indexing');
  }

  if (!crawlerAccess.robotsTxtPresent) {
    push('MISSING_ROBOTS_TXT', 'medium', 'Missing /robots.txt', 'Publish robots.txt with explicit sitemap and AI crawler directives.', 'crawl');
  } else if (crawlerAccess.disallowsAll) {
    push('ROBOTS_DISALLOW_ALL', 'critical', 'robots.txt disallows all crawlers', 'Found "Disallow: /" under User-agent: *.', 'crawl');
  }

  if (!crawlerAccess.sitemapPresent) {
    push('MISSING_SITEMAP', 'medium', 'Missing /sitemap.xml', 'Publish sitemap.xml to accelerate indexing and discovery.', 'indexing');
  }

  if (!crawlerAccess.llmsTxtPresent) {
    push('MISSING_LLMS_TXT', 'low', 'Missing /llms.txt for AI discovery', 'Publishing /llms.txt gives AI agents a canonical, structured product & evidence map.', 'ai_discovery');
  }

  if (securityHeaders.hsts === false) {
    push('MISSING_HSTS', 'low', 'Missing Strict-Transport-Security header', 'Enable HSTS for transport integrity.', 'technical');
  }

  if (brokenLinks.length > 0) {
    push(
      'BROKEN_INTERNAL_LINKS',
      'high',
      `${brokenLinks.length} broken link(s) detected`,
      brokenLinks.map((b) => `${b.url} (HTTP ${b.status})`).join(', '),
      'linking',
    );
  }

  return findings;
}

/**
 * Execute `growth.audit` deterministically (0 LLM tokens).
 */
export async function runGrowthAudit({
  domain = '',
  timeoutMs = 8000,
  maxLinksToCheck = 5,
  htmlSnapshot = null,
  robotsSnapshot = null,
  sitemapPresentSnapshot = null,
  llmsTxtSnapshot = null,
} = {}) {
  const cleanDomain = normalizeDomain(domain);
  if (!cleanDomain) {
    throw new Error('growth.audit requires a non-empty domain');
  }
  const baseUrl = `https://${cleanDomain}/`;
  const start = Date.now();

  // Offline / deterministic snapshot mode (used in unit tests & reproducible benchmarks)
  if (typeof htmlSnapshot === 'string') {
    const metadata = parseHtmlMetadata(htmlSnapshot, baseUrl);
    const robotsText = typeof robotsSnapshot === 'string' ? robotsSnapshot : '';
    const crawlerAccess = {
      robotsTxtPresent: typeof robotsSnapshot === 'string' && robotsSnapshot.length > 0,
      disallowsAll: /user-agent:\s*\*\s*[\r\n]+disallow:\s*\/\s*$/im.test(robotsText),
      sitemapPresent: Boolean(sitemapPresentSnapshot),
      llmsTxtPresent: typeof llmsTxtSnapshot === 'string' && llmsTxtSnapshot.length > 0,
    };
    // A saved HTML file carries no response headers, so they are unknown, not present.
    const securityHeaders = { hsts: null, csp: null, xContentTypeOptions: null };
    const brokenLinks = [];
    const findings = buildAuditFindings({
      domain: cleanDomain,
      status: 200,
      metadata,
      crawlerAccess,
      securityHeaders,
      brokenLinks,
    });
    const output = {
      domain: cleanDomain,
      mode: 'snapshot',
      status: 200,
      finalUrl: baseUrl,
      redirected: false,
      dns: { a: ['snapshot'], ns: ['snapshot'] },
      securityHeaders,
      crawlerAccess,
      metadata,
      brokenLinks,
      findings,
      htmlSha256: sha256Hex(htmlSnapshot),
      tokensUsed: 0,
      durationMs: Date.now() - start,
    };
    return { ...output, evidenceHash: sha256Hex(output) };
  }

  // Live read-only mode
  const [aRecords, nsRecords, homeRes, robotsRes, sitemapRes, llmsRes] = await Promise.all([
    dns.resolve4(cleanDomain).catch(() => []),
    dns.resolveNs(cleanDomain).catch(() => []),
    fetchWithTimeout(baseUrl, timeoutMs, 'GET'),
    fetchWithTimeout(`https://${cleanDomain}/robots.txt`, timeoutMs, 'GET'),
    fetchWithTimeout(`https://${cleanDomain}/sitemap.xml`, timeoutMs, 'HEAD'),
    fetchWithTimeout(`https://${cleanDomain}/llms.txt`, timeoutMs, 'HEAD'),
  ]);

  const metadata = homeRes.ok ? parseHtmlMetadata(homeRes.body, homeRes.finalUrl || baseUrl) : {
    title: null,
    titleLength: 0,
    description: null,
    descriptionLength: 0,
    viewport: null,
    robotsMeta: null,
    canonical: null,
    ogTitle: null,
    ogDescription: null,
    ogImage: null,
    twitterCard: null,
    h1Count: 0,
    h1Text: [],
    jsonLdTypes: [],
    internalLinkCount: 0,
    externalLinkCount: 0,
    internalLinks: [],
    wordCount: 0,
    visibleTextSample: '',
  };

  const robotsBody = robotsRes.ok ? robotsRes.body : '';
  const crawlerAccess = {
    robotsTxtPresent: robotsRes.ok && robotsRes.status === 200,
    disallowsAll: /user-agent:\s*\*\s*[\r\n]+disallow:\s*\/\s*$/im.test(robotsBody),
    sitemapPresent: sitemapRes.ok && sitemapRes.status === 200,
    llmsTxtPresent: llmsRes.ok && llmsRes.status === 200,
  };

  const securityHeaders = {
    hsts: Boolean(homeRes.headers['strict-transport-security']),
    csp: Boolean(homeRes.headers['content-security-policy']),
    xContentTypeOptions: Boolean(homeRes.headers['x-content-type-options']),
  };

  const linksToProbe = metadata.internalLinks.slice(0, Math.max(0, maxLinksToCheck));
  const linkChecks = await Promise.all(
    linksToProbe.map(async (url) => {
      const r = await fetchWithTimeout(url, Math.min(timeoutMs, 5000), 'HEAD');
      return { url, status: r.status, ok: r.ok || r.status === 405 };
    }),
  );
  const brokenLinks = linkChecks.filter((l) => !l.ok);

  const findings = buildAuditFindings({
    domain: cleanDomain,
    status: homeRes.status,
    metadata,
    crawlerAccess,
    securityHeaders,
    brokenLinks,
  });

  const output = {
    domain: cleanDomain,
    mode: 'live',
    status: homeRes.status,
    error: homeRes.error,
    finalUrl: homeRes.finalUrl,
    redirected: homeRes.redirected,
    responseMs: homeRes.durationMs,
    dns: { a: aRecords.sort(), ns: nsRecords.sort() },
    securityHeaders,
    crawlerAccess,
    metadata,
    brokenLinks,
    findings,
    htmlSha256: homeRes.body ? sha256Hex(homeRes.body) : null,
    tokensUsed: 0,
    durationMs: Date.now() - start,
  };

  return {
    ...output,
    evidenceHash: sha256Hex(output),
  };
}
