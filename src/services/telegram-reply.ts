interface TelegramPart {
  text: string;
}

interface TelegramTurn {
  role: 'user' | 'model';
  parts: TelegramPart[];
}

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
const MAX_HISTORY_TURNS = 12;

// Per-chat memory (resets on Railway restart/redeploy)
const conversations = new Map<string, TelegramTurn[]>();

async function sendTelegramMessage(botToken: string, chatId: number | string, text: string) {
  const chunks = text.match(/[\s\S]{1,4000}/g) ?? [text];

  for (const chunk of chunks) {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: chunk,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Telegram sendMessage ${res.status}: ${errText}`);
    }
  }
}

async function generateGeminiReply(chatKey: string, userText: string, apiKey: string): Promise<string> {
  const priorTurns = conversations.get(chatKey) ?? [];
  const contents: TelegramTurn[] = [
    ...priorTurns,
    { role: 'user', parts: [{ text: userText }] },
  ];

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents,
        systemInstruction: {
          parts: [
            {
              text: 'You are a helpful Telegram assistant. Keep answers clear, concise, and plain-text friendly.',
            },
          ],
        },
      }),
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API ${res.status}: ${errText}`);
  }

  const data = (await res.json()) as GeminiResponse;
  const reply = data.candidates?.[0]?.content?.parts
    ?.map((part) => part.text ?? '')
    .join('')
    .trim();

  if (!reply) {
    throw new Error('Gemini returned an empty response');
  }

  const assistantTurn: TelegramTurn = {
    role: 'model',
    parts: [{ text: reply }],
  };

  const updatedTurns: TelegramTurn[] = [...contents, assistantTurn].slice(
    -MAX_HISTORY_TURNS * 2
  );
  conversations.set(chatKey, updatedTurns);
  return reply;
}

export async function sendTelegramAiReply({ chatId, text }: TelegramReplyPayload) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    throw new Error('TELEGRAM_BOT_TOKEN is missing');
  }

  if (text.trim().length === 0) {
    await sendTelegramMessage(botToken, chatId, 'I can only read text messages for now.');
    return;
  }

  const geminiApiKey = process.env.GEMINI_API_KEY;
  let replyText = `Echo: ${text}`;

  if (geminiApiKey) {
    try {
      replyText = await generateGeminiReply(String(chatId), text, geminiApiKey);
    } catch (error) {
      console.error('Gemini reply failed, falling back to echo:', error);
      replyText = `Echo (AI unavailable): ${text}`;
    }
  } else {
    console.warn('GEMINI_API_KEY is missing; falling back to echo');
  }

  await sendTelegramMessage(botToken, chatId, replyText);
}
