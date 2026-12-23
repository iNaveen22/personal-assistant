import { GEMINI_WEB_TOOLS, executeGeminiToolCall } from './ai-tools.js';
import { getOrCreateChatSandbox, touchChatSandbox } from './daytona-session.js';
import { downloadTelegramFileBuffer, type AttachmentMeta } from './telegram-files.js';

export interface QueuedOutboundFile {
  path: string;
  fileName: string;
  kind: 'photo' | 'document';
  buffer: Buffer;
  mimeType: string;
  caption?: string;
}

export interface ComputerToolContext {
  clerkUserId?: string;
  chatId: number | string;
  botToken: string;
  attachments: AttachmentMeta[];
  outboundFiles: QueuedOutboundFile[];
  viewedImages: Array<{
    fileName: string;
    mimeType: string;
    base64: string;
  }>;
}

const GEMINI_IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL?.trim() || 'gemini-2.5-flash-image';

export const GEMINI_COMPUTER_TOOLS = [
  {
    name: 'editImage',
    description:
      'Perform generative image edits (text replacement, recoloring, object/background changes) using Gemini image editing, save the output to the sandbox workspace, and queue it for Telegram.',
    parameters: {
      type: 'OBJECT',
      properties: {
        sourcePath: {
          type: 'STRING',
          description: 'Path of the source image inside the sandbox workspace',
        },
        attachmentId: {
          type: 'STRING',
          description: 'Optional Telegram attachment id if not yet loaded into the workspace',
        },
        prompt: {
          type: 'STRING',
          description: 'Clear edit instruction preserving lighting, perspective, and unedited areas',
        },
        outputPath: {
          type: 'STRING',
          description:
            'Optional output filename or path inside the workspace (defaults to edited_<name>.png)',
        },
        caption: {
          type: 'STRING',
          description: 'Optional Telegram photo caption',
        },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'runCommand',
    description: 'Run a shell or Python command inside this account’s persistent Daytona sandbox.',
    parameters: {
      type: 'OBJECT',
      properties: {
        command: { type: 'STRING', description: 'Shell command to execute in the sandbox workspace' },
      },
      required: ['command'],
    },
  },
  {
    name: 'loadAttachment',
    description: 'Download a Telegram attachment by id into the account sandbox workspace.',
    parameters: {
      type: 'OBJECT',
      properties: {
        attachmentId: { type: 'STRING', description: 'Telegram attachment id from the message' },
        destPath: { type: 'STRING', description: 'Optional destination path inside the workspace' },
      },
      required: ['attachmentId'],
    },
  },
  {
    name: 'viewFile',
    description:
      'Inspect a text file, image, or PDF page from the sandbox. Renders images/PDF previews for visual verification.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: { type: 'STRING', description: 'Path inside the sandbox' },
        page: { type: 'NUMBER', description: 'Optional 1-based PDF page to render as PNG' },
      },
      required: ['path'],
    },
  },
  {
    name: 'sendFile',
    description: 'Queue a file from the sandbox to send back to the Telegram chat.',
    parameters: {
      type: 'OBJECT',
      properties: {
        path: { type: 'STRING', description: 'Path inside the sandbox to send' },
        caption: { type: 'STRING', description: 'Optional caption for Telegram' },
      },
      required: ['path'],
    },
  },
  {
    name: 'computer',
    description:
      'Optional GUI desktop action (screenshot, click, type, keys, scroll, drag) if X11/desktop tools are configured.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: {
          type: 'STRING',
          enum: ['screenshot', 'click', 'type', 'keys', 'scroll', 'drag'],
        },
        x: { type: 'NUMBER' },
        y: { type: 'NUMBER' },
        toX: { type: 'NUMBER' },
        toY: { type: 'NUMBER' },
        text: { type: 'STRING' },
        keys: { type: 'STRING' },
        deltaY: { type: 'NUMBER' },
      },
      required: ['action'],
    },
  },
];

export const GEMINI_AGENT_TOOLS = [
  ...(Array.isArray(GEMINI_WEB_TOOLS) ? GEMINI_WEB_TOOLS : []),
  { functionDeclarations: GEMINI_COMPUTER_TOOLS },
];

const workspaceDirCache = new WeakMap<object, string>();

