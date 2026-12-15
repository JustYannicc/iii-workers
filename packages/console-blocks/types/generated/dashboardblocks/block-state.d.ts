import { type ComponentProps, type ReactNode } from 'react';
declare function Skeleton({ className, ...props }: ComponentProps<'div'>): import("react").JSX.Element;
declare function SkeletonText({ className, ...props }: ComponentProps<'span'>): import("react").JSX.Element;
type BlockStatus = 'loading' | 'error';
type BlockState = BlockStatus | 'empty';
type BlockData = readonly unknown[] | string | number | object | null | undefined;
interface BlockStateProps {
    /**
     * Shown under "Couldn’t load" while `status` is `'error'`: one sentence for people on
     * what went wrong and what to do, such as `The query took too long. Try a shorter range.`
     * Never the raw error.
     */
    errorMessage?: string;
    status?: BlockStatus;
}
/** `data` is empty when it's left out, `null`, `''` or `[]`. */
declare function getBlockState(status: BlockStatus | undefined, data: BlockData): "empty" | BlockStatus | undefined;
interface BlockStateProviderProps {
    children: ReactNode;
    errorMessage?: string;
    state?: BlockState;
}
declare function BlockStateProvider({ children, errorMessage, state }: BlockStateProviderProps): import("react").JSX.Element;
declare function useBlockState(): BlockState | undefined;
interface BlockStateTextProps {
    className?: string;
    /** Says what belongs here when there's nothing yet, in place of "No data". */
    emptyMessage?: ReactNode;
    /** Shows this state instead of the block's own. */
    state?: BlockState;
    /** `short` sizes the loading placeholder to fit beside a title. @default 'sentence' */
    variant?: 'sentence' | 'short';
}
declare function BlockStateText({ className, emptyMessage, state: shown, variant, }: BlockStateTextProps): import("react").JSX.Element | null;
interface BlockReadyProps {
    children: ReactNode;
    /** Sizes the placeholder line shown while loading, such as `text-xs`. */
    className?: string;
}
declare function BlockReady({ children, className }: BlockReadyProps): string | number | bigint | boolean | import("react").JSX.Element | Iterable<ReactNode> | Promise<string | number | bigint | boolean | Iterable<ReactNode> | import("react").ReactElement<unknown, string | import("react").JSXElementConstructor<any>> | import("react").ReactPortal | null | undefined> | null | undefined;
interface BlockStateRowsProps {
    className?: string;
    /** Says what belongs here when there's nothing yet, in place of "No data". */
    emptyMessage?: ReactNode;
    /** How many rows to sketch while loading. @default 4 */
    rows?: number;
    /** Drawn while loading in place of the default rows: the block's own rows and headings in outline, which lay themselves out, so the list keeps its shape when they arrive. `className` then styles only the message. */
    skeleton?: ReactNode;
}
declare function BlockStateRows({ className, emptyMessage, rows, skeleton, }: BlockStateRowsProps): import("react").JSX.Element | null;
interface BlockBusyProps {
    busy: boolean;
    children: ReactNode;
    className?: string;
    label: string;
}
declare function BlockBusy({ busy, children, className, label }: BlockBusyProps): import("react").JSX.Element;
declare function BlockBusyIndicator({ className, label, }: {
    className?: string;
    label?: string;
}): import("react").JSX.Element;
interface BlockMessageProps {
    action?: ReactNode;
    className?: string;
    description?: ReactNode;
    icon?: ReactNode;
    title: string;
    tone?: 'default' | 'error';
}
declare function BlockMessage({ action, className, description, icon, title, tone, }: BlockMessageProps): import("react").JSX.Element;
type LoadStatus = 'idle' | 'loading' | 'refreshing' | 'success' | 'error';
declare function useBlockData<T>(load: () => Promise<T>, { keepData }?: {
    keepData?: boolean | undefined;
}): {
    data: T | undefined;
    error: unknown;
    reload: (options?: {
        clear?: boolean;
    }) => Promise<void>;
    status: LoadStatus;
};
export { BlockBusy, BlockBusyIndicator, BlockMessage, BlockReady, BlockStateProvider, BlockStateRows, BlockStateText, Skeleton, SkeletonText, getBlockState, useBlockData, useBlockState, };
export type { BlockBusyProps, BlockData, BlockMessageProps, BlockReadyProps, BlockState, BlockStateProps, BlockStateProviderProps, BlockStateRowsProps, BlockStateTextProps, BlockStatus, LoadStatus, };
