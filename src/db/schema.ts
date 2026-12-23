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

export const pendingDeviceLinks = pgTable(
  'pending_device_links',
  {
    platform: text('platform').notNull().default('telegram'),
    externalUserId: text('external_user_id').notNull(),
    deviceCode: text('device_code').notNull(),
    userCode: text('user_code').notNull(),
    status: text('status').notNull().default('pending'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('pending_device_links_platform_external_uidx').on(
      table.platform,
      table.externalUserId
    ),
    index('pending_device_links_expires_idx').on(table.expiresAt),
  ]
);


export type ChannelIdentifier = typeof channelIdentifiers.$inferSelect;
export type NewChannelIdentifier = typeof channelIdentifiers.$inferInsert;
