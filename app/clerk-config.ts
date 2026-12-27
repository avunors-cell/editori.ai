import { apiOrigin } from "./origin";

const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
export const clerkPublishableKey =
  publishableKey &&
  (apiOrigin
    ? publishableKey.startsWith("pk_live_")
    : process.env.NODE_ENV === "development" &&
      publishableKey.startsWith("pk_test_"))
    ? publishableKey
    : undefined;
