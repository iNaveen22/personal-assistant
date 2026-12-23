import { Inngest } from 'inngest';
import type { TelegramLinkRequestedEvent } from './link-function.js';
import type { TelegramDocumentPayload } from '../services/telegram-reply.js';
import type { AttachmentMeta } from '../services/telegram-files.js';

export interface TelegramMessageEventData {
  clerkUserId: string;
  telegramUserId: string;
  chatId: number | string;
  text?: string;
  attachments?: AttachmentMeta[];
  document?: TelegramDocumentPayload;
}

export interface TelegramMessageReceivedEvent {
  name: 'telegram/message.received';
  data: TelegramMessageEventData;
}

export type AppEvents = {
  'telegram/link.requested': TelegramLinkRequestedEvent;
  'telegram/message.received': TelegramMessageReceivedEvent;
};

export const inngest = new Inngest({
  id: 'personal-assistant',
});
