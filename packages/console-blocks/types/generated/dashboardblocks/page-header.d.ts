import { type ReactNode } from 'react';
declare function PageHeader({ children, className, }: {
    children: ReactNode;
    className?: string;
}): import("react").JSX.Element;
declare function PageHeaderRow({ children, className, }: {
    children: ReactNode;
    className?: string;
}): import("react").JSX.Element;
interface PageHeaderHeadingProps {
    badge?: ReactNode;
    className?: string;
    description?: ReactNode;
    media?: ReactNode;
    title: ReactNode;
    wrap?: boolean;
}
declare function PageHeaderHeading({ badge, className, description, media, title, wrap, }: PageHeaderHeadingProps): import("react").JSX.Element;
declare function PageHeaderActions({ children, className, }: {
    children: ReactNode;
    className?: string;
}): import("react").JSX.Element;
interface PageHeaderFact {
    detail?: ReactNode;
    label: string;
    value: ReactNode;
}
declare function PageHeaderFacts({ className, items, }: {
    className?: string;
    items: PageHeaderFact[];
}): import("react").JSX.Element;
declare function BackLink({ children, className, href, }: {
    children: ReactNode;
    className?: string;
    href: string;
}): import("react").JSX.Element;
interface PageTab {
    badge?: ReactNode;
    href: string;
    /** Shown before the title. */
    icon?: ReactNode;
    /** The link's id, for a page that moves focus to the tab, such as after it saved a view. */
    id?: string;
    /** Shown after the title, such as a dot for a view with changes that aren't saved yet. */
    indicator?: ReactNode;
    title: string;
}
declare function PageTabs({ className, items, label, pathname, }: {
    className?: string;
    items: PageTab[];
    label?: string;
    pathname: string;
}): import("react").JSX.Element;
interface TabLinksProps {
    className?: string;
    /** @default the tab whose href is the pathname */
    isActive?: (href: string) => boolean;
    items: PageTab[];
    pathname: string;
    /** `pill` fills the open tab, for a row of tabs in a bar. @default 'line' */
    variant?: 'line' | 'pill';
}
declare function TabLinks({ className, isActive, items, pathname, variant, }: TabLinksProps): import("react").JSX.Element;
/**
 * The ids of a rail's items that don't fit beside its More menu, keeping the
 * active one shown. Each item has `data-rail='item'` and a `data-rail-id`;
 * what always shows has `data-rail='fixed'`, and the menu `data-rail='more'`.
 */
declare function getHiddenRailItems(rail: HTMLElement, activeId: string | undefined): string[];
/** Measures the rail on every resize and when `items` change; see `getHiddenRailItems`. */
declare function useHiddenRailItems<T extends HTMLElement>(activeId: string | undefined, items: unknown): readonly [import("react").RefObject<T | null>, string[]];
interface ActionsMenuItem {
    /** Shown after the label, such as a count. */
    badge?: ReactNode;
    /** Makes the item a link. */
    href?: string;
    icon?: ReactNode;
    label: string;
    onSelect?: () => void;
    variant?: 'default' | 'destructive';
}
declare function ActionsMenu({ children, className, count, disabled, icon, id, items, label, size, triggerClassName, variant, }: {
    /** A text trigger, such as "More", in place of the icon button. */
    children?: ReactNode;
    /** Classes for the trigger, such as showing it only while its row is hovered. */
    className?: string;
    /** Shown as a tag after a text trigger, such as how many items the menu holds: a number, or a `Tag` with a tone. */
    count?: ReactNode;
    disabled?: boolean;
    /** The icon button's icon, such as a chevron for the menu half of a split button. @default an ellipsis */
    icon?: ReactNode;
    /** The trigger's id, for a page that moves focus back to it, such as after a dialog the menu opened. */
    id?: string;
    items: ActionsMenuItem[];
    /** Names the icon button. @default 'More actions' */
    label?: string;
    /** The icon button's size. @default 'icon' */
    size?: 'icon' | 'icon-sm' | 'icon-xs';
    /** Draws a text trigger as plain markup with these classes, such as a tab's, in place of a ghost button. */
    triggerClassName?: string;
    /** The icon button's variant: the one beside it when it is the menu half of a split button, `ghost` in a row. @default 'outline' */
    variant?: 'default' | 'ghost' | 'outline' | 'secondary';
}): import("react").JSX.Element;
export { ActionsMenu, BackLink, PageHeader, PageHeaderActions, PageHeaderFacts, PageHeaderHeading, PageHeaderRow, PageTabs, TabLinks, getHiddenRailItems, useHiddenRailItems, };
export type { ActionsMenuItem, PageHeaderFact, PageHeaderHeadingProps, PageTab, TabLinksProps, };
