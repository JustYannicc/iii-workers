import { type BlockStateProps } from 'console-blocks/generated/dashboardblocks/block-state';
interface PageHeader1Props extends BlockStateProps {
    /** Names the main action; `null` leaves the main action out. @default 'New order' */
    createLabel?: string | null;
    /** Leave out to show the empty state. */
    description?: string;
    /** Names the export action; `null` leaves it out. @default 'Export' */
    exportLabel?: string | null;
    onCreate?: () => void;
    onExport?: () => void;
    title: string;
}
declare const exampleProps: PageHeader1Props;
declare const PageHeader1: (props: PageHeader1Props) => import("react").JSX.Element;
export { PageHeader1, exampleProps as pageHeader1ExampleProps, type PageHeader1Props };
