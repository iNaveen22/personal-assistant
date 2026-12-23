import { Daytona } from '@daytona/sdk';

const IDLE_STOP_MS = 15 * 60 * 1000; // stop after 15 idle minutes
const ARCHIVE_AFTER_MS = 24 * 60 * 60 * 1000; // archive after 1 day
const DELETE_AFTER_MS = 7 * 24 * 60 * 60 * 1000; // delete after 1 week

interface SandboxSessionEntry {
  scopeKey: string;
  sandbox: any;
  createdAt: number;
  lastActiveAt: number;
  stopped: boolean;
}

const sessions = new Map<string, SandboxSessionEntry>();

export function buildSandboxScopeKey(
  scopeOrChatId: string | number,
  clerkUserId?: string
): string {
  if (clerkUserId?.trim()) {
    return `clerk:${clerkUserId.trim()}`;
  }
  const raw = String(scopeOrChatId);
  return raw.startsWith('clerk:') || raw.startsWith('chat:') ? raw : `chat:${raw}`;
}

function getDaytonaClient(): Daytona {
  const apiKey = process.env.DAYTONA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('DAYTONA_API_KEY is missing');
  }
  return new Daytona({ apiKey });
}

async function createChatSandbox(daytona: Daytona) {
  return daytona.v0.create({
    language: 'python',
  });
}

async function tryStopSandbox(sandbox: any): Promise<void> {
  if (typeof sandbox?.stop === 'function') {
    await sandbox.stop();
  }
}

async function tryStartSandbox(sandbox: any): Promise<void> {
  if (typeof sandbox?.start === 'function') {
    await sandbox.start();
  }
}

async function tryArchiveSandbox(sandbox: any): Promise<void> {
  if (typeof sandbox?.archive === 'function') {
    await sandbox.archive();
  }
}

async function tryDeleteSandbox(sandbox: any): Promise<void> {
  if (typeof sandbox?.delete === 'function') {
    await sandbox.delete();
  }
}

export async function sweepExpiredSandboxes(now = Date.now()): Promise<void> {
  for (const [scopeKey, entry] of sessions.entries()) {
    const idleFor = now - entry.lastActiveAt;
    const ageFor = now - entry.createdAt;

    try {
      if (ageFor >= DELETE_AFTER_MS) {
        await tryDeleteSandbox(entry.sandbox);
        sessions.delete(scopeKey);
        continue;
      }

      if (ageFor >= ARCHIVE_AFTER_MS) {
        await tryArchiveSandbox(entry.sandbox);
        entry.stopped = true;
        continue;
      }

      if (!entry.stopped && idleFor >= IDLE_STOP_MS) {
        await tryStopSandbox(entry.sandbox);
        entry.stopped = true;
      }
    } catch (err) {
      console.warn(`Daytona lifecycle sweep warning for ${scopeKey}:`, err);
    }
  }
}

export async function getOrCreateChatSandbox(
  chatId: number | string,
  clerkUserId?: string
) {
  const scopeKey = buildSandboxScopeKey(chatId, clerkUserId);
  await sweepExpiredSandboxes();

  const existing = sessions.get(scopeKey);
  if (existing) {
    if (existing.stopped) {
      try {
        await tryStartSandbox(existing.sandbox);
        existing.stopped = false;
      } catch {
        // Sandbox may have expired remotely; recreate cleanly below
        sessions.delete(scopeKey);
      }
    }

    const current = sessions.get(scopeKey);
    if (current) {
      current.lastActiveAt = Date.now();
      return current.sandbox;
    }
  }

  const daytona = getDaytonaClient();
  const sandbox = await createChatSandbox(daytona);
  const now = Date.now();

  sessions.set(scopeKey, {
    scopeKey,
    sandbox,
    createdAt: now,
    lastActiveAt: now,
    stopped: false,
  });

  return sandbox;
}

export function touchChatSandbox(chatId: number | string, clerkUserId?: string): void {
  const entry = sessions.get(buildSandboxScopeKey(chatId, clerkUserId));
  if (entry) {
    entry.lastActiveAt = Date.now();
  }
}

export async function destroyChatSandbox(
  chatId: number | string,
  clerkUserId?: string
): Promise<void> {
  const scopeKey = buildSandboxScopeKey(chatId, clerkUserId);
  const entry = sessions.get(scopeKey);
  if (!entry) return;

  sessions.delete(scopeKey);
  try {
    await tryDeleteSandbox(entry.sandbox);
  } catch (err) {
    console.warn(`Failed to delete Daytona sandbox for ${scopeKey}:`, err);
  }
}
