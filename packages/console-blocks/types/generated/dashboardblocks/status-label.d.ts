import type { ComponentProps, ReactNode } from 'react';
type StatusTone = 'good' | 'warning' | 'bad' | 'info' | 'neutral';
declare const statusToneClasses: Record<StatusTone, string>;
interface StatusLabelProps extends ComponentProps<'span'> {
    /** Drawn before the label in a badge, in place of the dot. */
    indicator?: ReactNode;
    tone: StatusTone;
    /**
     * `badge` for a status that stands on its own; `text` for one inside a
     * sentence or a `Details` line.
     * @default 'badge'
     */
    variant?: 'badge' | 'text';
}
declare function StatusLabel({ children, className, indicator, tone, variant, ...props }: StatusLabelProps): import("react").JSX.Element;
export { StatusLabel, statusToneClasses };
export type { StatusLabelProps, StatusTone };
