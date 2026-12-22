import { Hono } from 'hono';
import { serve } from 'inngest/hono';
import { inngest } from './inngest/client.js';
import { telegramReplyFn } from './inngest/function.js';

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

app.get('/', (c) => c.text('Hello Hono!'));
app.get('/health', (c) => c.text('OK'));
app.get('/marco', (c) => c.text('polo'));

// Inngest endpoint — Inngest Cloud / Dev Server calls this to run functions
app.on(
  ['GET', 'POST', 'PUT'],
  '/api/inngest',
  serve({
    client: inngest,
    functions: [telegramReplyFn],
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

  const message = update?.message || update?.edited_message;
  const chatId = message?.chat?.id;
  const text = message?.text ?? '';

  if (chatId !== undefined) {
    await inngest.send({
      name: 'telegram/message.received',
      data: { chatId, text },
    });
  }

  return c.text('OK');
});

export default app;
