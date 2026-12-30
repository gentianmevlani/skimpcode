// Adapted from Morf terminal-redaction.ts at b662b1795.
import { StringDecoder } from 'node:string_decoder';
import { redactSensitiveText } from '../src/workspace/morf/apps/desktop/shared/redaction.js';

/** Incremental UTF-8/ANSI normalizer. An unfinished token never crosses IPC. */
export class TerminalRedactor {
  private decoder = new StringDecoder('utf8');
  private state: 'text' | 'escape' | 'csi' | 'osc' | 'osc-escape' = 'text';
  private token = '';
  private context = '';
  private oversized = false;
  private pem = false;
  private quotedSecret: '"' | "'" | null = null;
  private readonly secrets: string[];
  constructor(secrets: readonly string[] = []) { this.secrets = [...new Set(secrets.flatMap(s => [s, ...s.split(/\s+/)]).filter(s => s.length >= 4))].sort((a, b) => b.length - a.length); }
  addSecret(value: string): void { if (value.length >= 4 && !this.secrets.includes(value)) this.secrets.push(value); }
  private redact(value: string): string {
    const raw = value;
    const followsSecret = /(?:bearer|basic|token|api[_-]?key|secret|password|credential)[\s=:"']*$/i.test(this.context);
    if (this.quotedSecret) {
      value = '[REDACTED]';
      if (raw.includes(this.quotedSecret)) this.quotedSecret = null;
    } else if (this.pem || followsSecret) {
      value = '[REDACTED]';
      if ((raw[0] === '"' || raw[0] === "'") && !raw.slice(1).includes(raw[0])) this.quotedSecret = raw[0];
    }
    else {
      value = redactSensitiveText(value, this.secrets);
      const quoted = raw.match(/(?:[\w.-]*(?:token|secret|password|credential|api[_-]?key)[\w.-]*)["']?[=:](["'])([^"']*)$/i);
      if (quoted) this.quotedSecret = quoted[1] as '"' | "'";
    }
    this.context = (this.context + raw).slice(-256);
    if (/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.test(this.context)) this.pem = true;
    if (/-----END (?:[A-Z]+ )?PRIVATE KEY-----/.test(this.context)) { this.pem = false; this.context = ''; }
    return value;
  }
  private plain(text: string): string {
    let output = '';
    for (const char of text) {
      if (this.state === 'escape') { this.state = char === '[' ? 'csi' : char === ']' ? 'osc' : 'text'; continue; }
      if (this.state === 'csi') { if (char >= '@' && char <= '~') this.state = 'text'; continue; }
      if (this.state === 'osc') { if (char === '\x07') this.state = 'text'; else if (char === '\x1b') this.state = 'osc-escape'; continue; }
      if (this.state === 'osc-escape') { this.state = char === '\\' ? 'text' : 'osc'; continue; }
      if (char === '\x1b') { this.state = 'escape'; continue; }
      if (char === '\u009b') { this.state = 'csi'; continue; }
      if (char === '\u009d') { this.state = 'osc'; continue; }
      if (char < ' ' && !'\n\r\t'.includes(char)) continue;
      if (/\s/.test(char)) {
        if (!this.oversized) output += this.redact(this.token);
        this.token = ''; this.oversized = false;
        output += char === '\r' ? '\n' : char;
        this.context = (this.context + char).slice(-256);
      } else if (!this.oversized) {
        this.token += char;
        if (this.token.length > 65536) { output += '[REDACTED: overlong output token]'; this.token = ''; this.oversized = true; }
      }
    }
    return output;
  }
  push(chunk: Buffer | string): string { return this.plain(typeof chunk === 'string' ? chunk : this.decoder.write(chunk)); }
  finish(): string {
    const output = this.plain(this.decoder.end()) + (this.oversized ? '' : this.redact(this.token));
    this.token = ''; this.oversized = false; return output;
  }
}
