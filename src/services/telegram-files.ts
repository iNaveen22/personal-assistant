export type AttachmentKind = 'document' | 'photo' | 'audio' | 'voice' | 'video';

export interface AttachmentMeta {
  id: string;
  kind: AttachmentKind;
  fileName?: string;
  mimeType?: string;
  size?: number;
}

export interface TelegramPhotoSize {
  file_id?: string;
  file_size?: number;
  width?: number;
  height?: number;
}

export interface TelegramInboundMessage {
  chat?: { id?: number | string };
  text?: string;
  caption?: string;
  document?: {
    file_id?: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
  photo?: TelegramPhotoSize[];
  audio?: {
    file_id?: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
  voice?: {
    file_id?: string;
    mime_type?: string;
    file_size?: number;
  };
  video?: {
    file_id?: string;
    file_name?: string;
    mime_type?: string;
    file_size?: number;
  };
}

interface TelegramGetFileResponse {
  ok: boolean;
  result?: {
    file_path?: string;
    file_size?: number;
  };
}

export const TELEGRAM_MAX_BOT_FILE_BYTES = 20 * 1024 * 1024;

export function extractTelegramAttachments(message?: TelegramInboundMessage): AttachmentMeta[] {
  if (!message) return [];
  const attachments: AttachmentMeta[] = [];

  if (message.document?.file_id) {
    attachments.push({
      id: message.document.file_id,
      kind: 'document',
      fileName: message.document.file_name,
      mimeType: message.document.mime_type,
      size: message.document.file_size,
    });
  }

  if (Array.isArray(message.photo) && message.photo.length > 0) {
    const largest = [...message.photo].sort((a, b) => (b.file_size ?? 0) - (a.file_size ?? 0))[0];
    if (largest?.file_id) {
      attachments.push({
        id: largest.file_id,
        kind: 'photo',
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
        size: largest.file_size,
      });
    }
  }

  if (message.audio?.file_id) {
    attachments.push({
      id: message.audio.file_id,
      kind: 'audio',
      fileName: message.audio.file_name ?? 'audio.mp3',
      mimeType: message.audio.mime_type,
      size: message.audio.file_size,
    });
  }

  if (message.voice?.file_id) {
    attachments.push({
      id: message.voice.file_id,
      kind: 'voice',
      fileName: 'voice.ogg',
      mimeType: message.voice.mime_type ?? 'audio/ogg',
      size: message.voice.file_size,
    });
  }

  if (message.video?.file_id) {
    attachments.push({
      id: message.video.file_id,
      kind: 'video',
      fileName: message.video.file_name ?? 'video.mp4',
      mimeType: message.video.mime_type,
      size: message.video.file_size,
    });
  }

  return attachments;
}

export async function downloadTelegramFileBuffer(
  botToken: string,
  fileId: string,
  maxBytes = TELEGRAM_MAX_BOT_FILE_BYTES,
  timeoutMs = 20_000
): Promise<{ buffer: Buffer; filePath: string }> {
  const metaRes = await fetch(
    `https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(fileId)}`,
    { signal: AbortSignal.timeout(timeoutMs) }
  );
  if (!metaRes.ok) {
    throw new Error(`Telegram getFile ${metaRes.status}: ${await metaRes.text()}`);
  }

  const meta = (await metaRes.json()) as TelegramGetFileResponse;
  const rawFilePath = meta.result?.file_path;
  if (!meta.ok || !rawFilePath) {
    throw new Error('Telegram getFile did not return a file_path');
  }

  if (typeof meta.result?.file_size === 'number' && meta.result.file_size > maxBytes) {
    throw new Error(`File exceeds Telegram's 20 MB bot limit; please send a smaller file.`);
  }

  const filePath = rawFilePath.replace(/^\/+/, '');
  const fileRes = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!fileRes.ok) {
    throw new Error(`Telegram file download ${fileRes.status}: ${await fileRes.text()}`);
  }

  const buffer = Buffer.from(await fileRes.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new Error(`File exceeds Telegram's 20 MB bot limit; please send a smaller file.`);
  }

  return { buffer, filePath };
}
