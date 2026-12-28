import "@fontsource-variable/manrope";
import "@fontsource-variable/jetbrains-mono";
import "./style.css";
import "./studio-design.css";
import { ClerkProvider } from "@clerk/nextjs";
import { clerkPublishableKey } from "./clerk-config";
import { apiOrigin } from "./origin";
export const metadata = {
  title: "Editori — AI video and photo editor",
  description: "Describe the edit, review the result, and export your video or photo.",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  const awaitingSetup =
    (process.env.VERCEL === "1" && !apiOrigin) ||
    (apiOrigin && !clerkPublishableKey);
  return (
    <html lang="en">
      <body>
        {awaitingSetup ? (
          <main className="accountLoading">Editori setup is in progress.</main>
        ) : clerkPublishableKey ? (
          <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up">
            {children}
          </ClerkProvider>
        ) : (
          children
        )}
      </body>
    </html>
  );
}
