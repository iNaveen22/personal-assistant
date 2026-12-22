import { inngest } from './client.js';
import { sendTelegramAiReply } from '../services/telegram-reply.js';

interface TelegramMessageEventData {
  chatId: number | string;
  text: string;
}

export const telegramReplyFn = inngest.createFunction(
  {
    id: 'telegram-reply',
    retries: 3,
    triggers: [{ event: 'telegram/message.received' }],
  },
  async ({ event, step }) => {
    const { chatId, text } = event.data as TelegramMessageEventData;

    await step.run('generate-and-send-reply', async () => {
      await sendTelegramAiReply({ chatId, text });
    });

    return { ok: true, chatId };
  }
);
