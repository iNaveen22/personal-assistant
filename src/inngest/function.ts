import { inngest } from './client.js';
import { sendTelegramAiReply, type TelegramDocumentPayload } from '../services/telegram-reply.js';
import { type AttachmentMeta } from '../services/telegram-files.js';

interface TelegramMessageEventData {
  clerkUserId: string;
  telegramUserId: string;
  chatId: number | string;
  text?: string;
  attachments?: AttachmentMeta[];
  document?: TelegramDocumentPayload;
}

export const telegramReplyFn = inngest.createFunction(
  {
    id: 'telegram-reply',
    retries: 3,
    triggers: [{ event: 'telegram/message.received' }],
  },
  async ({ event, step }) => {
    const data = event.data as TelegramMessageEventData;

    await step.run('generate-and-send-reply', async () => {
      await sendTelegramAiReply({
        clerkUserId: data.clerkUserId,
        telegramUserId: data.telegramUserId,
        chatId: data.chatId,
        text: data.text ?? '',
        attachments: data.attachments ?? [],
        document: data.document,
      });
    });

    return { ok: true, chatId: data.chatId, clerkUserId: data.clerkUserId };
  }
);
