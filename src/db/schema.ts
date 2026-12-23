import { pgTable, text, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';

export const channelIdentifiers = pgTable(
  'channel_identifiers',
  {
    platform: text('platform').notNull().default('telegram'),
    externalUserId: text('external_user_id').notNull(),
    clerkUserId: text('clerk_user_id').notNull(),
    linkedAt: timestamp('linked_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('channel_identifiers_platform_external_uidx').on(
      table.platform,
      table.externalUserId
    ),
    index('channel_identifiers_clerk_user_idx').on(table.clerkUserId),
  ]
);

export type ChannelIdentifier = typeof channelIdentifiers.$inferSelect;
export type NewChannelIdentifier = typeof channelIdentifiers.$inferInsert;
