import StartPage from "../start";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ mode?: string | string[] }>;
}) {
  const { mode } = await searchParams;
  return <StartPage mode={mode === "photo" ? "photo" : "video"} />;
}
