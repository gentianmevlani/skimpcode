/** My Business's own channels; Morf's connected-apps, Square and file channels keep their names. */
export const BUSINESS = {
  readMessages: 'my-business:read-messages',
  readCalls: 'my-business:read-calls',
  readMail: 'my-business:read-mail',
  readWhatsApp: 'my-business:read-whatsapp',
  pickMessages: 'my-business:pick-messages',
  sendMessage: 'my-business:send-message',
  sendInvoiceMail: 'my-business:send-invoice-mail',
  sendCommsMail: 'my-business:send-comms-mail',
  openFullDiskAccess: 'my-business:full-disk-access',
  readDocument: 'my-business:read-document',
  listDocuments: 'my-business:list-documents',
  draftDocument: 'my-business:draft-document',
  exportDocument: 'my-business:export-document',
} as const;
export const DOCUMENTS_CHANGED = 'my-business:documents-changed';
