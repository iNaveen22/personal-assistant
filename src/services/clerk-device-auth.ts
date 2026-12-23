import { createClerkClient } from '@clerk/backend';
import { decodeJwt } from 'jose';

export interface ClerkOAuthMetadata {
  device_authorization_endpoint?: string;
  token_endpoint?: string;
  grant_types_supported?: string[];
}

export interface DeviceAuthorizationResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete?: string;
  expires_in: number;
  interval?: number;
}

export interface DeviceTokenSuccess {
  status: 'approved';
  access_token: string;
  id_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  clerkUserId: string | null;
}

export type DeviceTokenPollResult =
  | DeviceTokenSuccess
  | { status: 'pending' }
  | { status: 'slow_down' }
  | { status: 'expired' }
  | { status: 'denied' }
  | { status: 'error'; error: string; description?: string };

const DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const METADATA_TTL_MS = 10 * 60 * 1000;

let cachedMetadata: { expiresAt: number; data: ClerkOAuthMetadata } | null = null;

function getIssuerBaseUrl(): string {
  const explicit =
    process.env.CLERK_FRONTEND_API_URL?.trim() ||
    process.env.CLERK_ISSUER_URL?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, '');
  }

  const pk = process.env.CLERK_PUBLISHABLE_KEY?.trim();
  if (pk) {
    const encoded = pk.replace(/^pk_(test|live)_/, '');
    try {
      const decoded = Buffer.from(encoded, 'base64')
        .toString('utf8')
        .replace(/\$$/, '');
      if (decoded.includes('.')) {
        return `https://${decoded.replace(/\/+$/, '')}`;
      }
    } catch {
      // Ignore malformed publishable key
    }
  }

  throw new Error(
    'Missing CLERK_FRONTEND_API_URL (or CLERK_ISSUER_URL) for Clerk OAuth device authorization.'
  );
}

function getClientId(): string {
  const clientId = process.env.CLERK_OAUTH_CLIENT_ID?.trim();
  if (!clientId) {
    throw new Error('Missing CLERK_OAUTH_CLIENT_ID environment variable.');
  }
  return clientId;
}

function getClientSecret(): string | undefined {
  const secret = process.env.CLERK_OAUTH_CLIENT_SECRET?.trim();
  return secret || undefined;
}

export async function discoverClerkOAuthMetadata(): Promise<ClerkOAuthMetadata> {
  const now = Date.now();
  if (cachedMetadata && cachedMetadata.expiresAt > now) {
    return cachedMetadata.data;
  }

  const baseUrl = getIssuerBaseUrl();
  const candidates = [
    `${baseUrl}/.well-known/oauth-authorization-server`,
    `${baseUrl}/.well-known/openid-configuration`,
  ];

  let merged: ClerkOAuthMetadata = {};

  for (const url of candidates) {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      const json = (await res.json()) as ClerkOAuthMetadata;
      merged = {
        ...merged,
        ...json,
        device_authorization_endpoint:
          json.device_authorization_endpoint ?? merged.device_authorization_endpoint,
        token_endpoint: json.token_endpoint ?? merged.token_endpoint,
      };
      if (merged.device_authorization_endpoint && merged.token_endpoint) {
        break;
      }
    } catch {
      // Try next metadata URL
    }
  }

  if (!merged.device_authorization_endpoint) {
    merged.device_authorization_endpoint = `${baseUrl}/oauth/device_authorization`;
  }
  if (!merged.token_endpoint) {
    merged.token_endpoint = `${baseUrl}/oauth/token`;
  }

  cachedMetadata = {
    expiresAt: now + METADATA_TTL_MS,
    data: merged,
  };

  return merged;
}

export async function startDeviceAuthorization(
  scope = 'openid profile email offline_access'
): Promise<DeviceAuthorizationResponse> {
  const metadata = await discoverClerkOAuthMetadata();
  const endpoint = metadata.device_authorization_endpoint!;
  const clientId = getClientId();
  const clientSecret = getClientSecret();

  const body = new URLSearchParams({
    client_id: clientId,
    scope,
  });

  if (clientSecret) {
    body.set('client_secret', clientSecret);
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
  });

  const payload = (await res.json().catch(() => ({}))) as Partial<DeviceAuthorizationResponse> & {
    error?: string;
    error_description?: string;
  };

  if (!res.ok || !payload.device_code || !payload.user_code || !payload.verification_uri) {
    throw new Error(
      `Clerk device authorization failed (${res.status}): ${payload.error ?? 'invalid_response'} ${
        payload.error_description ?? ''
      }`.trim()
    );
  }

  return {
    device_code: payload.device_code,
    user_code: payload.user_code,
    verification_uri: payload.verification_uri,
    verification_uri_complete: payload.verification_uri_complete,
    expires_in: typeof payload.expires_in === 'number' ? payload.expires_in : 600,
    interval: typeof payload.interval === 'number' ? payload.interval : 5,
  };
}

function decodeJwtSubject(token?: string): string | null {
  if (!token) return null;
  try {
    const claims = decodeJwt(token);
    return typeof claims.sub === 'string' && claims.sub.length > 0 ? claims.sub : null;
  } catch {
    return null;
  }
}

async function resolveClerkUserIdFromTokens(
  idToken?: string,
  accessToken?: string
): Promise<string | null> {
  const fromJwt = decodeJwtSubject(idToken) ?? decodeJwtSubject(accessToken);
  if (fromJwt) return fromJwt;

  // Fallback for opaque tokens using Clerk's OAuth userinfo endpoint
  if (accessToken) {
    const baseUrl = getIssuerBaseUrl();
    try {
      const res = await fetch(`${baseUrl}/oauth/userinfo`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (res.ok) {
        const info = (await res.json()) as { sub?: string; id?: string };
        const candidate = info.sub ?? info.id;
        if (typeof candidate === 'string' && candidate.length > 0) {
          const secretKey = process.env.CLERK_SECRET_KEY?.trim();
          if (secretKey) {
            const clerk = createClerkClient({ secretKey });
            const user = await clerk.users.getUser(candidate).catch(() => null);
            if (user?.id) return user.id;
          }
          return candidate;
        }
      }
    } catch {
      // Fall through
    }
  }

  return null;
}

export async function pollDeviceToken(deviceCode: string): Promise<DeviceTokenPollResult> {
  const metadata = await discoverClerkOAuthMetadata();
  const endpoint = metadata.token_endpoint!;
  const clientId = getClientId();
  const clientSecret = getClientSecret();

  const body = new URLSearchParams({
    grant_type: DEVICE_CODE_GRANT,
    device_code: deviceCode,
    client_id: clientId,
  });

  if (clientSecret) {
    body.set('client_secret', clientSecret);
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body,
  });

  const payload = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    id_token?: string;
    refresh_token?: string;
    token_type?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (res.ok && payload.access_token) {
    const clerkUserId = await resolveClerkUserIdFromTokens(
      payload.id_token,
      payload.access_token
    );

    return {
      status: 'approved',
      access_token: payload.access_token,
      id_token: payload.id_token,
      refresh_token: payload.refresh_token,
      token_type: payload.token_type,
      expires_in: payload.expires_in,
      scope: payload.scope,
      clerkUserId,
    };
  }

  switch (payload.error) {
    case 'authorization_pending':
      return { status: 'pending' };
    case 'slow_down':
      return { status: 'slow_down' };
    case 'expired_token':
      return { status: 'expired' };
    case 'access_denied':
      return { status: 'denied' };
    default:
      return {
        status: 'error',
        error: payload.error ?? `http_${res.status}`,
        description: payload.error_description,
      };
  }
}
