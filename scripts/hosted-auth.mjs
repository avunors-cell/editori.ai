export function hostedAuthConfigured(env = process.env) {
  return Boolean(
    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_live_") &&
    env.CLERK_SECRET_KEY?.startsWith("sk_live_") &&
    env.NEXT_PUBLIC_EDITORI_API_ORIGIN &&
    env.EDITORI_MEDIA_UPSTREAM &&
    env.EDITORI_PROXY_TOKEN?.length >= 32,
  );
}

// Vercel's ignored build command returns 0 to retain the current deployment.
if (process.argv.includes("--ignore-build")) {
  process.exitCode = hostedAuthConfigured() ? 1 : 0;
}
