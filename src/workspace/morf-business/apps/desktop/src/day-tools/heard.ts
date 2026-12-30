/**
 * Whether one of the day tools (day-tools/intent.ts) claims the words, without opening anything. Pure: only the tools'
 * own hearers, so the Option-Space panel can tell the words belong on the desktop and hand them over there
 * (desktop-canvas/answer-match.ts). Before this, "read my whiteboard" at the panel went to the general session and came
 * back "Building new software is not open yet" (real app, 2026-11-17). The shop manual's questions need its saved entries,
 * which live with the desktop, so only opening the manual and teaching it are heard here.
 */
import { closingRequest } from '../closing/hear';
import { jobPhotosRequest } from '../job-photos/hear';
import { manualRequest } from '../manual/hear';
import { messagesRequest } from '../messages/hear';
import { nicknameRequest } from '../nicknames/hear';
import { paperRequest } from '../paper/hear';
import { tableCountRequest } from '../table-count/hear';
import { wallRequest } from '../wall/hear';

export function dayToolHeard(words: string): boolean {
  if (paperRequest(words) || tableCountRequest(words) || wallRequest(words) || jobPhotosRequest(words) || messagesRequest(words)) return true;
  if (nicknameRequest(words)) return true;
  const manual = manualRequest(words, []);
  if (manual?.kind === 'open' || manual?.kind === 'save') return true;
  return closingRequest(words);
}
