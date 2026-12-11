"use client";

import { useCallback } from "react";
import { Share2 } from "lucide-react";
import { useToast } from "@/components/ui/Toast";

interface JournalShareButtonProps {
  title: string;
}

export function JournalShareButton({ title }: JournalShareButtonProps) {
  const { success } = useToast();

  const handleShare = useCallback(async () => {
    if (typeof window === "undefined") return;
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        success("链接已复制");
      } else {
        const textArea = document.createElement("textarea");
        textArea.value = url;
        document.body.appendChild(textArea);
        textArea.select();
        document.execCommand("copy");
        document.body.removeChild(textArea);
        success("链接已复制");
      }
    } catch {
      // 用户取消分享
    }
  }, [success, title]);

  return (
    <button
      type="button"
      onClick={handleShare}
      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-brand-charcoal/70 transition-colors hover:bg-brand-beige hover:text-brand-charcoal"
      aria-label="分享文章"
    >
      <Share2 className="h-5 w-5" />
    </button>
  );
}
