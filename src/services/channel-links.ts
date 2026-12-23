import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { channelIdentifiers } from '../db/schema.js';

export type SupportedPlatform = 'telegram';

export async function resolveClerkUserId(
  platform: SupportedPlatform,
  externalUserId: string
): Promise<string | null> {
  const rows = await db
    .select({ clerkUserId: channelIdentifiers.clerkUserId })
    .from(channelIdentifiers)
    .where(
      and(
        eq(channelIdentifiers.platform, platform),
        eq(channelIdentifiers.externalUserId, String(externalUserId))
      )
    )
    .limit(1);

  return rows[0]?.clerkUserId ?? null;
}

export async function linkChannelIdentifier(params: {
  platform: SupportedPlatform;
  externalUserId: string;
  clerkUserId: string;
}): Promise<void> {
  const externalUserId = String(params.externalUserId);
  const now = new Date();

  await db
    .insert(channelIdentifiers)
    .values({
      platform: params.platform,
      externalUserId,
      clerkUserId: params.clerkUserId,
      linkedAt: now,
    })
    .onConflictDoUpdate({
      target: [channelIdentifiers.platform, channelIdentifiers.externalUserId],
      set: {
        clerkUserId: params.clerkUserId,
        linkedAt: now,
      },
    });
}
