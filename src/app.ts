import { Hono } from 'hono';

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

  if (chatId !== undefined && typeof text === 'string' && text.length > 0) {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;

    if (!botToken) {
      console.error('TELEGRAM_BOT_TOKEN is missing');
      return c.text('OK');
    }

    try {
      const response = await fetch(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            chat_id: chatId,
            text,
          }),
        }
      );

      if (!response.ok) {
        const errorBody = await response.text();
        console.error('Telegram sendMessage failed:', response.status, errorBody);
      }
    } catch (error) {
      console.error('Error sending message to Telegram:', error);
    }
  }

  return c.text('OK');
});

export default app;
