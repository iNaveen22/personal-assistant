import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { channelIdentifiers } from '../db/schema.js';

export type SupportedPlatform = 'telegram';

interface LinkTokenPayload {
  clerkUserId: string;
  platform: SupportedPlatform;
  exp: number;
}

function getLinkSecret(): string {
  const secret = process.env.CHANNEL_LINK_SECRET?.trim();
  if (!secret) throw new Error('CHANNEL_LINK_SECRET is missing');
  return secret;
}

export function createChannelLinkToken(
  clerkUserId: string,
  platform: SupportedPlatform = 'telegram',
  ttlSeconds = 600
): string {
  const payload: LinkTokenPayload = {
    clerkUserId,
    platform,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getLinkSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyChannelLinkToken(token: string): LinkTokenPayload | null {
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;

  const expected = crypto
    .createHmac('sha256', getLinkSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as LinkTokenPayload;
  if (payload.exp < Math.floor(Date.now() / 1000)) return null;
  if (!payload.clerkUserId || payload.platform !== 'telegram') return null;

  return payload;
}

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

  await db
    .insert(channelIdentifiers)
    .values({
      platform: params.platform,
      externalUserId,
      clerkUserId: params.clerkUserId,
      linkedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [channelIdentifiers.platform, channelIdentifiers.externalUserId],
      set: {
        clerkUserId: params.clerkUserId,
        linkedAt: new Date(),
      },
    });
}
