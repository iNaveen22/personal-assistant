import { Hono } from 'hono';
import { tasks } from '@trigger.dev/sdk';
import type { telegramReplyTask } from './trigger/telegram-reply.js';

interface TelegramUpdate {
  message?: {
    chat?: { id?: number | string };
    text?: string;
  };
  edited_message?: {
    chat?: { id?: number | string };
    text?: string;
  };
}

const app = new Hono();

app.get('/', (c) => {
  return c.text('Hello Hono!');
});

app.get('/health', (c) => {
  return c.text('OK');
});

app.get('/marco', (c) => {
  return c.text('polo');
});

app.post('/webhook/telegram', async (c) => {
  const secretToken = c.req.header('X-Telegram-Bot-Api-Secret-Token');
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;

  // Fail closed in production if the secret is missing; set TELEGRAM_WEBHOOK_SECRET in Railway.
  if (!expectedSecret || secretToken !== expectedSecret) {
    return c.text('Unauthorized', 401);
  }

  let update: TelegramUpdate;
  try {
    update = await c.req.json<TelegramUpdate>();
  } catch {
    return c.text('Bad Request', 400);
  }

  const message = update?.message || update?.edited_message;
  const chatId = message?.chat?.id;
  const text = message?.text;

  if (chatId !== undefined && typeof text === 'string' && text.trim().length > 0) {
    try {
      await tasks.trigger<typeof telegramReplyTask>('telegram-reply', {
        chatId,
        text,
      });
    } catch (error) {
      console.error('Failed to trigger telegram-reply task:', error);
    }
  }

  return c.text('OK');
});

export default app;
