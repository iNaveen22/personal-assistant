import { resolveClerkUserId } from './channel-links.js';
import {
  startDeviceAuthorization,
  type DeviceAuthorizationResponse,
} from './clerk-device-auth.js';

export type TelegramGateResult =
  | { allowed: true; clerkUserId: string }
  | {
      allowed: false;
      needsLink: boolean;
      replyText?: string;
      verificationUrl?: string;
      deviceAuth?: Pick<
        DeviceAuthorizationResponse,
        'device_code' | 'interval' | 'expires_in'
      >;
    };

export async function gateTelegramUser(params: {
  telegramUserId: number | string;
  text: string;
}): Promise<TelegramGateResult> {
  const externalUserId = String(params.telegramUserId);

  const clerkUserId = await resolveClerkUserId('telegram', externalUserId);
  if (clerkUserId) {
    return { allowed: true, clerkUserId };
  }

  try {
    const auth = await startDeviceAuthorization();
    const verificationUrl = auth.verification_uri_complete ?? auth.verification_uri;

    return {
      allowed: false,
      needsLink: true,
      verificationUrl,
      deviceAuth: {
        device_code: auth.device_code,
        interval: auth.interval,
        expires_in: auth.expires_in,
      },
      replyText: [
        'Connect your Clerk account to use this bot.',
        `Code: ${auth.user_code}`,
        'Tap the button below to sign in and approve. Once approved, I will confirm here.',
      ].join('\n'),
    };
  } catch (err) {
    console.error('Clerk device authorization failed:', err);
    return {
      allowed: false,
      needsLink: false,
      replyText: 'Could not start Clerk sign-in right now. Please try again in a moment.',
    };
  }
}
