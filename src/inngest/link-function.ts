import { inngest } from './client.js';
import { pollDeviceToken } from '../services/clerk-device-auth.js';
import { linkChannelIdentifier } from '../services/channel-links.js';

export interface TelegramLinkRequestedEvent {
  name: 'telegram/link.requested';
  data: {
    chatId: string | number;
    telegramUserId: string;
    deviceCode: string;
    interval?: number;
    expiresIn?: number;
  };
}

async function sendTelegramMessage(chatId: string | number, text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is missing');
  }

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Telegram sendMessage failed (${res.status}): ${body}`);
  }
}

export const telegramLinkFn = inngest.createFunction(
  {
    id: 'telegram-clerk-device-link',
    idempotency: 'event.data.deviceCode',
    triggers: [{ event: 'telegram/link.requested' }],
    cancelOn: [
      {
        event: 'telegram/link.requested',
        match: 'data.telegramUserId',
      },
    ],
  },
  async ({ event, step }) => {
    const data = event.data as TelegramLinkRequestedEvent['data'];
    const { chatId, telegramUserId, deviceCode } = data;
    const expiresInSeconds = Math.max(30, Math.min(data.expiresIn ?? 600, 1800));
    let pollIntervalSeconds = Math.max(3, data.interval ?? 5);
    const deadlineMs = Date.now() + expiresInSeconds * 1000;

    let attempt = 0;

    while (Date.now() < deadlineMs) {
      attempt += 1;

      await step.sleep(`wait-poll-${attempt}`, `${pollIntervalSeconds}s`);

      const pollResult = await step.run(`poll-device-token-${attempt}`, async () => {
        return pollDeviceToken(deviceCode);
      });

      if (pollResult.status === 'pending') {
        continue;
      }

      if (pollResult.status === 'slow_down') {
        pollIntervalSeconds += 5;
        continue;
      }

      if (pollResult.status === 'approved') {
        if (!pollResult.clerkUserId) {
          await step.run('notify-missing-clerk-user', async () => {
            await sendTelegramMessage(
              chatId,
              'Sign-in succeeded, but your Clerk user ID could not be resolved. Please send /start to retry.'
            );
          });
          return { status: 'missing_subject' as const };
        }

        const clerkUserId = pollResult.clerkUserId;

        await step.run('link-channel-identifier', async () => {
          await linkChannelIdentifier({
            platform: 'telegram',
            externalUserId: telegramUserId,
            clerkUserId,
          });
        });

        await step.run('notify-linked-success', async () => {
          await sendTelegramMessage(chatId, 'Connected! Your Telegram is now linked.');
        });

        return { status: 'linked' as const, clerkUserId };
      }

      if (pollResult.status === 'denied') {
        await step.run('notify-access-denied', async () => {
          await sendTelegramMessage(
            chatId,
            'Account linking was declined. Send /start whenever you want to try again.'
          );
        });
        return { status: 'denied' as const };
      }

      if (pollResult.status === 'expired') {
        await step.run('notify-device-expired', async () => {
          await sendTelegramMessage(
            chatId,
            'That sign-in code expired. Send /start to get a fresh Clerk login link.'
          );
        });
        return { status: 'expired' as const };
      }

      await step.run('notify-poll-error', async () => {
        await sendTelegramMessage(
          chatId,
          'Could not complete Clerk sign-in due to a temporary error. Please send /start to retry.'
        );
      });
      return { status: 'error' as const, error: pollResult.error };
    }

    await step.run('notify-timeout-expired', async () => {
      await sendTelegramMessage(
        chatId,
        'Sign-in timed out before approval. Send /start to generate a new code.'
      );
    });

    return { status: 'timeout' as const };
  }
);
