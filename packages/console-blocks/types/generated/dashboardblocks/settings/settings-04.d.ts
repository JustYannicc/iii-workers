import { type BlockStateProps } from 'console-blocks/generated/dashboardblocks/block-state';
import { type ConnectionStatus } from 'console-blocks/generated/dashboardblocks/settings';
import { type ReactNode } from 'react';
interface Integration {
    category: string;
    description: string;
    detail?: string;
    id: string;
    logo?: ReactNode;
    name: string;
    status: ConnectionStatus;
}
interface Settings4Props extends BlockStateProps {
    description: string;
    /** Leave out, or pass none, to show the empty state. */
    integrations?: Integration[];
    onConfigure?: (id: string) => void;
    onConnect?: (id: string) => void;
    onDisconnect?: (id: string) => void;
    title: string;
}
declare const exampleProps: Settings4Props;
declare const Settings4: (props: Settings4Props) => import("react").JSX.Element;
export { Settings4, exampleProps as settings4ExampleProps, type Integration, type Settings4Props, };
