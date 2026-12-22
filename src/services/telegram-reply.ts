import { executeGeminiToolCall, GEMINI_WEB_TOOLS } from './ai-tools.js';

interface GeminiPart {
  text?: string;
  thoughtSignature?: string;
  functionCall?: {
    name: string;
    args?: Record<string, unknown>;
  };
  functionResponse?: {
    name: string;
    response: Record<string, unknown>;
  };
  [key: string]: unknown;
}

interface GeminiTurn {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiPart[];
    };
  }>;
}

export interface TelegramReplyPayload {
  chatId: number | string;
  text: string;
}

const GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_HISTORY_TURNS = 12;
const MAX_TOOL_ROUNDS = 2;
const GEMINI_RETRIES = 2;

const conversations = new Map<string, GeminiTurn[]>();

function hasFirecrawlKey(): boolean {
  return Boolean(process.env.FIRECRAWL_API_KEY?.trim());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeHistoryForGemini(turns: GeminiTurn[]): GeminiTurn[] {
  return turns
    .filter((t) => t.role === 'user' || t.role === 'model')
    .map((t) => ({
      role: t.role,
      parts: t.parts.filter((p) => typeof p.text === 'string' && p.text.length > 0),
    }))
    .filter((t) => t.parts.length > 0);
}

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

async function callGemini(contents: GeminiTurn[], apiKey: string, enableTools: boolean) {
  const body: Record<string, unknown> = {
    contents,
    systemInstruction: {
      parts: [
        {
          text:
            'You are a helpful Telegram assistant. Keep answers clear, concise, and plain-text friendly. ' +
            'When a user asks for live web info, current prices, recent news, or a specific URL, use the provided tools automatically without mentioning internal tool names.',
        },
      ],
    },
  };

  if (enableTools) {
    body.tools = GEMINI_WEB_TOOLS;
  }

  for (let attempt = 0; attempt <= GEMINI_RETRIES; attempt++) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(body),
      }
    );

    if (res.ok) {
      return (await res.json()) as GeminiResponse;
    }

    const errText = await res.text();
    const isRetryable = res.status === 429 || res.status >= 500;

    if (isRetryable && attempt < GEMINI_RETRIES) {
      await sleep(600 * (attempt + 1));
      continue;
    }

    throw new Error(`Gemini API ${res.status}: ${errText}`);
  }

  throw new Error('Gemini API retries exhausted');
}

async function generateGeminiReply(chatKey: string, userText: string, apiKey: string): Promise<string> {
  const priorTurns = sanitizeHistoryForGemini(conversations.get(chatKey) ?? []);
  const workingContents: GeminiTurn[] = [
    ...priorTurns,
    { role: 'user', parts: [{ text: userText }] },
  ];

  const enableTools = hasFirecrawlKey();
  let finalReply = '';

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const data = await callGemini(workingContents, apiKey, enableTools);
    const parts = data.candidates?.[0]?.content?.parts ?? [];

    const functionCalls = parts.filter(
      (p): p is GeminiPart & { functionCall: { name: string; args?: Record<string, unknown> } } =>
        Boolean(p.functionCall?.name)
    );

    if (functionCalls.length > 0 && round < MAX_TOOL_ROUNDS) {
      // Preserve raw model parts (including thoughtSignature) for multi-turn tool calls
      workingContents.push({
        role: 'model',
        parts,
      });

      const responseParts: GeminiPart[] = [];
      for (const fc of functionCalls) {
        const name = fc.functionCall.name;
        const args = fc.functionCall.args ?? {};
        try {
          const toolResult = await executeGeminiToolCall(name, args);
          responseParts.push({
            functionResponse: { name, response: toolResult },
          });
        } catch (err) {
          responseParts.push({
            functionResponse: {
              name,
              response: { error: err instanceof Error ? err.message : 'Tool failed' },
            },
          });
        }
      }

      workingContents.push({
        role: 'user',
        parts: responseParts,
      });
      continue;
    }

    finalReply = parts
      .map((p) => p.text ?? '')
      .join('')
      .trim();
    break;
  }

  if (!finalReply) {
    throw new Error('Gemini returned an empty response');
  }

  const userTurn: GeminiTurn = { role: 'user', parts: [{ text: userText }] };
  const modelTurn: GeminiTurn = { role: 'model', parts: [{ text: finalReply }] };

  const updatedTurns: GeminiTurn[] = [...priorTurns, userTurn, modelTurn].slice(
    -MAX_HISTORY_TURNS * 2
  );

  conversations.set(chatKey, updatedTurns);
  return finalReply;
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
