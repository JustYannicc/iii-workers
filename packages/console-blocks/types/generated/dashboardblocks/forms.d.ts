import { type ChangeEvent, type FocusEvent, type FormEvent, type ReactNode } from 'react';
type FormValues = Record<string, string | number | boolean | readonly string[] | null>;
type FormErrors<T extends FormValues> = Partial<Record<keyof T & string, string>>;
type SubmitResult<T extends FormValues> = void | FormErrors<T>;
interface UseSimpleFormOptions<T extends FormValues> {
    /** The saved values. When one changes, its field follows unless it has an unsaved change. */
    defaultValues: T;
    onSubmit: (values: T) => SubmitResult<T> | Promise<SubmitResult<T>>;
    validate?: (values: T) => FormErrors<T>;
}
declare function useSimpleForm<T extends FormValues>({ defaultValues, onSubmit, validate, }: UseSimpleFormOptions<T>): {
    changedFields: (keyof T & string)[];
    error: (name: keyof T & string) => {
        children: Partial<Record<keyof T & string, string>>[keyof T & string];
        id: string;
    };
    errors: Partial<Record<keyof T & string, string>>;
    field: (name: keyof T & string) => {
        'aria-describedby': string | undefined;
        'aria-invalid': boolean | undefined;
        id: string;
        name: keyof T & string;
        onBlur: (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
        onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
        value: string;
    };
    getId: (name: keyof T & string) => string;
    isDirty: boolean;
    isSubmitting: boolean;
    list: (name: keyof T & string) => {
        'aria-describedby': string | undefined;
        'aria-invalid': boolean | undefined;
        'aria-labelledby': string;
        id: string;
        name: keyof T & string;
        onValueChange: (next: string[]) => void;
        value: never[] | (T[keyof T & string] & any[]);
    };
    number: (name: keyof T & string) => {
        'aria-describedby': string | undefined;
        'aria-invalid': boolean | undefined;
        id: string;
        name: keyof T & string;
        onValueChange: (next: number | null) => void;
        value: (T[keyof T & string] & number) | null;
    };
    reset: (next?: T) => void;
    select: (name: keyof T & string) => {
        'aria-describedby': string | undefined;
        'aria-invalid': boolean | undefined;
        id: string;
        name: keyof T & string;
        onValueChange: (value: string) => void;
        value: string;
    };
    setValue: <K extends keyof T & string>(name: K, value: T[K]) => void;
    submit: (event?: FormEvent<HTMLFormElement>, { onSaved }?: {
        onSaved?: () => void;
    }) => Promise<boolean>;
    validateFields: (fields: (keyof T & string)[]) => boolean;
    values: T;
};
interface FormSectionProps {
    children: ReactNode;
    className?: string;
    description?: ReactNode;
    title: string;
}
declare function FormSection({ children, className, description, title }: FormSectionProps): import("react").JSX.Element;
interface SaveBarProps {
    className?: string;
    isDirty: boolean;
    isSubmitting: boolean;
    /** @default 'You have unsaved changes' */
    message?: string;
    onDiscard: () => void;
    /** @default 'Save changes' */
    saveLabel?: string;
}
declare function SaveBar({ className, isDirty, isSubmitting, message, onDiscard, saveLabel, }: SaveBarProps): import("react").JSX.Element | null;
interface FormStep {
    description?: string;
    title: string;
}
interface FormStepsProps {
    className?: string;
    current: number;
    steps: FormStep[];
}
declare function FormSteps({ className, current, steps }: FormStepsProps): import("react").JSX.Element;
interface FormSheetProps {
    children: ReactNode;
    className?: string;
    description?: ReactNode;
    footer: ReactNode;
    onOpenChange: (open: boolean) => void;
    onSubmit: (event: FormEvent<HTMLFormElement>) => void;
    open: boolean;
    title: string;
}
declare function FormSheet({ children, className, description, footer, onOpenChange, onSubmit, open, title, }: FormSheetProps): import("react").JSX.Element;
interface InlineEditFieldProps {
    className?: string;
    emptyLabel?: string;
    /** A sentence under the value saying what it changes, or a function that writes it from what's typed, so it follows the draft. */
    hint?: ReactNode | ((value: string) => ReactNode);
    label: string;
    /** Leave out to show the value only, with no Edit, for someone who may read it but not change it. */
    onSave?: (value: string) => string | void | Promise<string | void>;
    /** Text the value always follows, such as `tandem.app/` before a workspace's address: shown before it, and not part of what's edited. */
    prefix?: string;
    type?: 'email' | 'tel' | 'text' | 'url';
    validate?: (value: string) => string | undefined;
    value: string;
}
declare function InlineEditField({ className, emptyLabel, hint, label, onSave, prefix, type, validate, value, }: InlineEditFieldProps): import("react").JSX.Element;
declare function isEmail(value: string): boolean;
export { FormSection, FormSheet, FormSteps, InlineEditField, isEmail, SaveBar, useSimpleForm, };
export type { FormErrors, FormSectionProps, FormSheetProps, FormStep, FormStepsProps, FormValues, InlineEditFieldProps, SaveBarProps, UseSimpleFormOptions, };
