import {
  linkChannelIdentifier,
  resolveClerkUserId,
  verifyChannelLinkToken,
} from './channel-links.js';

export type TelegramGateResult =
  | { allowed: true; clerkUserId: string; justLinked?: boolean }
  | { allowed: false; replyText: string };

export async function gateTelegramUser(params: {
  telegramUserId: number | string;
  text: string;
  linkBaseUrl: string;
}): Promise<TelegramGateResult> {
  const externalUserId = String(params.telegramUserId);
  const trimmed = params.text.trim();

  if (trimmed.startsWith('/start ')) {
    const token = trimmed.slice('/start '.length).trim();
    const verified = verifyChannelLinkToken(token);
    if (!verified) {
      return {
        allowed: false,
        replyText: `That link code is invalid or expired. Sign in at ${params.linkBaseUrl} to generate a fresh Telegram link.`,
      };
    }

    await linkChannelIdentifier({
      platform: 'telegram',
      externalUserId,
      clerkUserId: verified.clerkUserId,
    });

    return { allowed: true, clerkUserId: verified.clerkUserId, justLinked: true };
  }

  const clerkUserId = await resolveClerkUserId('telegram', externalUserId);
  if (!clerkUserId) {
    return {
      allowed: false,
      replyText: `Your Telegram account isn't linked yet. Sign in at ${params.linkBaseUrl} and click "Connect Telegram" to authorize this bot.`,
    };
  }

  return { allowed: true, clerkUserId };
}