async function getWritableWorkspaceDir(sandbox: any): Promise<string> {
  if (sandbox && typeof sandbox === 'object') {
    const cached = workspaceDirCache.get(sandbox);
    if (cached) return cached;
  }

  const candidates = ['/workspace', '/tmp/workspace'];
  const homeRes = await sandbox.process.executeCommand('printf %s "${HOME:-}"');
  const homeDir = String(homeRes?.result ?? '').trim();
  if (homeDir) {
    candidates.push(`${homeDir.replace(/\/+$/, '')}/workspace`);
  }

  for (const dir of candidates) {
    const check = await sandbox.process.executeCommand(
      `mkdir -p "${dir}" 2>/dev/null && test -w "${dir}" && echo OK || echo FAIL`
    );
    if (String(check?.result ?? '').includes('OK')) {
      if (sandbox && typeof sandbox === 'object') {
        workspaceDirCache.set(sandbox, dir);
      }
      return dir;
    }
  }

  throw new Error('No writable workspace directory available in Daytona sandbox');
}

function sanitizeWorkspacePath(
  inputPath: string | undefined,
  fallbackName: string,
  workspaceDir: string
): string {
  const cleanName = fallbackName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'file.bin';
  if (!inputPath?.trim()) return `${workspaceDir}/${cleanName}`;
  const normalized = inputPath.startsWith('/') ? inputPath : `${workspaceDir}/${inputPath}`;
  return normalized.replace(/\.\./g, '');
}

function guessMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.csv')) return 'text/plain';
  return 'application/octet-stream';
}

function isImageFile(fileName: string): boolean {
  return /\.(png|jpe?g|webp)$/i.test(fileName);
}

async function readSandboxFileBuffer(sandbox: any, remotePath: string): Promise<Buffer> {
  if (typeof sandbox?.fs?.downloadFile === 'function') {
    const downloaded = await sandbox.fs.downloadFile(remotePath);
    if (Buffer.isBuffer(downloaded)) return downloaded;
    if (downloaded instanceof Uint8Array) return Buffer.from(downloaded);
    if (downloaded?.data) return Buffer.from(downloaded.data);
  }

  const b64Res = await sandbox.process.executeCommand(
    `base64 -w 0 "${remotePath}" 2>/dev/null || base64 "${remotePath}" | tr -d '\\n'`
  );
  const b64 = String(b64Res?.result ?? '').trim();
  if (!b64) {
    throw new Error(`Could not read sandbox file: ${remotePath}`);
  }
  return Buffer.from(b64, 'base64');
}

