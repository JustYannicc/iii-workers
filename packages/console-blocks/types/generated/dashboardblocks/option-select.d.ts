import type { KeyboardEvent, ReactNode, Ref } from 'react';
interface SelectOption<V extends string = string> {
    disabled?: boolean;
    /** Shown before the label, in the menu and once picked, such as a country's flag. */
    icon?: ReactNode;
    label: string;
    value: V;
}
interface OptionSelectProps<V extends string = string> {
    'aria-describedby'?: string;
    'aria-invalid'?: boolean;
    'aria-label'?: string;
    className?: string;
    defaultOpen?: boolean;
    disabled?: boolean;
    id?: string;
    name?: string;
    onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
    onOpenChange?: (open: boolean) => void;
    onValueChange?: (value: V) => void;
    options: readonly SelectOption<V>[];
    /** Shown while `value` is `null`. */
    placeholder?: string;
    ref?: Ref<HTMLButtonElement>;
    size?: 'default' | 'sm';
    value: V | null;
    [data: `data-${string}`]: string | undefined;
}
declare function OptionSelect<V extends string>({ defaultOpen, disabled, name, onOpenChange, onValueChange, options, placeholder, value, ...props }: OptionSelectProps<V>): import("react").JSX.Element;
export { OptionSelect };
export type { OptionSelectProps, SelectOption };
