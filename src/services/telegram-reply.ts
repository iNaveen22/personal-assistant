import {
  GEMINI_AGENT_TOOLS,
  executeAgentToolCall,
  type ComputerToolContext,
  type QueuedOutboundFile,
} from './computer-tools.js';

import { downloadTelegramFileBuffer, type AttachmentMeta, type TelegramInboundMessage } from './telegram-files.js';

interface GeminiPart {
  text?: string;
  thoughtSignature?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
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
    finishReason?: string;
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
  clerkUserId: string;
  telegramUserId?: string;
  chatId: number | string;
  text: string;
  attachments?: AttachmentMeta[];
  document?: TelegramDocumentPayload;
}

const GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_HISTORY_TURNS = 12;
const MAX_TOOL_ROUNDS = 8;
const MAX_VIEWED_IMAGES_PER_TURN = 3;
const GEMINI_RETRIES = 2;

// Scoped by account key (`clerk:${clerkUserId}`) so linked users never share memory across chats/accounts
const conversations = new Map<string, GeminiTurn[]>();

function buildAccountScopeKey(clerkUserId: string): string {
  return `clerk:${clerkUserId}`;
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

function normalizeAttachments(payload: TelegramReplyPayload): AttachmentMeta[] {
  if (Array.isArray(payload.attachments) && payload.attachments.length > 0) {
    return payload.attachments;
  }
  if (payload.document?.fileId) {
    return [
      {
        id: payload.document.fileId,
        kind: 'document',
        fileName: payload.document.fileName ?? 'document.pdf',
        mimeType: 'application/pdf',
      },
    ];
  }
  return [];
}

function buildAttachmentPrompt(text: string, attachments: AttachmentMeta[]): string {
  const base =
    text.trim() ||
    (attachments.length > 0 ? 'Process the attached file(s) and help with my request.' : '');
  if (attachments.length === 0) return base;

  const lines = attachments.map((a) => {
    const sizeKb = typeof a.size === 'number' ? `${Math.round(a.size / 1024)} KB` : 'unknown size';
    return `- id=${a.id} | kind=${a.kind} | name=${a.fileName ?? 'file'} | mime=${a.mimeType ?? 'unknown'} | size=${sizeKb}`;
  });

  return [base, '', '[Attached files in this message]', ...lines].join('\n');
}

function isAudioAttachment(a: AttachmentMeta): boolean {
  const kind = String(a.kind ?? '').toLowerCase();
  const mime = String(a.mimeType ?? '').toLowerCase();
  const name = String(a.fileName ?? '').toLowerCase();
  return (
    kind === 'voice' ||
    kind === 'audio' ||
    mime.startsWith('audio/') ||
    /\.(ogg|oga|mp3|m4a|wav|aac|opus|webm)$/i.test(name)
  );
}

async function buildAudioParts(
  botToken: string,
  attachments: AttachmentMeta[]
): Promise<GeminiPart[]> {
  const audioAttachments = attachments.filter(isAudioAttachment).slice(0, 3);
  const parts: GeminiPart[] = [];

  for (const meta of audioAttachments) {
    try {
      const { buffer, filePath } = await downloadTelegramFileBuffer(botToken, meta.id);
      const extMime = filePath.toLowerCase().endsWith('.mp3')
        ? 'audio/mp3'
        : filePath.toLowerCase().endsWith('.m4a')
          ? 'audio/mp4'
          : filePath.toLowerCase().endsWith('.wav')
            ? 'audio/wav'
            : 'audio/ogg';
      const mimeType =
        meta.mimeType && meta.mimeType.startsWith('audio/') ? meta.mimeType : extMime;

      parts.push({
        inlineData: {
          mimeType,
          data: buffer.toString('base64'),
        },
      });
    } catch (err) {
      console.warn(`[gemini] failed to load audio attachment ${meta.id}:`, err);
    }
  }

  return parts;
}

function dedupeOutboundFiles(files: QueuedOutboundFile[]): QueuedOutboundFile[] {
  const seen = new Set<string>();
  const unique: QueuedOutboundFile[] = [];
  for (const file of files) {
    const key = `${file.kind}:${file.path}:${file.fileName}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(file);
  }
  return unique;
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

async function sendTelegramOutboundFile(
  botToken: string,
  chatId: number | string,
  file: QueuedOutboundFile
) {
  const isPhoto = file.kind === 'photo';
  const endpoint = isPhoto ? 'sendPhoto' : 'sendDocument';
  const fieldName = isPhoto ? 'photo' : 'document';

  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append(
    fieldName,
    new Blob([new Uint8Array(file.buffer)], { type: file.mimeType }),
    file.fileName
  );
  if (file.caption) {
    form.append('caption', file.caption.slice(0, 1024));
  }

  const res = await fetch(`https://api.telegram.org/bot${botToken}/${endpoint}`, {
    method: 'POST',
    body: form,
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Telegram ${endpoint} ${res.status}: ${errText}`);
  }
}

async function callGemini(contents: GeminiTurn[], apiKey: string, enableTools: boolean) {
  const body: Record<string, unknown> = {
    contents,
    systemInstruction: {
      parts: [
        {
          text:
            'Voice and audio attachments are already attached as inline audio in the user message—listen to them directly and never claim you cannot transcribe audio. ' +
            'You are a helpful Telegram assistant with access to an account-scoped Daytona computer. ' +
            'For generative image edits (text swaps, recoloring, object/background removal or edits), call editImage directly instead of looping runCommand or web_search. ' +
            'Use runCommand + viewFile for PDFs, documents, crops, resizes, and format conversions. ' +
            'When files are attached, use loadAttachment to bring them into the workspace if needed, visually verify edited PDFs/images with viewFile before finishing, and deliver finished files with sendFile. ' +
            'Never claim a file was edited, processed, or queued unless editImage or sendFile was actually called and succeeded. ' +
            'Stop iterating after at most 2-3 visual edit attempts: for photo text removal, AI inpainting, or complex recoloring, ' +
            'either send the best/cropped result via sendFile or explain the limitation concisely without looping runCommand or web_search. ' +
            'Keep text replies clear, concise, and plain-text friendly.',
        },
      ],
    },
  };

  if (enableTools) {
    body.tools = GEMINI_AGENT_TOOLS;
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

async function runToolBatch(
  functionCalls: Array<GeminiPart & { functionCall: { name: string; args?: Record<string, unknown> } }>,
  toolCtx: ComputerToolContext
): Promise<GeminiPart[]> {
  const imagesBefore = toolCtx.viewedImages.length;
  const responseParts: GeminiPart[] = [];

  for (const fc of functionCalls) {
    const name = fc.functionCall.name;
    const args = fc.functionCall.args ?? {};
    try {
      const toolResult = await executeAgentToolCall(name, args, toolCtx);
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

  const newlyViewed = toolCtx.viewedImages
    .slice(imagesBefore)
    .slice(-MAX_VIEWED_IMAGES_PER_TURN);

  for (const img of newlyViewed) {
    responseParts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64,
      },
    });
  }

  return responseParts;
}

async function generateGeminiReply(
  clerkUserId: string,
  chatId: number | string,
  userText: string,
  apiKey: string,
  botToken: string,
  attachments: AttachmentMeta[]
): Promise<{ replyText: string; outboundFiles: QueuedOutboundFile[] }> {
  const scopeKey = buildAccountScopeKey(clerkUserId);
  const priorTurns = sanitizeHistoryForGemini(conversations.get(scopeKey) ?? []);
  const audioParts = await buildAudioParts(botToken, attachments);
  const workingContents: GeminiTurn[] = [
    ...priorTurns,
    { role: 'user', parts: [{ text: userText }, ...audioParts] },
  ];

  const toolCtx: ComputerToolContext & { clerkUserId?: string } = {
    chatId,
    clerkUserId,
    botToken,
    attachments,
    outboundFiles: [],
    viewedImages: [],
  };

  const enableTools = hasDaytonaKey() || Boolean(process.env.FIRECRAWL_API_KEY?.trim());
  let finalReply = '';
  let lastFinishReason: string | undefined;
  let hitToolLimit = false;

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const data = await callGemini(workingContents, apiKey, enableTools);
    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    lastFinishReason = candidate?.finishReason;

    const functionCalls = parts.filter(
      (p): p is GeminiPart & { functionCall: { name: string; args?: Record<string, unknown> } } =>
        Boolean(p.functionCall?.name)
    );

    if (functionCalls.length > 0) {
      console.log(
        `[gemini] user=${clerkUserId} chat=${String(chatId)} round=${round} tools=${functionCalls.map((f) => f.functionCall.name).join(',')}`
      );

      workingContents.push({
        role: 'model',
        parts,
      });

      const responseParts = await runToolBatch(functionCalls, toolCtx);

      workingContents.push({
        role: 'user',
        parts: responseParts,
      });

      if (round === MAX_TOOL_ROUNDS) {
        hitToolLimit = true;
        const uniqueFiles = dedupeOutboundFiles(toolCtx.outboundFiles);
        const queuedNames = uniqueFiles.map((f) => f.fileName);
        workingContents.push({
          role: 'user',
          parts: [
            {
              text:
                `Tool round limit reached. Queued files for Telegram: ${queuedNames.length > 0 ? queuedNames.join(', ') : 'NONE'}. ` +
                'State honestly what was actually completed and explicitly note that no file was queued or sent if the list is NONE.',
            },
          ],
        });
        const summaryData = await callGemini(workingContents, apiKey, false);
        const summaryCandidate = summaryData.candidates?.[0];
        lastFinishReason = summaryCandidate?.finishReason;
        finalReply = (summaryCandidate?.content?.parts ?? [])
          .map((p) => p.text ?? '')
          .join('')
          .trim();
        break;
      }

      continue;
    }

    finalReply = parts
      .map((p) => p.text ?? '')
      .join('')
      .trim();
    break;
  }

  const outboundFiles = dedupeOutboundFiles(toolCtx.outboundFiles);

  if (!finalReply) {
    if (outboundFiles.length > 0) {
      finalReply = 'Sent the requested file.';
    } else {
      console.warn(
        `[gemini] user=${clerkUserId} chat=${String(chatId)} empty final reply (finishReason=${lastFinishReason ?? 'unknown'})`
      );
      finalReply =
        'I hit the tool loop limit and could not finish a clean edit for that request. Try asking for a crop, resize, or a specific file task.';
    }
  } else if (hitToolLimit && outboundFiles.length === 0) {
    const mentionsNoFile = /\b(no file|not queued|not sent|none)\b/i.test(finalReply);
    if (!mentionsNoFile) {
      finalReply = `${finalReply}\n\n(No file was queued or sent to Telegram.)`;
    }
  }

  const userTurn: GeminiTurn = { role: 'user', parts: [{ text: userText }] };
  const modelTurn: GeminiTurn = {
    role: 'model',
    parts: [{ text: finalReply }],
  };

  conversations.set(scopeKey, [...priorTurns, userTurn, modelTurn].slice(-MAX_HISTORY_TURNS * 2));

  return {
    replyText: finalReply,
    outboundFiles,
  };
}

export async function sendTelegramAiReply(payload: TelegramReplyPayload) {
  const { clerkUserId, chatId, text } = payload;
  if (!clerkUserId) {
    throw new Error('clerkUserId is required for account-scoped Telegram replies');
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    throw new Error('TELEGRAM_BOT_TOKEN is missing');
  }

  const attachments = normalizeAttachments(payload);

  if (text.trim().length === 0 && attachments.length === 0) {
    await sendTelegramMessage(
      botToken,
      chatId,
      "I can't read this message type yet—please send text, a caption, or a supported file."
    );
    return;
  }

  const effectiveText = buildAttachmentPrompt(text, attachments);
  const geminiApiKey = process.env.GEMINI_API_KEY;

  if (!geminiApiKey) {
    console.warn('GEMINI_API_KEY is missing; falling back to echo');
    await sendTelegramMessage(botToken, chatId, `Echo: ${effectiveText}`);
    return;
  }

  try {
    const { replyText, outboundFiles } = await generateGeminiReply(
      clerkUserId,
      chatId,
      effectiveText,
      geminiApiKey,
      botToken,
      attachments
    );

    if (replyText) {
      await sendTelegramMessage(botToken, chatId, replyText);
    }

    for (const file of dedupeOutboundFiles(outboundFiles)) {
      await sendTelegramOutboundFile(botToken, chatId, file);
    }
  } catch (error) {
    console.error(`Gemini reply failed for user=${clerkUserId}, falling back to echo:`, error);
    await sendTelegramMessage(
      botToken,
      chatId,
      `Echo (AI unavailable): ${text || attachments[0]?.fileName || 'attachment'}`
    );
  }
}

export type { TelegramInboundMessage };
