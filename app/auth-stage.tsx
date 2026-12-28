import type { ReactNode } from "react";
import { StudioBrand } from "./studio-brand";

export function AuthStage({ children }: { children: ReactNode }) {
  return (
    <main className="authStage">
      <div className="authStageForm">
        <StudioBrand />
        <div>{children}</div>
      </div>
      <div className="authStageArt" aria-hidden="true" />
    </main>
  );
}