async function callGeminiImageEdit(
  apiKey: string,
  sourceBuffer: Buffer,
  sourceMimeType: string,
  prompt: string
): Promise<{ buffer: Buffer; mimeType: string }> {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_IMAGE_MODEL}:generateContent`,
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
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: sourceMimeType,
                  data: sourceBuffer.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ['IMAGE', 'TEXT'],
        },
      }),
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini image edit ${res.status}: ${errText}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          inlineData?: { mimeType?: string; data?: string };
          inline_data?: { mime_type?: string; data?: string };
        }>;
      };
    }>;
  };

  const parts = data.candidates?.[0]?.content?.parts ?? [];
  for (const p of parts) {
    const b64 = p.inlineData?.data ?? p.inline_data?.data;
    if (b64) {
      const mimeType = p.inlineData?.mimeType ?? p.inline_data?.mime_type ?? 'image/png';
      return { buffer: Buffer.from(b64, 'base64'), mimeType };
    }
  }

  throw new Error('Gemini image edit returned no image bytes');
}

export async function executeAgentToolCall(
  name: string,
  args: Record<string, unknown>,
  ctx: ComputerToolContext
): Promise<Record<string, unknown>> {
  const toolNames = new Set(GEMINI_COMPUTER_TOOLS.map((t) => t.name));
  if (!toolNames.has(name)) {
    return executeGeminiToolCall(name, args);
  }

  const sandbox = await getOrCreateChatSandbox(ctx.chatId, ctx.clerkUserId);
  touchChatSandbox(ctx.chatId, ctx.clerkUserId);
  const workspaceDir = await getWritableWorkspaceDir(sandbox);

  if (name === 'runCommand') {
    const command = String(args.command ?? '').trim();
    if (!command) return { error: 'command is required' };

    const wrapped = `mkdir -p "${workspaceDir}" && cd "${workspaceDir}" && ${command}`;
    const res = await sandbox.process.executeCommand(wrapped);
    const output = String(res?.result ?? res?.output ?? '');
    return {
      exitCode: res?.exitCode ?? res?.code ?? 0,
      output: output.slice(0, 16_000),
    };
  }

  if (name === 'loadAttachment') {
    const attachmentId = String(args.attachmentId ?? '').trim();
    const meta = ctx.attachments.find((a) => a.id === attachmentId);
    if (!meta) {
      return { error: `Unknown attachmentId: ${attachmentId}` };
    }

    const { buffer, filePath } = await downloadTelegramFileBuffer(ctx.botToken, meta.id);
    const inferredName = meta.fileName ?? filePath.split('/').pop() ?? 'attachment.bin';
    const destPath = sanitizeWorkspacePath(
      args.destPath as string | undefined,
      inferredName,
      workspaceDir
    );

    const parentDir = destPath.slice(0, destPath.lastIndexOf('/')) || workspaceDir;
    await sandbox.process.executeCommand(`mkdir -p "${parentDir}"`);
    await sandbox.fs.uploadFile(buffer, destPath);

    return {
      ok: true,
      path: destPath,
      bytes: buffer.byteLength,
      mimeType: meta.mimeType ?? guessMimeType(inferredName),
    };
  }

  if (name === 'viewFile') {
    const rawPath = String(args.path ?? '').trim();
    if (!rawPath) return { error: 'path is required' };
    const remotePath = sanitizeWorkspacePath(rawPath, 'file', workspaceDir);
    const page = typeof args.page === 'number' && args.page > 0 ? Math.floor(args.page) : 1;

    if (remotePath.toLowerCase().endsWith('.pdf')) {
      const outPrefix = `/tmp/page_preview_${Date.now()}`;
      await sandbox.process.executeCommand(
        `pdftoppm -png -f ${page} -l ${page} -singlefile "${remotePath}" "${outPrefix}"`
      );
      const pngBuffer = await readSandboxFileBuffer(sandbox, `${outPrefix}.png`);
      ctx.viewedImages.push({
        fileName: `page-${page}.png`,
        mimeType: 'image/png',
        base64: pngBuffer.toString('base64'),
      });
      return { ok: true, renderedPage: page, mimeType: 'image/png', attachedToNextTurn: true };
    }

    if (isImageFile(remotePath)) {
      const imgBuffer = await readSandboxFileBuffer(sandbox, remotePath);
      const mimeType = guessMimeType(remotePath);
      ctx.viewedImages.push({
        fileName: remotePath.split('/').pop() ?? 'image.png',
        mimeType,
        base64: imgBuffer.toString('base64'),
      });
      return { ok: true, path: remotePath, mimeType, attachedToNextTurn: true };
    }

    const buf = await readSandboxFileBuffer(sandbox, remotePath);
    const text = buf.toString('utf8');
    return {
      ok: true,
      path: remotePath,
      truncated: text.length > 12_000,
      content: text.slice(0, 12_000),
    };
  }

  if (name === 'sendFile') {
    const rawPath = String(args.path ?? '').trim();
    if (!rawPath) return { error: 'path is required' };
    const remotePath = sanitizeWorkspacePath(rawPath, 'artifact.bin', workspaceDir);
    const fileName = remotePath.split('/').pop() ?? 'artifact.bin';
    const buffer = await readSandboxFileBuffer(sandbox, remotePath);
    const mimeType = guessMimeType(fileName);
    const kind: 'photo' | 'document' = isImageFile(fileName) ? 'photo' : 'document';

    ctx.outboundFiles.push({
      path: remotePath,
      fileName,
      kind,
      buffer,
      mimeType,
      caption: typeof args.caption === 'string' ? args.caption : undefined,
    });

    return { ok: true, queued: fileName, kind, bytes: buffer.byteLength };
  }

  if (name === 'editImage') {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) return { error: 'GEMINI_API_KEY is missing' };

    const prompt = String(args.prompt ?? '').trim();
    if (!prompt) return { error: 'prompt is required' };

    const attachmentId = String(args.attachmentId ?? '').trim();
    const rawSourcePath = String(args.sourcePath ?? '').trim();

    let sourceBuffer: Buffer;
    let sourceName = 'source.png';
    let sourceMimeType = 'image/png';

    if (rawSourcePath) {
      const remoteSource = sanitizeWorkspacePath(rawSourcePath, 'source.png', workspaceDir);
      sourceBuffer = await readSandboxFileBuffer(sandbox, remoteSource);
      sourceName = remoteSource.split('/').pop() ?? 'source.png';
      const matchingMeta = ctx.attachments.find((a) => a.fileName === sourceName);
      sourceMimeType = matchingMeta?.mimeType ?? guessMimeType(sourceName);
    } else if (attachmentId) {
      const meta = ctx.attachments.find((a) => a.id === attachmentId);
      if (!meta) return { error: `Unknown attachmentId: ${attachmentId}` };
      const downloaded = await downloadTelegramFileBuffer(ctx.botToken, meta.id);
      sourceBuffer = downloaded.buffer;
      sourceName = meta.fileName ?? downloaded.filePath.split('/').pop() ?? 'source.png';
      sourceMimeType = meta.mimeType ?? guessMimeType(sourceName);
    } else {
      return { error: 'Provide sourcePath or attachmentId' };
    }

    const edited = await callGeminiImageEdit(apiKey, sourceBuffer, sourceMimeType, prompt);
    const ext = edited.mimeType.includes('jpeg') ? 'jpg' : 'png';
    const baseName = sourceName.replace(/\.[^.]+$/, '');
    const defaultOut = `edited_${baseName}.${ext}`;
    const destPath = sanitizeWorkspacePath(
      args.outputPath as string | undefined,
      defaultOut,
      workspaceDir
    );
    const outFileName = destPath.split('/').pop() ?? defaultOut;

    const parentDir = destPath.slice(0, destPath.lastIndexOf('/')) || workspaceDir;
    await sandbox.process.executeCommand(`mkdir -p "${parentDir}"`);
    await sandbox.fs.uploadFile(edited.buffer, destPath);

    ctx.outboundFiles.push({
      path: destPath,
      fileName: outFileName,
      kind: 'photo',
      buffer: edited.buffer,
      mimeType: edited.mimeType,
      caption: typeof args.caption === 'string' ? args.caption : undefined,
    });

    return {
      ok: true,
      path: destPath,
      queued: true,
      bytes: edited.buffer.byteLength,
      mimeType: edited.mimeType,
    };
  }

  // Optional desktop/GUI hook
  const action = String(args.action ?? '');
  const displayEnv = 'DISPLAY=:99';
  let cmd = '';

  if (action === 'screenshot') {
    cmd = `${displayEnv} import -window root /tmp/screen.png 2>/dev/null || scrot /tmp/screen.png 2>/dev/null`;
  } else if (action === 'click') {
    cmd = `${displayEnv} xdotool mousemove ${Number(args.x ?? 0)} ${Number(args.y ?? 0)} click 1`;
  } else if (action === 'type') {
    const escaped = String(args.text ?? '').replace(/"/g, '\\"');
    cmd = `${displayEnv} xdotool type -- "${escaped}"`;
  } else if (action === 'keys') {
    cmd = `${displayEnv} xdotool key ${String(args.keys ?? 'Return')}`;
  } else if (action === 'scroll') {
    const button = Number(args.deltaY ?? 0) >= 0 ? 5 : 4;
    cmd = `${displayEnv} xdotool click --repeat 3 ${button}`;
  } else if (action === 'drag') {
    cmd = `${displayEnv} xdotool mousemove ${Number(args.x ?? 0)} ${Number(args.y ?? 0)} mousedown 1 mousemove ${Number(args.toX ?? 0)} ${Number(args.toY ?? 0)} mouseup 1`;
  }

  const res = await sandbox.process.executeCommand(cmd);
  if (action === 'screenshot') {
    const shot = await readSandboxFileBuffer(sandbox, '/tmp/screen.png');
    ctx.viewedImages.push({
      fileName: 'screenshot.png',
      mimeType: 'image/png',
      base64: shot.toString('base64'),
    });
  }

  return { ok: true, action, output: String(res?.result ?? '').slice(0, 4_000) };
}
