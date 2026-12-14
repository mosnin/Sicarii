"use client";

import { SpinnerArc } from "@/components/jiggicons";
import { cn } from "@/lib/utils";
import type { JiggiconProps } from "jiggicons-react";

export const Spinner = (props: JiggiconProps) => {
  const { "aria-label": ariaLabel, className, ...rest } = props;

  return (
    <SpinnerArc
      title={ariaLabel ?? "Loading"}
      animate="none"
      className={cn("size-4 animate-spin", className)}
      data-slot="spinner"
      role="status"
      {...rest}
    />
  );
};
