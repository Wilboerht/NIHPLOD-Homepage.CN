/** PC 端表单通用样式 */
export const pcInputClass =
  "w-full bg-transparent border-0 border-b border-brand-charcoal/20 rounded-none py-4 px-0 text-base tracking-wide text-brand-charcoal placeholder:text-brand-charcoal/70 placeholder:text-sm placeholder:tracking-wider placeholder:uppercase focus:outline-none focus:border-brand-primary focus-visible:ring-2 focus-visible:ring-brand-primary/15 focus-visible:ring-offset-4 transition-colors";

export const pcBtnClass =
  "flex w-full items-center justify-center gap-2 border border-[rgba(0,38,62,0.75)] bg-transparent py-4 text-[15px] font-light tracking-[0.15em] text-[#00263e] transition-[border-color,color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-[#00263e] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-[#00263e] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

/** 移动端表单标签：对齐个人中心表单标签 */
export const mobileLabelClass =
  "mb-1.5 block text-[12.5px] font-normal leading-[1.5] tracking-[0.01em] text-brand-ink-soft";

/** 移动端表单通用样式：对齐个人中心表单（暖米色浅底 + 14px 圆角，44px 高度） */
export const mobileInputBase =
  "h-11 min-w-0 rounded-[14px] border border-brand-border/70 bg-brand-surface-warm/45 px-3.5 text-[14px] font-medium text-brand-charcoal placeholder:font-light placeholder:text-brand-ink-soft/60 shadow-none transition-colors focus-visible:border-brand-charcoal/35 focus-visible:ring-2 focus-visible:ring-brand-charcoal/10 focus:outline-none";

export const mobileInputClass = `w-full ${mobileInputBase}`;
export const mobileInputFlexClass = `flex-1 ${mobileInputBase}`;

export const mobileInputErrorBase =
  "h-11 min-w-0 rounded-[14px] border border-red-400/70 bg-red-50/35 px-3.5 text-[14px] font-medium text-brand-charcoal placeholder:font-light placeholder:text-brand-ink-soft/60 shadow-none transition-colors focus-visible:border-red-500/80 focus-visible:ring-2 focus-visible:ring-red-500/10 focus:outline-none";

export const mobileInputErrorClass = `w-full ${mobileInputErrorBase}`;
export const mobileInputErrorFlexClass = `flex-1 ${mobileInputErrorBase}`;

/**
 * 移动端主按钮：对齐个人中心主按钮（暖米色胶囊 + 深色文字）
 */
export const mobileBtnClass =
  "flex h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-full bg-brand-selected px-5 text-[13.5px] font-medium tracking-[0.02em] text-brand-charcoal transition-colors hover:bg-brand-selected/85 active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100";

export const mobileSecondaryBtnClass =
  "flex h-11 cursor-pointer items-center justify-center rounded-full border border-brand-border/70 bg-white/60 px-4 text-[13px] font-normal text-brand-charcoal transition-colors hover:bg-brand-surface-warm active:scale-[0.98] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25 disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100";

export const mobileCodeBtnClass =
  "inline-flex h-11 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full border border-brand-border/70 bg-white/60 px-3.5 text-[12.5px] font-normal text-brand-charcoal transition-colors hover:bg-brand-surface-warm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100";

export const mobilePasswordToggleClass =
  "absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-brand-ink-soft transition-colors hover:bg-brand-charcoal/[0.05] hover:text-brand-charcoal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-charcoal/25";

/** PC 端输入错误态（下划线变红） */
export const pcInputErrorClass =
  "w-full bg-transparent border-0 border-b border-red-400/70 rounded-none py-4 px-0 text-base tracking-wide text-brand-charcoal placeholder:text-brand-charcoal/70 placeholder:text-sm placeholder:tracking-wider placeholder:uppercase focus:outline-none focus:border-red-500/70 focus-visible:ring-2 focus-visible:ring-red-500/15 focus-visible:ring-offset-4 transition-colors";
