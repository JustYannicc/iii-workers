import type { ReactNode } from 'react';
type DateRangePreset = '24h' | 'today' | '7d' | '30d' | '90d';
interface DateRange {
    end: Date;
    start: Date;
}
declare const DATE_RANGE_PRESETS: {
    days: number;
    label: string;
    value: DateRangePreset;
}[];
declare function getPreset(preset: DateRangePreset): {
    days: number;
    label: string;
    value: DateRangePreset;
};
declare function getDateRange(preset: DateRangePreset, today: Date): DateRange;
declare function getPreviousRange(range: DateRange): DateRange;
interface DateRangePickerProps {
    className?: string;
    onValueChange: (value: DateRangePreset) => void;
    /** The ranges to offer, in order. @default ['today', '7d', '30d', '90d'] */
    presets?: DateRangePreset[];
    /** `sm` lines the button up with small buttons beside it, such as filters. @default 'default' */
    size?: 'default' | 'sm';
    today: Date;
    value: DateRangePreset;
    /** `inline` draws the trigger as underlined text, to sit inside a sentence. */
    variant?: 'button' | 'inline';
}
declare function DateRangePicker({ className, onValueChange, presets, size, today, value, variant, }: DateRangePickerProps): import("react").JSX.Element;
interface CompareToggleProps {
    checked: boolean;
    className?: string;
    /** @default 'Compare' */
    label?: string;
    onCheckedChange: (checked: boolean) => void;
}
declare function CompareToggle({ checked, className, label, onCheckedChange, }: CompareToggleProps): import("react").JSX.Element;
interface FilterChipProps {
    className?: string;
    field: string;
    onRemove: () => void;
    value: string;
    /** `inline` reads as words, such as "region Europe", to sit inside a sentence. */
    variant?: 'chip' | 'inline';
}
declare function FilterChip({ className, field, onRemove, value, variant, }: FilterChipProps): import("react").JSX.Element;
interface Filter {
    field: string;
    value: string;
}
interface FilterField {
    field: string;
    values: string[];
}
interface FilterMenuProps {
    allLabel: string;
    children: ReactNode;
    className?: string;
    label: string;
    onValueChange: (value: string | null) => void;
    options: string[];
    value: string | null;
}
declare function FilterMenu({ allLabel, children, className, label, onValueChange, options, value, }: FilterMenuProps): import("react").JSX.Element;
interface AddFilterMenuProps {
    children: ReactNode;
    className?: string;
    fields: FilterField[];
    onFilterChange: (filter: Filter, active: boolean) => void;
    value: Filter[];
}
declare const isSameFilter: (a: Filter, b: Filter) => boolean;
declare function AddFilterMenu({ children, className, fields, onFilterChange, value, }: AddFilterMenuProps): import("react").JSX.Element;
interface ExportFormat {
    label: string;
    value: string;
}
interface ExportMenuProps {
    className?: string;
    /** Set while there's no data to export, such as when it's loading. */
    disabled?: boolean;
    /** @default CSV and PNG */
    formats?: ExportFormat[];
    onExport: (format: string) => void;
}
declare function ExportMenu({ className, disabled, formats, onExport, }: ExportMenuProps): import("react").JSX.Element;
interface DashboardHeaderTitleProps {
    className?: string;
    description?: ReactNode;
    title: string;
}
declare function DashboardHeaderTitle({ className, description, title, }: DashboardHeaderTitleProps): import("react").JSX.Element;
export { AddFilterMenu, CompareToggle, DATE_RANGE_PRESETS, DashboardHeaderTitle, DateRangePicker, ExportMenu, FilterChip, FilterMenu, getDateRange, getPreset, getPreviousRange, isSameFilter, };
export type { AddFilterMenuProps, CompareToggleProps, DateRange, DateRangePickerProps, DateRangePreset, ExportFormat, ExportMenuProps, Filter, FilterChipProps, FilterField, FilterMenuProps, };
