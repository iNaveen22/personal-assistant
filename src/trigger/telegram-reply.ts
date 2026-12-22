import { task } from '@trigger.dev/sdk';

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

export const telegramReplyTask = task({
  id: 'telegram-reply',
  retry: {
    maxAttempts: 3,
  },
  run: async (payload: TelegramReplyPayload) => {
    const botToken = process.env.TELEGRAM_BOT_TOKEN;
    const geminiApiKey = process.env.GEMINI_API_KEY;

    if (!botToken) {
      throw new Error('TELEGRAM_BOT_TOKEN is missing');
    }

    let replyText = payload.text;

    if (geminiApiKey) {
      try {
        replyText = await generateReply(payload.text, geminiApiKey);
      } catch (error) {
        console.error('Gemini generateContent failed, falling back to echo:', error);
        replyText = `Echo (AI unavailable): ${payload.text}`;
      }
    } else {
      console.warn('GEMINI_API_KEY is missing; falling back to echo');
    }

    const chunks = replyText.match(/[\s\S]{1,4000}/g) ?? [replyText];

    for (const chunk of chunks) {
      const response = await fetch(
        `https://api.telegram.org/bot${botToken}/sendMessage`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            chat_id: payload.chatId,
            text: chunk,
          }),
        }
      );

      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`Telegram sendMessage failed: ${response.status} ${errorBody}`);
      }
    }

    return { ok: true, chatId: payload.chatId, chunksSent: chunks.length };
  },
});
