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

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

const GEMINI_MODEL = 'gemini-2.5-flash';

async function generateReply(prompt: string, apiKey: string): Promise<string> {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: prompt }],
          },
        ],
        systemInstruction: {
          parts: [
            {
              text: 'You are a helpful Telegram assistant. Keep answers clear, concise, and plain text friendly.',
            },
          ],
        },
      }),
    }
  );

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Gemini API ${response.status}: ${errorBody}`);
  }

  const data = (await response.json()) as GeminiResponse;
  const reply = data.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('')
    .trim();

  if (!reply) {
    throw new Error('Gemini returned an empty response');
  }

  return reply;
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
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const geminiApiKey = process.env.GEMINI_API_KEY;

    if (!botToken) {
      console.error('TELEGRAM_BOT_TOKEN is missing');
      return c.text('OK');
    }

    let replyText = text;

    if (geminiApiKey) {
      try {
        replyText = await generateReply(text, geminiApiKey);
      } catch (error) {
        console.error('Gemini generateContent failed, falling back to echo:', error);
        replyText = `Echo (AI unavailable): ${text}`;
      }
    } else {
      console.warn('GEMINI_API_KEY is missing; falling back to echo');
    }

    // Telegram sendMessage hard cap is 4096 characters.
    const chunks = replyText.match(/[\s\S]{1,4000}/g) ?? [replyText];

    for (const chunk of chunks) {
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
              text: chunk,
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
  }

  return c.text('OK');
});

export default app;
