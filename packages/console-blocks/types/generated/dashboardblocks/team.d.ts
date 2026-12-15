import { type StatusLabelProps, type StatusTone } from 'console-blocks/generated/dashboardblocks/status-label';
import type { ComponentProps } from 'react';
import { Avatar } from 'console-blocks/generated/ui/avatar';
type Presence = 'online' | 'away' | 'offline';
interface Person {
    avatar?: string;
    id: string;
    name: string;
    presence?: Presence;
}
interface PresenceConfig {
    dot: string;
    label: string;
    tone: StatusTone;
}
declare const presenceConfig: Record<Presence, PresenceConfig>;
declare const presenceOrder: Presence[];
declare function getAvatarColor(name: string): string;
declare function getInitials(name: string): string;
type AvatarSize = 'sm' | 'default' | 'lg';
interface PersonAvatarProps extends Omit<ComponentProps<typeof Avatar>, 'size'> {
    person: Pick<Person, 'avatar' | 'name' | 'presence'>;
    showPresence?: boolean;
    /** @default 'default' */
    size?: AvatarSize;
}
/** Decorative: always show the person's name beside it, or in `sr-only` text. */
declare function PersonAvatar({ children, className, person, showPresence, size, ...props }: PersonAvatarProps): import("react").JSX.Element;
interface PresenceLabelProps extends Omit<StatusLabelProps, 'tone'> {
    presence: Presence;
}
declare function PresenceLabel({ children, presence, ...props }: PresenceLabelProps): import("react").JSX.Element;
interface AvatarStackProps {
    className?: string;
    label: string;
    /** Avatars shown before "+N", 4 by default. */
    max?: number;
    people: Pick<Person, 'avatar' | 'id' | 'name'>[];
    /** @default 'default' */
    size?: AvatarSize;
}
declare function AvatarStack({ className, label, max, people, size, }: AvatarStackProps): import("react").JSX.Element;
declare const workloadFill = "var(--color-chart-2)";
declare const workloadOpenFill = "color-mix(in oklab, var(--color-chart-2) 35%, transparent)";
declare const workloadOverFill = "repeating-linear-gradient(135deg, var(--color-orange-500) 0 3px, color-mix(in oklab, var(--color-orange-500) 45%, var(--color-background)) 3px 6px)";
interface WorkloadBarPart {
    /** Finished work: it keeps its fill past `capacity`, where only open work is hatched. */
    done?: boolean;
    /** A colour, such as `workloadFill` or a lighter mix of it. */
    fill: string;
    value: number;
}
interface WorkloadBarProps {
    /** What the person has, in the bar's unit. */
    assigned: number;
    /** What they can take, drawn as a tick. What's past it is hatched in orange. */
    capacity?: number;
    className?: string;
    /** Of `assigned`, what's finished: drawn solid, and the rest lighter. Leave out to draw all of `assigned` solid. */
    done?: number;
    /** A tick that marks a point on the bar without hatching past it, such as where a pace lands. */
    mark?: number;
    /** The value the full width stands for, so bars one above another share a scale. */
    max: number;
    /** `assigned` split into parts, drawn in order in place of `done` and the rest, such as done, in review and in progress. */
    parts?: WorkloadBarPart[];
    /** Grows the bar in from zero once true, as `useReveal` gives. */
    revealed: boolean;
}
/** One person's load: what they have against what they can take. Decorative: write the numbers beside it. */
declare function WorkloadBar({ assigned, capacity, className, done, mark, max, parts, revealed, }: WorkloadBarProps): import("react").JSX.Element;
interface WorkloadLegendItem {
    /** The part's fill on the bar, shown as a swatch. */
    fill: string;
    key: string;
    /** What follows the amount, such as `pts done`. */
    label: string;
    value: number;
}
/** The key under a `WorkloadBar`: each part's swatch, amount and what it is. */
declare function WorkloadLegend({ className, items, }: {
    className?: string;
    items: WorkloadLegendItem[];
}): import("react").JSX.Element;
export { AvatarStack, PersonAvatar, PresenceLabel, getAvatarColor, getInitials, presenceConfig, presenceOrder, WorkloadBar, WorkloadLegend, workloadFill, workloadOpenFill, workloadOverFill, };
export type { AvatarSize, AvatarStackProps, Person, PersonAvatarProps, Presence, PresenceConfig, PresenceLabelProps, WorkloadBarPart, WorkloadLegendItem, WorkloadBarProps, };
