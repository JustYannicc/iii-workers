import { type BlockStateProps } from 'console-blocks/generated/dashboardblocks/block-state';
import { type FormErrors } from 'console-blocks/generated/dashboardblocks/forms';
type NewCustomer = {
    company: string;
    email: string;
    name: string;
    notes: string;
    plan: string;
};
interface Customer {
    email: string;
    name: string;
    plan: string;
}
interface Forms2Props extends BlockStateProps {
    /** Leave out, or pass none, to show the empty state. */
    customers?: Customer[];
    onCreate?: (values: NewCustomer) => Promise<FormErrors<NewCustomer> | void>;
    plans: string[];
    title: string;
}
declare const exampleProps: Forms2Props;
declare const Forms2: (props: Forms2Props) => import("react").JSX.Element;
export { Forms2, exampleProps as forms2ExampleProps, type Forms2Props };
