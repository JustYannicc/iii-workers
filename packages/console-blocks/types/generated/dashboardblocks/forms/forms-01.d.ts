import { type BlockStateProps } from 'console-blocks/generated/dashboardblocks/block-state';
import { type FormErrors } from 'console-blocks/generated/dashboardblocks/forms';
type WorkspaceSettings = {
    bio: string;
    email: string;
    name: string;
    slug: string;
    timezone: string;
    weeklyDigest: boolean;
    workspaceName: string;
};
interface Forms1Props extends BlockStateProps {
    /** Leave out to show the empty state. */
    defaultValues?: WorkspaceSettings;
    description: string;
    domain: string;
    onSubmit?: (values: WorkspaceSettings) => Promise<FormErrors<WorkspaceSettings> | void>;
    timezones: {
        label: string;
        value: string;
    }[];
    title: string;
}
declare const exampleProps: Forms1Props;
declare const Forms1: (props: Forms1Props) => import("react").JSX.Element;
export { Forms1, exampleProps as forms1ExampleProps, type Forms1Props };
