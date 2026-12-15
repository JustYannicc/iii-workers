import { type StatusTone } from 'console-blocks/generated/dashboardblocks/status-label';
import { type ComponentProps, type ReactNode } from 'react';
type Role = 'owner' | 'admin' | 'member' | 'viewer';
declare const roleConfig: Record<Role, {
    description: string;
    label: string;
}>;
declare const roleOrder: Role[];
interface RoleMenuProps {
    className?: string;
    label: string;
    onValueChange: (role: Role) => void;
    /** @default ['admin', 'member', 'viewer'] */
    roles?: Role[];
    value: Role;
}
declare function RoleMenu({ className, label, onValueChange, roles, value, }: RoleMenuProps): import("react").JSX.Element;
interface SettingsRowProps {
    children: ReactNode;
    className?: string;
    description?: ReactNode;
    /** Give the control `aria-labelledby` this id, or `aria-describedby` for the description. */
    id?: string;
    label: ReactNode;
}
declare function SettingsRow({ children, className, description, id, label }: SettingsRowProps): import("react").JSX.Element;
type ConnectionStatus = 'connected' | 'disconnected' | 'error' | 'importing' | 'paused' | 'revoked';
declare const connectionStatusConfig: Record<ConnectionStatus, {
    icon: ReactNode;
    label: string;
    tone: StatusTone;
}>;
declare function ConnectionStatusLabel({ className, label, status, }: {
    className?: string;
    label?: string;
    status: ConnectionStatus;
}): import("react").JSX.Element;
interface ConnectionRowProps extends Omit<ComponentProps<'div'>, 'title'> {
    /** Buttons for what can be done now: Connect, Reconnect, Disconnect. */
    actions?: ReactNode;
    /** What it does, or what's wrong, in a sentence. */
    description?: ReactNode;
    /** Drawn in a square at the start of the row. */
    logo?: ReactNode;
    /** The service's name, or a link to its page. */
    name: ReactNode;
    status: ConnectionStatus;
    /** In place of the status's own word, such as "Signed out" for `revoked`. */
    statusLabel?: string;
}
declare function ConnectionRow({ actions, children, className, description, logo, name, status, statusLabel, ...props }: ConnectionRowProps): import("react").JSX.Element;
declare function maskSecret(secret: string, prefixLength?: number): string;
declare function useCopyToClipboard(timeout?: number): {
    copied: boolean;
    copy: (text: string) => Promise<boolean>;
};
declare function CopyButton({ className, label, value, }: {
    className?: string;
    label?: string;
    value: string;
}): import("react").JSX.Element;
declare function daysBetween(from: Date, to: Date): number;
export { ConnectionRow, ConnectionStatusLabel, CopyButton, RoleMenu, SettingsRow, connectionStatusConfig, daysBetween, maskSecret, roleConfig, roleOrder, useCopyToClipboard, };
export type { ConnectionRowProps, ConnectionStatus, Role, RoleMenuProps, SettingsRowProps, };
