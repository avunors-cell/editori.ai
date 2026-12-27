import { SignUp } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { clerkPublishableKey } from "../../clerk-config";

export default function Page() {
  if (!clerkPublishableKey) redirect("/");
  return (
    <main className="accountLoading">
      <SignUp signInUrl="/sign-in" fallbackRedirectUrl="/" />
    </main>
  );
}
