import { z } from "zod";

const TEMPLATE_TYPES = [
  "report_ready",
  "retest",
  "lifecycle_day1",
  "lifecycle_day3",
  "lifecycle_day7",
  "season_change",
] as const;

const optionalUrl = (max: number) =>
  z.union([z.string().url().max(max), z.literal("")]).refine(
    (value) => {
      if (!value) return true;
      const protocol = new URL(value).protocol;
      return (
        protocol === "https:" || (process.env.NODE_ENV !== "production" && protocol === "http:")
      );
    },
    { message: "通知链接必须使用 HTTPS（非生产环境可使用 HTTP）" }
  );

export const sendTemplateSchema = z
  .object({
    userId: z.string().regex(/^[a-z][0-9a-z]{5,31}$/i, "invalid user id"),
    templateType: z.enum(TEMPLATE_TYPES).default("report_ready"),
    dedupeKey: z.string().min(1).max(180).optional(),
    score: z.number().optional(),
    primaryConcern: z.string().min(1).max(100).optional(),
    reportUrl: optionalUrl(500).optional(),
    sessionId: z.string().max(64).optional(),
    lastTestAt: z.string().datetime().optional(),
    userName: z.string().max(50).optional(),
    productName: z.string().max(100).optional(),
    productUrl: optionalUrl(1000).optional(),
    feedbackUrl: optionalUrl(500).optional(),
    season: z.string().max(50).optional(),
    recommendUrl: optionalUrl(500).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.templateType !== "report_ready") return;
    if (body.score === undefined) {
      ctx.addIssue({ code: "custom", path: ["score"], message: "报告通知缺少 score" });
    }
    if (!body.primaryConcern) {
      ctx.addIssue({
        code: "custom",
        path: ["primaryConcern"],
        message: "报告通知缺少 primaryConcern",
      });
    }
    if (!body.reportUrl) {
      ctx.addIssue({ code: "custom", path: ["reportUrl"], message: "报告通知缺少 reportUrl" });
    }
  });
