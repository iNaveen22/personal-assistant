import { createClerkClient } from '@clerk/backend';

const secretKey = process.env.CLERK_SECRET_KEY;
if (!secretKey) {
  throw new Error('Missing CLERK_SECRET_KEY');
}

export const clerkClient = createClerkClient({ secretKey });

export async function getClerkUser(clerkUserId: string) {
  return clerkClient.users.getUser(clerkUserId);
}
