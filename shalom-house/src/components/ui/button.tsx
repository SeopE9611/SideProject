import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

const variants = {
  primary: "border-transparent bg-primary text-primary-foreground not-disabled:hover:bg-primary-hover",
  secondary: "border-border-strong bg-surface text-primary not-disabled:hover:bg-primary-soft",
  outline: "border-primary bg-transparent text-primary not-disabled:hover:bg-primary-soft",
};

type ButtonStyle = {
  variant?: keyof typeof variants;
  className?: string;
};

export function buttonClassName({ variant = "primary", className }: ButtonStyle = {}) {
  return cn(
    "inline-flex min-h-12 items-center justify-center gap-2 rounded-control border px-6 py-2 text-center leading-normal font-bold transition-colors duration-[var(--motion-duration-fast)] ease-standard",
    "focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus-ring",
    "disabled:cursor-not-allowed disabled:border-border-strong disabled:bg-surface-subtle disabled:text-muted-foreground",
    variants[variant],
    className,
  );
}

export function Button({ variant, className, type = "button", ...props }: ComponentProps<"button"> & ButtonStyle) {
  return <button type={type} className={buttonClassName({ variant, className })} {...props} />;
}
