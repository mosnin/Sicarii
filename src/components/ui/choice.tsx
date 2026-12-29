"use client";

import { useMemo } from "react";
import { Select, createListCollection } from "@ark-ui/react/select";
import { Checkmark, ChevronUpDown } from "@/components/jiggicons";
import { Button } from "@/components/ui/button";
import styles from "./choice.module.css";

export type Option<T extends string = string> = { value: T; label: string; disabled?: boolean };
type Props<T extends string> = {
  label: string;
  hideLabel?: boolean;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  name?: string;
};

// Keep the positioner in the dialog tree so focus and Escape remain scoped
// to a single layer. Arrow keys, typeahead and selection come from Ark.
export function Choice<T extends string>({
  label,
  hideLabel,
  value,
  options,
  onChange,
  disabled,
  placeholder,
  name,
}: Props<T>) {
  const collection = useMemo(
    () =>
      createListCollection({
        items: [...options],
        itemToString: (item) => item.label,
        itemToValue: (item) => "v:" + item.value,
        isItemDisabled: (item) => !!item.disabled,
      }),
    [options],
  );
  return (
    <Select.Root
      collection={collection}
      name={name}
      value={["v:" + value]}
      disabled={disabled}
      className={styles.root}
      lazyMount
      unmountOnExit
      positioning={{ placement: "bottom-start", strategy: "fixed", hideWhenDetached: true }}
      onValueChange={({ items }) => {
        if (items[0]) onChange(items[0].value);
      }}
    >
      <Select.Label className={hideLabel ? "sr-only" : styles.label}>{label}</Select.Label>
      <Select.Control>
        <Select.Trigger asChild>
          <Button type="button" variant="outline" className={styles.trigger}>
            <Select.ValueText className={styles.text} placeholder={placeholder ?? "Choose"} />
            <Select.Indicator className={styles.indicator}>
              <ChevronUpDown size={14} animate="none" />
            </Select.Indicator>
          </Button>
        </Select.Trigger>
      </Select.Control>
      <Select.Positioner className={styles.position}>
        <Select.Content className={styles.content}>
          {collection.items.map((item) => (
            <Select.Item className={styles.item} key={item.value} item={item}>
              <Select.ItemText>{item.label}</Select.ItemText>
              <Select.ItemIndicator>
                <Checkmark size={14} animate="none" />
              </Select.ItemIndicator>
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Positioner>
    </Select.Root>
  );
}
