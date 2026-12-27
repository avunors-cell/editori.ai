import { hostedAuthConfigured } from "./scripts/hosted-auth.mjs";

if (process.env.VERCEL === "1" && !hostedAuthConfigured())
  throw Error("Complete the hosted Clerk setup before deploying Editori.");

export default { devIndicators: false, reactStrictMode: true };
