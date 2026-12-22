import { executeGeminiToolCall, GEMINI_WEB_TOOLS } from './ai-tools.js';
import { downloadTelegramFileBuffer } from './telegram-files.js';
import { extractPdfTextInDaytona } from './pdf-sandbox.js';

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

export interface TelegramDocumentPayload {
  fileId: string;
  fileName?: string;
}

export interface TelegramReplyPayload {
  chatId: number | string;
  text: string;
  document?: TelegramDocumentPayload;
}

const GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_HISTORY_TURNS = 12;
const MAX_TOOL_ROUNDS = 2;
const GEMINI_RETRIES = 2;

const conversations = new Map<string, GeminiTurn[]>();

function hasFirecrawlKey(): boolean {
  return Boolean(process.env.FIRECRAWL_API_KEY?.trim());
}

function hasDaytonaKey(): boolean {
  return Boolean(process.env.DAYTONA_API_KEY?.trim());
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

async function buildUserPromptWithPdf(
  botToken: string,
  text: string,
  document?: TelegramDocumentPayload
): Promise<string> {
  const basePrompt = text.trim() || 'Summarize this PDF and highlight the key points.';

  if (!document?.fileId) {
    return basePrompt;
  }

  if (!hasDaytonaKey()) {
    return `${basePrompt}\n\n[Attached PDF "${document.fileName ?? 'document.pdf'}" was not extracted because DAYTONA_API_KEY is missing.]`;
  }

  try {
    const { buffer, filePath } = await downloadTelegramFileBuffer(botToken, document.fileId);
    const fileName = document.fileName ?? filePath.split('/').pop() ?? 'document.pdf';
    const extracted = await extractPdfTextInDaytona(buffer, fileName);

    if (!extracted.text) {
      return `${basePrompt}\n\n[Attached PDF "${fileName}" (${extracted.pages} pages) had no extractable text; it may be scanned.]`;
    }

    return [
      basePrompt,
      '',
      `[Attached PDF: ${fileName} | Pages: ${extracted.pages}${extracted.truncated ? ' | Truncated' : ''}]`,
      extracted.text,
    ].join('\n');
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'PDF extraction failed';
    return `${basePrompt}\n\n[Could not read attached PDF: ${reason}]`;
  }
}

export async function sendTelegramAiReply({ chatId, text, document }: TelegramReplyPayload) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    throw new Error('TELEGRAM_BOT_TOKEN is missing');
  }

  if (text.trim().length === 0 && !document?.fileId) {
    await sendTelegramMessage(botToken, chatId, 'I can only read text or PDF messages for now.');
    return;
  }

  const effectiveText = await buildUserPromptWithPdf(botToken, text, document);

  const geminiApiKey = process.env.GEMINI_API_KEY;
  let replyText = `Echo: ${effectiveText}`;

  if (geminiApiKey) {
    try {
      replyText = await generateGeminiReply(String(chatId), effectiveText, geminiApiKey);
    } catch (error) {
      console.error('Gemini reply failed, falling back to echo:', error);
      replyText = `Echo (AI unavailable): ${text || document?.fileName || 'PDF'}`;
    }
  } else {
    console.warn('GEMINI_API_KEY is missing; falling back to echo');
  }

  await sendTelegramMessage(botToken, chatId, replyText);
}
