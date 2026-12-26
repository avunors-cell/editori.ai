import "@fontsource-variable/manrope";
import "@fontsource-variable/jetbrains-mono";
import "./style.css";
export const metadata = {
  title: "Cutroom — Video workspace",
  description: "Trim, arrange and export short videos and stills.",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  const awaitingMedia =
    process.env.VERCEL === "1" && !process.env.NEXT_PUBLIC_CUTROOM_API_ORIGIN;
  return (
    <html lang="en">
      <body>
        {awaitingMedia ? (
          <main className="accountLoading">
            Cutroom staging · Media service setup is in progress.
          </main>
        ) : (
          children
        )}
      </body>
    </html>
  );
}
