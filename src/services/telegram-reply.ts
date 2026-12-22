interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
}

export interface TelegramReplyPayload {
  chatId: number | string;
  text: string;
}

const GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_ATTEMPTS = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

async function sendTelegramChunks(botToken: string, chatId: number | string, text: string): Promise<void> {
  const chunks = text.match(/[\s\S]{1,4000}/g) ?? [text];

  for (const chunk of chunks) {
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
      throw new Error(`Telegram sendMessage failed: ${response.status} ${errorBody}`);
    }
  }
}

export async function sendTelegramAiReply(payload: TelegramReplyPayload): Promise<void> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const geminiApiKey = process.env.GEMINI_API_KEY;

  if (!botToken) {
    console.error('TELEGRAM_BOT_TOKEN is missing');
    return;
  }

  let replyText = `Echo: ${payload.text}`;

  if (geminiApiKey) {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        replyText = await generateReply(payload.text, geminiApiKey);
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        console.error(`Gemini attempt ${attempt}/${MAX_ATTEMPTS} failed:`, error);
        if (attempt < MAX_ATTEMPTS) {
          await sleep(500 * 2 ** (attempt - 1));
        }
      }
    }

    if (lastError !== undefined) {
      replyText = `Echo (AI unavailable): ${payload.text}`;
    }
  }

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await sendTelegramChunks(botToken, payload.chatId, replyText);
      return;
    } catch (error) {
      console.error(`Telegram send attempt ${attempt}/${MAX_ATTEMPTS} failed:`, error);
      if (attempt < MAX_ATTEMPTS) {
        await sleep(500 * 2 ** (attempt - 1));
      }
    }
  }
}
