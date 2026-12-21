import * as React from "react";
import { cn } from "@/lib/utils";

/** Native select, so phones get their own picker. Its frame comes from where it sits: SelectField, or the view's own CSS. */
function Select(props: React.ComponentProps<"select">) {
  return <select data-slot="select" {...props} />;
}

/**
 * A select with its caption inside the control. `pill` is the compact toolbar filter;
 * `form` leaves the frame to the surrounding form (the chart axis pickers).
 */
function SelectField({
  label,
  variant = "pill",
  className,
  ...props
}: React.ComponentProps<"select"> & { label: React.ReactNode; variant?: "pill" | "form" }) {
  return (
    <label className={cn(variant === "pill" && "select-field", className) || undefined}>
      <span>{label}</span>
      <Select {...props} />
    </label>
  );
}

export { Select, SelectField };
