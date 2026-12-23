import { boolean, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

/**
 * A copy of this application's organization's users, from b1-auth's
 * `GET /api/user-directory` (B1-2037). Screens join it in SQL to show, sort and
 * filter by user names, instead of asking b1-auth per record.
 *
 * - **The sync owns the rows and the columns below.** Only the framework's sync
 *   (`syncAuthUsers`, the `auth-users/sync` server action) inserts rows or
 *   changes these columns; the trigger the migration adds rejects anyone else
 *   doing so, and every delete. A user who leaves the organization is not
 *   deleted: the sync sets `deleted`, so old records keep their names.
 * - **Your own columns are yours.** Add them here, nullable or with a default
 *   (the sync inserts only its own columns), and generate a migration as usual.
 *   The application may update them; the sync never touches them.
 */
export const authUsers = pgTable('auth_users', {
  /** b1-auth's user id: the value "created by" and owner columns hold. */
  id: text('id').primaryKey(),
  displayName: text('display_name').notNull(),
  /** The user's email in b1-auth. Empty only if the auth server sends none. */
  email: text('email'),
  /** False for an account blocked in b1-auth. */
  active: boolean('active').notNull().default(true),
  /** True once the user is no longer in the organization. The row stays. */
  deleted: boolean('deleted').notNull().default(false),
  /** When b1-auth last changed the user record. */
  sourceUpdatedAt: timestamp('source_updated_at', { withTimezone: true }),
  /** When the sync last wrote this row. */
  syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow()
});
