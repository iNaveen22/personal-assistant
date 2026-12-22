import { GEMINI_WEB_TOOLS, executeGeminiToolCall } from './ai-tools.js';
import { getOrCreateChatSandbox, touchChatSandbox } from './daytona-session.js';
import { downloadTelegramFileBuffer } from './telegram-files.js';
export const GEMINI_COMPUTER_TOOLS = [
    {
        name: 'runCommand',
        description: 'Run a shell or Python command inside this Telegram chat’s persistent Daytona sandbox.',
        parameters: {
            type: 'OBJECT',
            properties: {
                command: { type: 'STRING', description: 'Shell command to execute in /workspace' },
            },
            required: ['command'],
        },
    },
    {
        name: 'loadAttachment',
        description: 'Download a Telegram attachment by id into the chat sandbox workspace.',
        parameters: {
            type: 'OBJECT',
            properties: {
                attachmentId: { type: 'STRING', description: 'Telegram attachment id from the message' },
                destPath: { type: 'STRING', description: 'Optional destination path inside /workspace' },
            },
            required: ['attachmentId'],
        },
    },
    {
        name: 'viewFile',
        description: 'Inspect a text file, image, or PDF page from the sandbox. Renders images/PDF previews for visual verification.',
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
        description: 'Optional GUI desktop action (screenshot, click, type, keys, scroll, drag) if X11/desktop tools are configured.',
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
function sanitizeWorkspacePath(inputPath, fallbackName) {
    const cleanName = fallbackName.replace(/[^a-zA-Z0-9._-]/g, '_') || 'file.bin';
    if (!inputPath?.trim())
        return `/workspace/${cleanName}`;
    const normalized = inputPath.startsWith('/') ? inputPath : `/workspace/${inputPath}`;
    return normalized.replace(/\.\./g, '');
}
function guessMimeType(fileName) {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.png'))
        return 'image/png';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg'))
        return 'image/jpeg';
    if (lower.endsWith('.webp'))
        return 'image/webp';
    if (lower.endsWith('.pdf'))
        return 'application/pdf';
    if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.csv'))
        return 'text/plain';
    return 'application/octet-stream';
}
function isImageFile(fileName) {
    return /\.(png|jpe?g|webp)$/i.test(fileName);
}
async function readSandboxFileBuffer(sandbox, remotePath) {
    if (typeof sandbox?.fs?.downloadFile === 'function') {
        const downloaded = await sandbox.fs.downloadFile(remotePath);
        if (Buffer.isBuffer(downloaded))
            return downloaded;
        if (downloaded instanceof Uint8Array)
            return Buffer.from(downloaded);
        if (downloaded?.data)
            return Buffer.from(downloaded.data);
    }
    const b64Res = await sandbox.process.executeCommand(`base64 -w 0 "${remotePath}" 2>/dev/null || base64 "${remotePath}" | tr -d '\\n'`);
    const b64 = String(b64Res?.result ?? '').trim();
    if (!b64) {
        throw new Error(`Could not read sandbox file: ${remotePath}`);
    }
    return Buffer.from(b64, 'base64');
}
export async function executeAgentToolCall(name, args, ctx) {
    const toolNames = new Set(GEMINI_COMPUTER_TOOLS.map((t) => t.name));
    if (!toolNames.has(name)) {
        return executeGeminiToolCall(name, args);
    }
    const sandbox = await getOrCreateChatSandbox(ctx.chatId);
    touchChatSandbox(ctx.chatId);
    if (name === 'runCommand') {
        const command = String(args.command ?? '').trim();
        if (!command)
            return { error: 'command is required' };
        const wrapped = `mkdir -p /workspace && cd /workspace && ${command}`;
        const res = await sandbox.process.executeCommand(wrapped);
        const output = String(res?.result ?? res?.output ?? '');
        return {
            exitCode: res?.exitCode ?? res?.code ?? 0,
            output: output.slice(0, 16000),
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
        const destPath = sanitizeWorkspacePath(args.destPath, inferredName);
        const parentDir = destPath.slice(0, destPath.lastIndexOf('/')) || '/workspace';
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
        if (!rawPath)
            return { error: 'path is required' };
        const remotePath = sanitizeWorkspacePath(rawPath, 'file');
        const page = typeof args.page === 'number' && args.page > 0 ? Math.floor(args.page) : 1;
        if (remotePath.toLowerCase().endsWith('.pdf')) {
            const outPrefix = `/tmp/page_preview_${Date.now()}`;
            await sandbox.process.executeCommand(`pdftoppm -png -f ${page} -l ${page} -singlefile "${remotePath}" "${outPrefix}"`);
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
            truncated: text.length > 12000,
            content: text.slice(0, 12000),
        };
    }
    if (name === 'sendFile') {
        const rawPath = String(args.path ?? '').trim();
        if (!rawPath)
            return { error: 'path is required' };
        const remotePath = sanitizeWorkspacePath(rawPath, 'artifact.bin');
        const fileName = remotePath.split('/').pop() ?? 'artifact.bin';
        const buffer = await readSandboxFileBuffer(sandbox, remotePath);
        const mimeType = guessMimeType(fileName);
        const kind = isImageFile(fileName) ? 'photo' : 'document';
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
    // Optional desktop/GUI hook
    const action = String(args.action ?? '');
    const displayEnv = 'DISPLAY=:99';
    let cmd = '';
    if (action === 'screenshot') {
        cmd = `${displayEnv} import -window root /tmp/screen.png 2>/dev/null || scrot /tmp/screen.png 2>/dev/null`;
    }
    else if (action === 'click') {
        cmd = `${displayEnv} xdotool mousemove ${Number(args.x ?? 0)} ${Number(args.y ?? 0)} click 1`;
    }
    else if (action === 'type') {
        const escaped = String(args.text ?? '').replace(/"/g, '\\"');
        cmd = `${displayEnv} xdotool type -- "${escaped}"`;
    }
    else if (action === 'keys') {
        cmd = `${displayEnv} xdotool key ${String(args.keys ?? 'Return')}`;
    }
    else if (action === 'scroll') {
        const button = Number(args.deltaY ?? 0) >= 0 ? 5 : 4;
        cmd = `${displayEnv} xdotool click --repeat 3 ${button}`;
    }
    else if (action === 'drag') {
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
    return { ok: true, action, output: String(res?.result ?? '').slice(0, 4000) };
}
