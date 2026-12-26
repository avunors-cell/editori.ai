"use client";
import { useParams } from "next/navigation";
import { AccountGate } from "../../account";
import { VideoStudio } from "../../video-studio";

export default function VideoProjectPage() {
  const params = useParams<{ id: string }>();
  return (
    <AccountGate>
      {(account) => <VideoStudio account={account} projectId={params.id} />}
    </AccountGate>
  );
}
