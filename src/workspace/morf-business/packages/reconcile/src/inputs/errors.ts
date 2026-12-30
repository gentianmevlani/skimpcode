export type InputFileErrorCode =
  | 'too_large' | 'malformed_csv' | 'too_many_rows' | 'too_many_columns' | 'cell_too_long'
  | 'encrypted_or_legacy_workbook' | 'unsupported_workbook' | 'malformed_workbook';

/** A file that cannot be read. Messages are fixed text: no cell contents, no file contents. */
export class InputFileError extends Error {
  constructor(readonly code: InputFileErrorCode, message: string) {
    super(message);
    this.name = 'InputFileError';
  }
}

/** Reader limits. Exceeding one refuses the file instead of truncating it. */
export const LIMITS = {
  fileBytes: 20 * 1024 * 1024,
  rows: 200_000,
  columns: 512,
  cellChars: 32_767,
  sheets: 50,
  zipEntries: 10_000,
  inflatedBytes: 256 * 1024 * 1024,
} as const;
