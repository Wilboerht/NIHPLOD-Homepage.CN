"use client";

import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/Input";
import { applyBaScopeChannelSelection, parseBaScopeChannelSelection } from "@/lib/ba-certificates";

interface BaCertificateChannelPickerProps {
  channels: string[];
  scopeText: string;
  onChange: (scopeText: string) => void;
  label?: string;
  disabled?: boolean;
  className?: string;
}

/** 授权平台多选：选择结果写入授权范围第二行，与 BA 子站签发表单保持一致。 */
export function BaCertificateChannelPicker({
  channels,
  scopeText,
  onChange,
  label = "授权平台",
  disabled = false,
  className,
}: BaCertificateChannelPickerProps) {
  const { selected, custom } = parseBaScopeChannelSelection(scopeText, channels);
  const otherSelected = selected.includes("其他");

  const toggleChannel = (channel: string) => {
    const next = selected.includes(channel)
      ? selected.filter((item) => item !== channel)
      : [...selected, channel];
    onChange(applyBaScopeChannelSelection(scopeText, next, custom));
  };

  return (
    <div className={className}>
      <span className="block text-sm font-medium text-ink">{label}</span>
      <div role="group" aria-label={label} className="mt-2 flex flex-wrap gap-2">
        {channels.map((channel) => {
          const active = selected.includes(channel);
          return (
            <button
              key={channel}
              type="button"
              role="checkbox"
              aria-checked={active}
              disabled={disabled}
              onClick={() => toggleChannel(channel)}
              className={cn(
                "inline-flex min-h-8 items-center rounded-full border px-3 text-sm transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-brand-primary/40 disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-11",
                active
                  ? "border-brand-primary/40 bg-brand-primary/10 font-medium text-brand-primary"
                  : "border-line bg-surface text-ink-muted hover:border-line-strong hover:text-ink"
              )}
            >
              {channel}
            </button>
          );
        })}
      </div>
      {otherSelected && (
        <Input
          aria-label="其他平台名称"
          placeholder="请输入其他平台名称"
          value={custom}
          disabled={disabled}
          onChange={(event) =>
            onChange(applyBaScopeChannelSelection(scopeText, selected, event.target.value))
          }
          className="mt-2 max-w-xs"
        />
      )}
      <p className="mt-2 text-xs text-ink-muted">平台选择会同步到授权范围第二行。</p>
    </div>
  );
}
