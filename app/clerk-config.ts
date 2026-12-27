import { apiOrigin } from "./origin";

const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

// Next.js inlines these values in the browser. Production builds always use
// the existing auth flow, even if a Clerk key is present in the environment.
export const clerkPublishableKey =
  process.env.NODE_ENV === "development" &&
  !apiOrigin &&
  publishableKey?.startsWith("pk_test_")
    ? publishableKey
    : undefined;
