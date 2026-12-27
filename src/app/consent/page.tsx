"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiGet, apiPost, ApiError, getApiErrorMessage } from "@/lib/api-client";
import { Checkbox } from "@/components/ui/Checkbox";
import { useAuth } from "@/contexts/AuthContext";
import { isSafeRelativePath, isSafeSameOriginUrlOrPath } from "@/lib/url-safety";
import { AuthHeader } from "@/components/website/auth/AuthHeader";
import { AuthFormNotice } from "@/components/website/auth/AuthFormNotice";

export const dynamic = "force-dynamic";

interface ConsentStatus {
  required: boolean;
  missing: string[];
  versions: { privacy: string; terms: string };
}

function isSafeReturnTo(value: string): boolean {
  if (typeof window === "undefined") return isSafeRelativePath(value);
  return isSafeSameOriginUrlOrPath(value, window.location.origin);
}

export default function ConsentPage() {
  const router = useRouter();
  const { refreshUser } = useAuth();
  const searchParams = useSearchParams();
  const returnTo = searchParams.get("return_to") || "/";
  const [privacy, setPrivacy] = useState(false);
  const [terms, setTerms] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [marketingTouched, setMarketingTouched] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [idempotencyKey] = useState(
    () => `consent-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const status = await apiGet<ConsentStatus>("/api/user/consent");
        if (cancelled) return;
        if (!status.required) {
          router.replace(isSafeReturnTo(returnTo) ? returnTo : "/");
          return;
        }
      } catch (err) {
        if (cancelled) return;
        const message = getApiErrorMessage(err, "请先登录");
        setError(message);
        if (err instanceof ApiError && err.status === 401) {
          const nested = `/consent?return_to=${encodeURIComponent(returnTo)}`;
          router.replace(`/login?return_to=${encodeURIComponent(nested)}`);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [returnTo, router]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!privacy || !terms) {
      setError("请先阅读并同意隐私政策与服务条款");
      return;
    }
    setSubmitting(true);
    try {
      await apiPost("/api/user/consent", {
        privacy: true,
        terms: true,
        // 仅用户主动操作营销选项时才更新，避免重签法律文件时默认未勾选而静默撤回历史营销同意
        ...(marketingTouched || marketing ? { marketing } : {}),
        idempotencyKey,
      });
      await refreshUser(true).catch(() => undefined);
      if (isSafeReturnTo(returnTo)) {
        if (returnTo.startsWith("/api/oauth/authorize")) {
          window.location.assign(returnTo);
          return;
        }
        router.replace(returnTo);
        return;
      }
      router.replace("/");
    } catch (err) {
      setError(getApiErrorMessage(err, "保存失败，请稍后重试"));
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[#F8F7F3] px-6">
        <div className="flex flex-col items-center gap-3">
          <span className="h-5 w-5 animate-spin rounded-full border-2 border-brand-charcoal/15 border-t-brand-charcoal/55" />
          <p className="text-[13px] text-brand-charcoal-light">加载中…</p>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-[#F8F7F3] px-4 py-6 sm:py-10">
      <div className="w-full max-w-xl rounded-2xl border border-brand-charcoal/10 bg-white/80 p-5 sm:p-8">
        <AuthHeader variant="mobile" title="隐私政策与条款确认" />
        <p className="text-[13px] leading-6 text-brand-charcoal/65">
          我们更新了隐私政策与服务条款。为了继续使用账户相关功能，请阅读并确认以下内容。
          营销同意为独立可选项，仅在你主动勾选或取消时更新；后续可随时撤回。
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <Checkbox
            id="consent-privacy"
            checked={privacy}
            onChange={setPrivacy}
            label={
              <span className="text-sm leading-6 text-brand-charcoal/80">
                我已阅读并同意
                <a
                  href="/privacy"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mx-1 underline underline-offset-2"
                >
                  《隐私政策》
                </a>
              </span>
            }
          />
          <Checkbox
            id="consent-terms"
            checked={terms}
            onChange={setTerms}
            label={
              <span className="text-sm leading-6 text-brand-charcoal/80">
                我已阅读并同意
                <a
                  href="/terms"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mx-1 underline underline-offset-2"
                >
                  《服务条款》
                </a>
              </span>
            }
          />
          <Checkbox
            id="consent-marketing"
            checked={marketing}
            onChange={(checked) => {
              setMarketing(checked);
              setMarketingTouched(true);
            }}
            label={
              <span className="text-sm leading-6 text-brand-charcoal/80">
                我同意接收产品资讯、活动与生日礼遇等营销信息（可选，可随时撤回）
              </span>
            }
          />

          <AuthFormNotice message={error} />

          <button
            type="submit"
            disabled={submitting}
            className="flex h-12 w-full items-center justify-center rounded-xl bg-brand-primary px-6 text-sm font-normal tracking-[0.04em] text-white transition-colors hover:bg-brand-primary-dark disabled:opacity-45"
          >
            {submitting ? "提交中…" : "确认并继续"}
          </button>
        </form>
      </div>
    </main>
  );
}
