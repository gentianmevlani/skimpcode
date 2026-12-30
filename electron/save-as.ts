import { writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const WHY: Readonly<Record<string, string>> = {
  EACCES: 'You are not allowed to save in that folder.', EPERM: 'You are not allowed to save in that folder.', EROFS: 'That disk can only be read.',
  ENOSPC: 'This disk is full.', ENOENT: 'That folder is no longer there.', EISDIR: 'A folder has that name.',
};

/** Saves `text` where the owner picks. A place that cannot be written gives a reason and another pick; the text is not lost. */
export async function saveAs(text: string, on: {
  readonly pick: () => Promise<string | null>;
  /** Says what went wrong; true to pick again. */
  readonly sorry: (message: string, detail: string) => Promise<boolean>;
  readonly write?: (file: string, text: string) => void;
}): Promise<string | null> {
  for (;;) {
    const file = await on.pick();
    if (!file) return null;
    try {
      (on.write ?? writeFileSync)(file, text);
      return file;
    } catch (err) {
      const why = WHY[(err as NodeJS.ErrnoException).code ?? ''] ?? 'That place did not accept the file.';
      if (!await on.sorry(`“${basename(file)}” was not saved`, `${why} Your report is still here: choose another place.`)) return null;
    }
  }
}
