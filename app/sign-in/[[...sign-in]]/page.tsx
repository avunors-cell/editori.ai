import { SignIn } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { clerkPublishableKey } from "../../clerk-config";
import { AuthStage } from "../../auth-stage";

export default function Page() {
  if (!clerkPublishableKey) redirect("/workspace?auth=sign-in");
  return (
    <AuthStage>
      <SignIn signUpUrl="/sign-up" fallbackRedirectUrl="/workspace" />
    </AuthStage>
  );
}
