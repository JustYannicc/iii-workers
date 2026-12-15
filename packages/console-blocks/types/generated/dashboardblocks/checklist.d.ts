import { StatusLabel, type StatusTone } from 'console-blocks/generated/dashboardblocks/status-label';
import { type ComponentProps, type ReactNode } from 'react';
type StepState = 'done' | 'current' | 'todo' | 'skipped';
interface StepStateConfig {
    icon: React.ReactNode;
    label: string;
    tone: StatusTone;
}
declare const stepStateConfig: Record<StepState, StepStateConfig>;
interface ChecklistProgress {
    done: number;
    remaining: number;
    skipped: number;
    total: number;
    /** `done` as a share of `total`, 0–100. */
    percentage: number;
}
declare function getChecklistProgress(steps: {
    state: StepState;
}[]): ChecklistProgress;
interface ChecklistNoun {
    one: string;
    other: string;
}
declare function describeChecklistProgress(progress: ChecklistProgress, noun?: ChecklistNoun): string;
declare function getNextStep<T extends {
    state: StepState;
}>(steps: T[]): T | undefined;
declare function skipStep<T extends {
    id: string;
    state: StepState;
}>(steps: T[], id: string): T[];
interface StepIndicatorProps {
    className?: string;
    index?: number;
    state: StepState;
}
declare function StepIndicator({ className, index, state }: StepIndicatorProps): import("react").JSX.Element;
declare function StepStateLabel({ className, state, ...props }: Omit<ComponentProps<typeof StatusLabel>, 'tone'> & {
    state: StepState;
}): import("react").JSX.Element;
declare const stepRailRow: {
    never: {
        item: string;
        list: string;
    };
    md: {
        item: string;
        list: string;
    };
    xl: {
        item: string;
        list: string;
    };
};
type StepRailRow = keyof typeof stepRailRow;
/** Steps in a column, each with a line at its start, that turn into a row with a line over each once the container is `row` wide, or never with `row='never'`. */
declare function StepRail({ className, row, ...props }: ComponentProps<'ol'> & {
    row?: StepRailRow;
}): import("react").JSX.Element;
interface StepRailItemProps extends Omit<ComponentProps<'li'>, 'title'> {
    /** A line under the title, such as when the step happened. */
    description?: ReactNode;
    index: number;
    state: StepState;
    title: ReactNode;
}
declare function StepRailItem({ className, description, index, state, title, ...props }: StepRailItemProps): import("react").JSX.Element;
declare function TaskCheckbox({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>): import("react").JSX.Element;
export { StepIndicator, StepRail, StepRailItem, StepStateLabel, TaskCheckbox, describeChecklistProgress, getChecklistProgress, getNextStep, skipStep, stepStateConfig, };
export type { ChecklistNoun, ChecklistProgress, StepIndicatorProps, StepRailItemProps, StepState, StepStateConfig, };
