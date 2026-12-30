// Every OAuth app there is, for all services in one list: which accounts use it, and its edit and
// removal. The dialog's dropdown lists the same apps for one service.
import { Button } from "console-blocks/ui/button";
import type { ReactNode } from "react";

import { atService } from "../called.ts";
import { AccountName } from "./covered.tsx";
import type { App, Service } from "./service.ts";

const noneNamed = ({ inUse }: App): string =>
  inUse === true ? "In use" : "No accounts yet";

/** Where there is only room for words, such as an option: what its accounts go by. */
export const usedBy = (app: App): string =>
  app.accounts.length > 0
    ? app.accounts.map(({ tag }) => tag).join(", ")
    : noneNamed(app);

const UsedBy = ({ app }: { readonly app: App }) =>
  app.accounts.some(({ details }) => details.length > 0) ? (
    <span className="flex flex-col items-start">
      {app.accounts.map((called) => (
        <AccountName called={called} key={called.id} />
      ))}
    </span>
  ) : (
    usedBy(app)
  );

/** What its buttons call it: with the service, where another one's app can go by the same stand-in. */
const aloudAs = ({ name, saved }: App, service: Service): string =>
  saved === undefined ? name : atService(name, service.name);

/** What tells an app from the others, in one line. */
const detailsOf = (app: App): string =>
  [
    app.site,
    app.hidesClientId === true
      ? "Client ID hidden in broadcast mode"
      : `Client ID ${app.clientId}`,
    app.isDefault === true ? "New accounts use it" : undefined,
    app.noSecret === true ? "No secret saved" : undefined,
    app.outdated === true ? "For an earlier sign-in address" : undefined,
  ]
    .filter((detail) => detail !== undefined)
    .join(" · ");

export const AppsList = ({
  apps,
  locked = false,
  logos,
  onAdd,
  onEdit,
  onRemove,
  services,
}: {
  readonly apps: readonly App[];
  /** Whether the lists are not this visit's yet: no app can be added, edited or removed. */
  readonly locked?: boolean;
  /** Each service's logo, by its id. */
  readonly logos: ReadonlyMap<string, ReactNode>;
  readonly onAdd: (service: Service) => void;
  readonly onEdit: (service: Service, app: App) => void;
  readonly onRemove: (service: Service, app: App) => void;
  /** The services that sign in through an app, in the page's order. */
  readonly services: readonly Service[];
}) => (
  <div className="text-sm">
    {services.map((service) => (
      <section
        className="flex gap-3 border-t py-4 first:border-t-0"
        key={service.id}
      >
        {logos.get(service.id)}
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex min-h-9 items-center gap-2">
            <h3 className="font-medium">{service.name}</h3>
            {service.noNewApp !== true && (
              <Button
                aria-label={`Add OAuth app for ${service.name}`}
                className="ml-auto"
                disabled={locked}
                onClick={() => {
                  onAdd(service);
                }}
                size="sm"
                variant="outline"
              >
                Add OAuth app
              </Button>
            )}
          </div>
          {apps.some((app) => app.service === service.id) && (
            <ul className="rounded-xl border px-3">
              {apps
                .filter((app) => app.service === service.id)
                .map((app) => (
                  <li
                    className="flex items-center gap-2 border-t py-2 first:border-t-0"
                    key={app.ref}
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate font-medium">{app.name}</span>
                      <span className="text-muted-foreground break-words">
                        <UsedBy app={app} />
                      </span>
                      <span className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
                        {detailsOf(app)}
                      </span>
                    </div>
                    <Button
                      aria-label={`Edit ${aloudAs(app, service)}`}
                      disabled={locked}
                      onClick={() => {
                        onEdit(service, app);
                      }}
                      size="sm"
                      variant="ghost"
                    >
                      Edit
                    </Button>
                    {app.inUse !== true && (
                      <Button
                        aria-label={`Remove ${aloudAs(app, service)}`}
                        disabled={locked}
                        onClick={() => {
                          onRemove(service, app);
                        }}
                        size="sm"
                        variant="ghost"
                      >
                        Remove
                      </Button>
                    )}
                  </li>
                ))}
            </ul>
          )}
        </div>
      </section>
    ))}
  </div>
);
