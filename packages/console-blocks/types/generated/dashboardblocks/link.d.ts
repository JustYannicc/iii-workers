import { type ComponentProps, type ComponentType, type ReactNode } from 'react';
type LinkProps = ComponentProps<'a'> & {
    href: string;
};
/** A link that takes anchor props with a string `href`, such as Next.js's `Link`. */
type LinkComponent = ComponentType<LinkProps>;
interface LinkProviderProps {
    children: ReactNode;
    component: LinkComponent;
    /** Opens an in-app href with your router, for links that must not prefetch, such as one a model wrote. Leave out for a full page load. */
    navigate?: (href: string) => void;
}
declare function LinkProvider({ children, component, navigate }: LinkProviderProps): import("react").JSX.Element;
/** The router's `navigate` from `LinkProvider`, if it has one. */
declare function useLinkNavigate(): ((href: string) => void) | undefined;
/** A primary click with no modifier key, which opens a link in place rather than in a new tab or window. */
declare function isPlainClick(event: Pick<MouseEvent, 'altKey' | 'button' | 'ctrlKey' | 'metaKey' | 'shiftKey'>): boolean;
declare function Link({ children, href, ...props }: Omit<LinkProps, 'href'> & {
    href?: string;
}): import("react").JSX.Element;
export { isPlainClick, Link, LinkProvider, useLinkNavigate };
export type { LinkComponent, LinkProps, LinkProviderProps };
