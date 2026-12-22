import { inngest } from './client.js';
import { sendTelegramAiReply } from '../services/telegram-reply.js';
export const telegramReplyFn = inngest.createFunction({
    id: 'telegram-reply',
    retries: 3,
    triggers: [{ event: 'telegram/message.received' }],
}, async ({ event, step }) => {
    const data = event.data;
    await step.run('generate-and-send-reply', async () => {
        await sendTelegramAiReply({
            chatId: data.chatId,
            text: data.text ?? '',
            attachments: data.attachments ?? [],
            document: data.document,
        });
    });
    return { ok: true, chatId: data.chatId };
});
