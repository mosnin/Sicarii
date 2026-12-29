import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  // The signed shell and marketing site share geometry and resolve actions
  // through their active theme. Keep the keyboard outline visible.
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--scalar-control-radius)] border border-transparent text-sm font-medium transition-[background-color,border-color,color] duration-(--ads-motion-fast) focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-50 cursor-pointer select-none",
  {
    variants: {
      variant: {
        // One primary action on a surface.
        default:
          "bg-(--scalar-action) text-(color:--scalar-action-text) hover:bg-(--scalar-action-hover)",
        destructive:
          "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        // Twenty "secondary": the everyday bordered button.
        outline:
          "border-border bg-background text-fg-secondary hover:bg-hover hover:text-foreground",
        // Gray fill.
        secondary:
          "bg-surface-2 text-foreground hover:bg-surface-3",
        // Twenty "tertiary": text-only until hover.
        ghost: "text-fg-secondary hover:bg-hover hover:text-foreground",
        link: "text-primary underline-offset-4 hover:underline",
        glow: "glow-button text-primary-foreground",
        // A grouped list's header toggle, its hover-only actions, the "show
        // more" line and the chips that bring a hidden group back
        // (`.glist-*` in globals.css).
        "list-row":
          "block h-auto w-full whitespace-normal rounded-none border-0 px-3 py-3 text-left font-normal text-fg-secondary hover:bg-hover aria-[current=true]:bg-surface-2 focus-visible:ring-inset",
        group: "glist-toggle",
        "group-action": "glist-act",
        "group-more": "glist-more",
        "group-chip": "glist-chip",
      },
      size: {
        default: "h-8 px-3",
        sm: "h-7 px-2 text-sm",
        md: "h-8 px-3 text-sm",
        lg: "h-9 px-4 text-sm",
        xl: "h-10 px-5 text-base",
        icon: "size-8",
        "icon-xs": "size-6",
        "icon-sm": "size-7",
        "icon-md": "size-8",
        bare: "",
      },
      // Press feedback used by composed registry components (sidebar,
      // editable). Off by default so existing buttons are unchanged.
      clickEffect: {
        true: "active:bg-pressed",
        false: "",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
      clickEffect: false,
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
