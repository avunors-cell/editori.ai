import { SignIn } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { clerkPublishableKey } from "../../clerk-config";

export default function Page() {
  if (!clerkPublishableKey) redirect("/");
  return (
    <main className="accountLoading">
      <SignIn signUpUrl="/sign-up" fallbackRedirectUrl="/" />
    </main>
  );
}
