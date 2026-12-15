import type { StatusTone } from 'console-blocks/generated/dashboardblocks/status-label';
import type { ComponentProps, ReactNode } from 'react';
declare const tagToneClasses: Record<StatusTone, string>;
interface TagProps extends ComponentProps<'span'> {
    /** Drawn before the count, such as a live dot. */
    indicator?: ReactNode;
    /** `neutral` for a plain count; another tone when it needs attention. @default 'neutral' */
    tone?: StatusTone;
}
declare function Tag({ children, className, indicator, tone, ...props }: TagProps): import("react").JSX.Element;
/** Draws a plain number or string as a `Tag`; any other node as it is. */
declare function renderTag(badge: ReactNode): bigint | boolean | import("react").JSX.Element | Iterable<ReactNode> | Promise<string | number | bigint | boolean | Iterable<ReactNode> | import("react").ReactElement<unknown, string | import("react").JSXElementConstructor<any>> | import("react").ReactPortal | null | undefined> | null | undefined;
export { Tag, renderTag, tagToneClasses };
export type { TagProps };
