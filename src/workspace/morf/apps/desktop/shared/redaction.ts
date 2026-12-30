/** Complete-text redaction for UI history/metadata, also used by the stream filter. */
export function redactSensitiveText(input: string, secrets: readonly string[] = []): string {
  let value = input;
  for (const secret of secrets) if (secret.length >= 4) value = value.split(secret).join('[REDACTED]');
  return value
    .replace(/\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{12,}|[sr]k_(?:live|test)_[A-Za-z0-9]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpr]-[A-Za-z0-9-]{12,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/((?:[\w.-]*(?:token|secret|password|credential|api[_-]?key)[\w.-]*)["']?\s*[=:]\s*["']?)[^\s,"';}]+/gi, '$1[REDACTED]')
    .replace(/((?:Bearer|Basic)\s+)[A-Za-z0-9_+/.=-]+/gi, '$1[REDACTED]')
    .replace(/(\w+:\/\/)[^\s/@:]+:[^\s/@]+@/g, '$1[REDACTED]@');
}
