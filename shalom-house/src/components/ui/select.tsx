"use client";

/*
 * Adapted from the shadcn/ui Base UI Select registry.
 *
 * MIT License
 *
 * Copyright (c) 2023 shadcn
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import { Select as SelectPrimitive } from "@base-ui/react/select";
import { LineIcon } from "@/components/ui/line-icon";
import { cn } from "@/lib/utils";

const Select = SelectPrimitive.Root;
type SelectPartProps<Props> = Omit<Props, "className"> & { className?: string };

function preserveInputLineBreaks(input: HTMLInputElement | null) {
  const form = input?.form;
  if (!input || !form) return;

  // Base UI's text input strips line breaks from its current value.
  const restoreFormValue = ({ formData }: FormDataEvent) => {
    const value = input.defaultValue;
    if (/[\r\n]/.test(value) && formData.has(input.name)) formData.set(input.name, value);
  };

  form.addEventListener("formdata", restoreFormValue);
  return () => form.removeEventListener("formdata", restoreFormValue);
}

function SelectWithMultilineFormValue<Value>(props: Omit<SelectPrimitive.Root.Props<Value>, "inputRef">) {
  return <SelectPrimitive.Root {...props} inputRef={preserveInputLineBreaks} />;
}

function SelectValue({ className, ...props }: SelectPartProps<SelectPrimitive.Value.Props>) {
  return (
    <SelectPrimitive.Value
      data-slot="select-value"
      className={cn("text-safe-wrap min-w-0 flex-1", className)}
      {...props}
    />
  );
}

function SelectTrigger({ className, children, ...props }: SelectPartProps<SelectPrimitive.Trigger.Props>) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      className={cn(
        "group flex min-h-12 w-full min-w-0 items-center justify-between gap-2 rounded-control border border-border-strong bg-surface px-3 py-2 text-left text-foreground",
        "enabled:hover:bg-surface-subtle enabled:data-popup-open:bg-accent-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring aria-invalid:border-danger disabled:cursor-not-allowed disabled:bg-surface-subtle disabled:text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon
        render={
          <LineIcon
            name="chevron-right"
            size={18}
            className="pointer-events-none shrink-0 rotate-90 text-muted-foreground group-data-popup-open:-rotate-90"
          />
        }
      />
    </SelectPrimitive.Trigger>
  );
}

function SelectContent({
  className,
  children,
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset = 0,
  alignItemWithTrigger = false,
  "aria-labelledby": labelledBy,
  ...props
}: SelectPartProps<SelectPrimitive.Popup.Props> &
  Pick<SelectPrimitive.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset" | "alignItemWithTrigger">) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        alignItemWithTrigger={alignItemWithTrigger}
        positionMethod="fixed"
        collisionPadding={8}
        className="isolate z-50"
      >
        <SelectPrimitive.Popup
          data-slot="select-content"
          className={cn(
            "max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) overflow-x-hidden overflow-y-auto overscroll-contain rounded-control border border-border bg-surface p-1 text-foreground shadow-card",
            className,
          )}
          {...props}
        >
          <SelectPrimitive.List aria-labelledby={labelledBy}>{children}</SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

function SelectItem({ className, children, ...props }: SelectPartProps<SelectPrimitive.Item.Props>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "grid min-h-11 w-full cursor-default grid-cols-[minmax(0,1fr)_1.125rem] items-center gap-2 rounded-control px-3 py-2 select-none",
        "data-selected:bg-accent-soft data-selected:text-accent data-highlighted:outline-1 data-highlighted:-outline-offset-1 data-highlighted:outline-focus-ring data-highlighted:not-data-selected:bg-primary-soft data-disabled:pointer-events-none data-disabled:text-muted-foreground",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText className="text-safe-wrap min-w-0">{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator
        render={<span className="pointer-events-none" />}
      >
        <LineIcon name="circle-check" size={18} />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

export { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectWithMultilineFormValue };
