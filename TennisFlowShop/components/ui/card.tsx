import * as React from "react";
import { cn } from "@/lib/utils";
import { cva, VariantProps } from "class-variance-authority";

const cardVariants = cva(
  "rounded-[var(--admin-card-radius,1rem)] border border-border bg-card text-card-foreground shadow-sm",
  {
    variants: {
      variant: {
        default: "",
        elevated: "shadow-md",
        interactive:
          "transition-[box-shadow,border-color,background-color] duration-200 hover:shadow-md",
        // 하위 호환
        outline: "",
        ghost: "border-0 bg-transparent shadow-none",
        muted: "bg-secondary text-foreground",
        elevatedGradient: "shadow-md overflow-hidden",
        feature: "rounded-panel border-border/80 bg-card shadow-soft",
        floating: "rounded-control border-border/70 bg-card/95 shadow-float",
        inverse:
          "rounded-panel border-surface-inverse-foreground/15 bg-surface-inverse text-surface-inverse-foreground shadow-soft",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

type CardProps = React.HTMLAttributes<HTMLDivElement> & VariantProps<typeof cardVariants>;

const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, variant, ...props }, ref) => (
    <div ref={ref} data-admin-card={variant ?? "default"} className={cn(cardVariants({ variant }), className)} {...props} />
  ),
);
Card.displayName = "Card";

const cardHeaderVariants = cva("flex flex-col space-y-1.5 p-[var(--admin-card-padding,1.5rem)]", {
  variants: {
    variant: {
      default: "",
      section: "bg-secondary/70 border-b border-border",
      // 하위 호환
      sectionGradient: "bg-secondary/70 border-b border-border",
    },
  },
  defaultVariants: {
    variant: "default",
  },
});

type CardHeaderProps = React.HTMLAttributes<HTMLDivElement> &
  VariantProps<typeof cardHeaderVariants>;

const CardHeader = React.forwardRef<HTMLDivElement, CardHeaderProps>(
  ({ className, variant, ...props }, ref) => (
    <div ref={ref} className={cn(cardHeaderVariants({ variant }), className)} {...props} />
  ),
);
CardHeader.displayName = "CardHeader";

const CardTitle = React.forwardRef<HTMLParagraphElement, React.HTMLAttributes<HTMLHeadingElement>>(
  ({ className, ...props }, ref) => (
    <h3
      ref={ref}
      className={cn("text-ui-card-title-lg font-ui-medium tracking-normal", className)}
      {...props}
    />
  ),
);
CardTitle.displayName = "CardTitle";

const CardDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <p ref={ref} className={cn("text-ui-body-sm text-muted-foreground", className)} {...props} />
));
CardDescription.displayName = "CardDescription";

const CardContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("p-[var(--admin-card-padding,1.5rem)] pt-0", className)} {...props} />
  ),
);
CardContent.displayName = "CardContent";

const CardFooter = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("flex items-center p-[var(--admin-card-padding,1.5rem)] pt-0", className)} {...props} />
  ),
);
CardFooter.displayName = "CardFooter";

export { Card, CardHeader, CardFooter, CardTitle, CardDescription, CardContent };
