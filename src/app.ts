import { Hono } from 'hono';
import { serve } from 'inngest/hono';
import { verifyToken } from '@clerk/backend';
import { inngest } from './inngest/client.js';
import { telegramReplyFn } from './inngest/function.js';
import { telegramLinkFn } from './inngest/link-function.js';

import { extractTelegramAttachments } from './services/telegram-files.js';
import { gateTelegramUser } from './services/telegram-auth-guard.js';

interface TelegramDocument {
  file_id?: string;
  file_name?: string;
  mime_type?: string;
}

interface TelegramUser {
  id?: number | string;
}

interface TelegramChat {
  id?: number | string;
  type?: 'private' | 'group' | 'supergroup' | 'channel' | string;
}

interface TelegramMessage {
  from?: TelegramUser;
  chat?: TelegramChat;
  text?: string;
  caption?: string;
  document?: TelegramDocument;
}

interface TelegramUpdate {
  update_id?: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
}

interface TelegramInlineButton {
  text: string;
  url: string;
}

const app = new Hono();

const MAX_SEEN_UPDATES = 2000;
const seenUpdates = new Set<number>();

function recordUpdateId(updateId?: number): boolean {
  if (typeof updateId !== 'number') return true;
  if (seenUpdates.has(updateId)) return false;

  seenUpdates.add(updateId);
  if (seenUpdates.size > MAX_SEEN_UPDATES) {
    const oldest = seenUpdates.values().next().value;
    if (oldest !== undefined) seenUpdates.delete(oldest);
  }
  return true;
}

async function sendTelegramReply(
  chatId: number | string,
  text: string,
  replyMarkup?: { inline_keyboard: TelegramInlineButton[][] }
): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;

  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }),
  });
}

async function getVerifiedClerkUserId(authHeader?: string): Promise<string | null> {
  if (!authHeader?.startsWith('Bearer ')) return null;
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) return null;

  const token = authHeader.slice(7).trim();
  if (!token) return null;

  try {
    const payload = await verifyToken(token, { secretKey });
    return payload.sub ?? null;
  } catch {
    return null;
  }
}

app.get('/', (c) => c.text('Hello Hono!'));
app.get('/health', (c) => c.text('OK'));
app.get('/marco', (c) => c.text('polo'));

app.get('/api/auth/me', async (c) => {
  const clerkUserId = await getVerifiedClerkUserId(c.req.header('Authorization'));
  if (!clerkUserId) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  return c.json({ clerkUserId });
});

app.on(
  ['GET', 'POST', 'PUT'],
  '/api/inngest',
  serve({
    client: inngest,
    functions: [telegramReplyFn, telegramLinkFn],
  })
);

app.post('/webhook/telegram', async (c) => {
  const secretToken = c.req.header('X-Telegram-Bot-Api-Secret-Token');
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;

  if (!expectedSecret || secretToken !== expectedSecret) {
    return c.text('Unauthorized', 401);
  }

  let update: TelegramUpdate;
  try {
    update = await c.req.json<TelegramUpdate>();
  } catch {
    return c.text('Bad Request', 400);
  }

  if (!recordUpdateId(update.update_id)) {
    return c.text('OK');
  }

  const message = update.message ?? update.edited_message;
  const chatId = message?.chat?.id;
  const chatType = message?.chat?.type;
  const fromUserId = message?.from?.id;

  if (chatType !== 'private') {
    return c.text('OK');
  }

  if (chatId !== undefined && fromUserId !== undefined) {
    const text = message?.caption ?? message?.text ?? '';

    const gate = await gateTelegramUser({
      telegramUserId: String(fromUserId),
      text,
    });

    if (!gate.allowed) {
      if (gate.replyText) {
        const inlineKeyboard =
          gate.needsLink && gate.verificationUrl
            ? {
                inline_keyboard: [[{ text: 'Sign in with Clerk', url: gate.verificationUrl }]],
              }
            : undefined;

        await sendTelegramReply(chatId, gate.replyText, inlineKeyboard);
      }

      if (gate.needsLink && gate.deviceAuth) {
        await inngest.send({
          name: 'telegram/link.requested',
          data: {
            chatId,
            telegramUserId: String(fromUserId),
            deviceCode: gate.deviceAuth.device_code,
            interval: gate.deviceAuth.interval,
            expiresIn: gate.deviceAuth.expires_in,
          },
        });
      }

      return c.text('OK');
    }

    if (!gate.clerkUserId) {
      return c.text('OK');
    }

    const attachments = extractTelegramAttachments(message);
    const firstDoc = attachments.find((a) => a.kind === 'document');

    await inngest.send({
      name: 'telegram/message.received',
      data: {
        clerkUserId: gate.clerkUserId,
        telegramUserId: String(fromUserId),
        chatId,
        text,
        attachments,
        document: firstDoc
          ? { fileId: firstDoc.id, fileName: firstDoc.fileName }
          : undefined,
      },
    });
  }

  return c.text('OK');
});

export default app;
