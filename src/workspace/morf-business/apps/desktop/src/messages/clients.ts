/** The business's customers that a text can be matched to: those with a phone or an email. */
import type { LocalStore } from '../data/local-store';
import type { Client } from './threads';

export async function storeClients(store: Pick<LocalStore, 'query' | 'tenantId'>): Promise<Client[]> {
  return store.query<Client>(
    `SELECT id::text AS id, name, phone_number AS phone, email_address AS email FROM clients
     WHERE organization_id = $1 AND (coalesce(phone_number, '') <> '' OR coalesce(email_address, '') <> '')`,
    [store.tenantId],
  );
}
