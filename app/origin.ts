// Both public names must be static references for Next.js build-time inlining.
export const apiOrigin =
  process.env.NEXT_PUBLIC_EDITORI_API_ORIGIN ??
  process.env.NEXT_PUBLIC_CUTROOM_API_ORIGIN;
