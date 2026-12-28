/** PC 端表单通用样式 */
export const pcInputClass =
  "w-full bg-transparent border-0 border-b border-brand-charcoal/20 rounded-none py-4 px-0 text-base tracking-wide text-brand-charcoal placeholder:text-brand-charcoal/70 placeholder:text-sm placeholder:tracking-wider placeholder:uppercase focus:outline-none focus:border-brand-primary focus-visible:ring-2 focus-visible:ring-brand-primary/15 focus-visible:ring-offset-4 transition-colors";

export const pcBtnClass =
  "flex w-full items-center justify-center gap-2 border border-[rgba(0,38,62,0.75)] bg-transparent py-4 text-[15px] font-light tracking-[0.15em] text-[#00263e] transition-[border-color,color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-[#00263e] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-[#00263e] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

/** 移动端表单通用样式：柔和填充输入框 + 清晰主按钮 */
export const mobileInputBase =
  "h-12 min-w-0 rounded-[10px] border border-brand-charcoal/15 bg-white/70 px-4 text-[16px] leading-6 text-brand-charcoal placeholder:text-[14px] placeholder:tracking-normal placeholder:text-brand-charcoal/65 shadow-[inset_0_1px_2px_rgba(0,38,62,0.03)] transition-[border-color,box-shadow,background-color] focus:border-brand-primary/55 focus:bg-white focus:outline-none focus:ring-4 focus:ring-brand-primary/[0.07]";

export const mobileInputClass = `w-full ${mobileInputBase}`;
export const mobileInputFlexClass = `flex-1 ${mobileInputBase}`;

export const mobileInputErrorBase =
  "h-12 min-w-0 rounded-[10px] border border-red-400/70 bg-red-50/35 px-4 text-[16px] leading-6 text-brand-charcoal placeholder:text-[14px] placeholder:tracking-normal placeholder:text-brand-charcoal/65 transition-[border-color,box-shadow,background-color] focus:border-red-500/80 focus:bg-white focus:outline-none focus:ring-4 focus:ring-red-500/10";

export const mobileInputErrorClass = `w-full ${mobileInputErrorBase}`;
export const mobileInputErrorFlexClass = `flex-1 ${mobileInputErrorBase}`;

/**
 * 移动端主按钮：与授权确认页同款直角线框
 * - 透明底 + 深蓝 1px 细线、直角、细字重、0.15em 字距
 * - hover 仅加深边线；focus-visible 与授权页保持同一外描边
 */
export const mobileBtnClass =
  "flex h-12 w-full items-center justify-center gap-2 rounded-none border border-[rgba(0,38,62,0.75)] bg-transparent px-4 text-[15px] font-light tracking-[0.15em] text-[#00263e] transition-[border-color,color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-[#00263e] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-[#00263e] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

export const mobileSecondaryBtnClass =
  "flex h-12 items-center justify-center rounded-none border border-[rgba(0,38,62,0.32)] bg-transparent px-4 text-[15px] font-light tracking-[0.15em] text-[#00263e]/70 transition-[border-color,color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-[rgba(0,38,62,0.7)] hover:text-[#00263e] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-[#00263e] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

export const mobileCodeBtnClass =
  "inline-flex h-12 shrink-0 items-center justify-center whitespace-nowrap rounded-none border border-[rgba(0,38,62,0.32)] bg-transparent px-4 text-[13px] font-light tracking-[0.08em] text-[#00263e]/80 transition-[border-color,color,transform] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] hover:border-[rgba(0,38,62,0.7)] hover:text-[#00263e] focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-[3px] focus-visible:outline-[#00263e] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100";

export const mobilePasswordToggleClass =
  "absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-brand-charcoal/65 transition-[background-color,color,transform] duration-150 hover:bg-brand-charcoal/[0.05] hover:text-brand-charcoal active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary/30";

/** PC 端输入错误态（下划线变红） */
export const pcInputErrorClass =
  "w-full bg-transparent border-0 border-b border-red-400/70 rounded-none py-4 px-0 text-base tracking-wide text-brand-charcoal placeholder:text-brand-charcoal/70 placeholder:text-sm placeholder:tracking-wider placeholder:uppercase focus:outline-none focus:border-red-500/70 focus-visible:ring-2 focus-visible:ring-red-500/15 focus-visible:ring-offset-4 transition-colors";
