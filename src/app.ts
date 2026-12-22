import { Hono } from 'hono';
import { sendTelegramAiReply } from './services/telegram-reply.js';

interface TelegramUpdate {
  update_id?: number;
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

  const message = update?.message || update?.edited_message;
  const chatId = message?.chat?.id;
  const text = message?.text;

  if (chatId !== undefined) {
    void sendTelegramAiReply({ chatId, text: text ?? '' }).catch((error) => {
      console.error('Unhandled background reply error:', error);
    });
  }

  return c.text('OK');
});

export default app;
