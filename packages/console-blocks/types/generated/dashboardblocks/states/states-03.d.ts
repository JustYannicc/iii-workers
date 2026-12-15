import { type BlockStateProps } from 'console-blocks/generated/dashboardblocks/block-state';
type OrderStatus = 'Paid' | 'Pending' | 'Refunded';
interface Order {
    amount: number;
    customer: string;
    id: string;
    region: string;
    status: OrderStatus;
}
interface Filter {
    field: 'region' | 'status';
    label: string;
    value: string;
}
interface States3Props extends BlockStateProps {
    defaultFilters: Filter[];
    /** Leave out, or pass none, to show the empty state. */
    orders?: Order[];
    title: string;
}
declare const exampleProps: States3Props;
declare const States3: (props: States3Props) => import("react").JSX.Element;
export { States3, exampleProps as states3ExampleProps, type States3Props };
