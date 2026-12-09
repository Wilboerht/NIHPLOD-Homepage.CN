export interface AdminAdvisorProfilePayload {
  profile: Record<string, string>;
  lastReportId: string | null;
  lastPlan: string | null;
  stageStartedAt: string | null;
  followUpAt: string | null;
  updatedAt: string | null;
  version: number;
  consent: {
    granted: boolean;
    version: string | null;
    grantedAt: string | null;
  };
}
