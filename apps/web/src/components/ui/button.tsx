import type { ButtonHTMLAttributes, Ref } from "react";

type Variant = "primary" | "secondary" | "danger" | "ghost";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-accent-contrast border-accent hover:brightness-110",
  secondary: "bg-surface text-strong border-line hover:bg-surface-2",
  danger: "bg-transparent text-danger border-danger hover:bg-danger-soft",
  ghost: "bg-transparent text-text border-transparent hover:bg-surface-2",
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  variant?: Variant;
  /** Shows a busy label and disables the button while an action runs. */
  loading?: boolean;
  loadingText?: string;
};

export function buttonClass(variant: Variant = "secondary", extra = ""): string {
  return [
    "inline-flex items-center justify-center gap-2 rounded-ws border px-3.5 py-1.5 font-mono text-[13px] lowercase",
    "transition disabled:cursor-not-allowed disabled:opacity-60",
    VARIANTS[variant],
    extra,
  ].join(" ");
}

export function Button({
  variant = "secondary",
  loading = false,
  loadingText,
  disabled,
  className = "",
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={buttonClass(variant, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? (loadingText ?? "working…") : children}
    </button>
  );
}
