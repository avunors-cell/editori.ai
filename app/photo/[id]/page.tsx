"use client";
import { useParams } from "next/navigation";
import { AccountGate } from "../../account";
import { PhotoStudio } from "../../photo-studio";

export default function PhotoProjectPage() {
  const params = useParams<{ id: string }>();
  return (
    <AccountGate>
      {(account) => <PhotoStudio account={account} projectId={params.id} />}
    </AccountGate>
  );
}
