interface TelegramGetFileResponse {
  ok: boolean;
  result?: {
    file_path?: string;
    file_size?: number;
  };
}

export async function downloadTelegramFileBuffer(
  botToken: string,
  fileId: string,
  maxBytes = 15 * 1024 * 1024,
  timeoutMs = 15_000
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
    throw new Error(`PDF exceeds max size (${maxBytes} bytes)`);
  }

  const filePath = rawFilePath.replace(/^\/+/, '');
  const fileRes = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!fileRes.ok) {
    throw new Error(`Telegram file download ${fileRes.status}: ${await fileRes.text()}`);
  }

  const arrayBuffer = await fileRes.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.byteLength > maxBytes) {
    throw new Error(`Downloaded PDF exceeds max size (${maxBytes} bytes)`);
  }

  return { buffer, filePath };
}
