import { openAsBlob } from 'node:fs';
import { extname } from 'node:path';

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.aac': 'audio/aac',
};

// Electron's file: fetch drops Range and Content-Length. Chromium then treats
// local recordings like unbounded live streams and seeks back to frame zero.
export async function serveRecording(file: string, request: Request): Promise<Response> {
  const headers = new Headers({
    'Access-Control-Allow-Origin': '*',
    'Accept-Ranges': 'bytes',
    'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
  });
  try {
    const blob = await openAsBlob(file);
    const size = blob.size;
    const range = request.headers.get('Range');
    let start = 0, end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
      start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]));
      if (match?.[1] && match[2]) end = Math.min(end, Number(match[2]));
      if (!Number.isSafeInteger(start) || start > end) {
        headers.set('Content-Range', `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    headers.set('Content-Length', String(end - start + 1));
    const body = request.method === 'HEAD' ? null : blob.slice(start, end + 1);
    return new Response(body, { status: range ? 206 : 200, headers });
  } catch {
    return new Response('Recording unavailable', { status: 404, headers });
  }
}
