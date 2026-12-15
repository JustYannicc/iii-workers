import { type LinkProps } from 'console-blocks/generated/dashboardblocks/link';
import { type ComponentProps, type ReactNode } from 'react';
type DataTableDensity = 'default' | 'compact';
interface DataTableProps extends ComponentProps<'table'> {
    /** Read by screen readers only, and names the table's scrolling region. */
    caption?: ReactNode;
    /** `'compact'` fits a small table inside a headline block: rows `py-2.5`, no fixed row height. @default 'default' */
    density?: DataTableDensity;
    /** `false` leaves out the scrolling wrapper, for a parent that scrolls the table itself (a virtual list). @default true */
    scroll?: boolean;
}
declare function DataTable({ caption, children, className, density, scroll, ...props }: DataTableProps): import("react").JSX.Element;
declare function DataTableHeader({ className, ...props }: ComponentProps<'thead'>): import("react").JSX.Element;
declare function DataTableBody(props: ComponentProps<'tbody'>): import("react").JSX.Element;
declare function DataTableFooter({ className, ...props }: ComponentProps<'tfoot'>): import("react").JSX.Element;
interface DataTableRowProps extends ComponentProps<'tr'> {
    highlighted?: boolean;
}
declare function DataTableRow({ className, highlighted, ...props }: DataTableRowProps): import("react").JSX.Element;
/** A list row that a `DataTableRowLink` or `DataTableRowTrigger` inside it opens as a whole. A row someone ticked takes `data-state='selected'`, as a table row does. */
declare function DataTableListItem({ className, ...props }: ComponentProps<'li'>): import("react").JSX.Element;
interface RowTriggerOptions {
    /**
     * Cuts a long name with an ellipsis. Pass `false` to let it wrap.
     * @default true
     */
    truncate?: boolean;
}
/** Makes the whole row open what this button opens. Other controls in the row stay above it. */
declare function DataTableRowTrigger({ className, truncate, ...props }: ComponentProps<'button'> & RowTriggerOptions): import("react").JSX.Element;
/** Makes the whole row go where this link goes. Other controls in the row stay above it. */
declare function DataTableRowLink({ className, truncate, ...props }: LinkProps & RowTriggerOptions): import("react").JSX.Element;
type Align = 'start' | 'center' | 'end';
interface DataTableHeadProps extends Omit<ComponentProps<'th'>, 'align'> {
    /** @default 'start' */
    align?: Align;
    /** Keeps the column in view while the table scrolls sideways. */
    sticky?: boolean;
}
declare function DataTableHead({ align, className, sticky, ...props }: DataTableHeadProps): import("react").JSX.Element;
interface DataTableCellProps extends Omit<ComponentProps<'td'>, 'align'> {
    /** @default 'start' */
    align?: Align;
    primary?: boolean;
    /** Cuts long text with an ellipsis and gives the column the room the others leave. */
    truncate?: boolean;
}
declare function DataTableCell({ align, className, primary, truncate, ...props }: DataTableCellProps): import("react").JSX.Element;
interface DataTableRowHeadProps extends Omit<ComponentProps<'th'>, 'align' | 'scope'> {
    /** @default 'start' */
    align?: Align;
    primary?: boolean;
    /** Keeps the column in view while the table scrolls sideways. */
    sticky?: boolean;
    /** Cuts long text with an ellipsis and gives the column the room the others leave. */
    truncate?: boolean;
}
declare function DataTableRowHead({ align, className, primary, sticky, truncate, ...props }: DataTableRowHeadProps): import("react").JSX.Element;
interface DataTableGroupHeadProps extends Omit<ComponentProps<'th'>, 'scope'> {
    colSpan: number;
}
/** Goes in the first row of the `DataTableBody` whose rows it names. */
declare function DataTableGroupHead({ children, className, ...props }: DataTableGroupHeadProps): import("react").JSX.Element;
interface DataTableSpacerRowProps {
    colSpan: number;
    /** The height, in pixels, of the rows a virtual list leaves out. */
    height: number;
}
declare function DataTableSpacerRow({ colSpan, height }: DataTableSpacerRowProps): import("react").JSX.Element;
/**
 * Holds what spans a whole row (a message, a panel opened under a row) to the table's visible
 * width, so it stays in view and wraps there while the table scrolls sideways.
 */
declare function DataTableInView({ className, ...props }: ComponentProps<'div'>): import("react").JSX.Element;
interface DataTableStateRowsProps {
    colSpan: number;
    /** Sketches one cell per column while loading, aligned as listed, the first being the row's name, so the rows keep the loaded rows' columns. */
    columns?: ('start' | 'end')[];
    /** Sketches a smaller second line under the name, for rows whose name has a detail line under it. */
    detail?: boolean;
    /** What the empty row says, such as `Nobody matches these conditions.` */
    emptyMessage?: string;
    /** How many rows to sketch while loading. @default 5 */
    rows?: number;
}
declare function DataTableStateRows({ colSpan, columns, detail, emptyMessage, rows, }: DataTableStateRowsProps): import("react").JSX.Element[] | import("react").JSX.Element | null;
interface DataTablePagerProps {
    /** Controls before Previous and Next, such as a page size menu. */
    children?: ReactNode;
    className?: string;
    /** A fact after the range on the same line, such as `3 selected`. */
    detail?: ReactNode;
    /** The first row on the page, counted from 1. */
    from: number;
    onNext: () => void;
    onPrevious: () => void;
    /** The last row on the page. */
    to: number;
    total: number;
}
declare function DataTablePager({ children, className, detail, from, onNext, onPrevious, to, total, }: DataTablePagerProps): import("react").JSX.Element | null;
interface DataTableBarProps {
    className?: string;
    /** @default 'var(--color-chart-2)' */
    color?: string;
    /** Colours the fill with classes, such as a status tone's, instead of `color`. */
    fillClassName?: string;
    max: number;
    value: number;
}
declare function DataTableBar({ className, color, fillClassName, max, value, }: DataTableBarProps): import("react").JSX.Element;
export { DataTable, DataTableBar, DataTableBody, DataTableCell, DataTableFooter, DataTableGroupHead, DataTableHead, DataTableHeader, DataTableInView, DataTableListItem, DataTablePager, DataTableRow, DataTableRowHead, DataTableRowLink, DataTableRowTrigger, DataTableSpacerRow, DataTableStateRows, };
export type { DataTableBarProps, DataTableCellProps, DataTableDensity, DataTableGroupHeadProps, DataTableHeadProps, DataTablePagerProps, DataTableProps, DataTableRowHeadProps, DataTableRowProps, DataTableSpacerRowProps, DataTableStateRowsProps, };
