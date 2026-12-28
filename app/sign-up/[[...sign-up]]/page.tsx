import { SignUp } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { clerkPublishableKey } from "../../clerk-config";
import { AuthStage } from "../../auth-stage";

export default function Page() {
  if (!clerkPublishableKey) redirect("/workspace?auth=sign-up");
  return (
    <AuthStage>
      <SignUp signInUrl="/sign-in" fallbackRedirectUrl="/workspace" />
    </AuthStage>
  );
}
