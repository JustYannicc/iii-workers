// The SDK copies every function's input and output into its traces unless this import says not to,
// whatever the environment says. For this worker that would be the code a service sends back with a
// sign-in and everything read from a person's account.
import "iii-effect/private";
import { Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { withLogger } from "evlog/effect";
import {
  call,
  configChangeId,
  consolePage,
  defineFunction,
  implement,
  layer,
  observe,
  runMain,
  serve,
  failureName,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { accountDeviceLive } from "./account-device.ts";
import { Announce, PublicUrl } from "./accounts.ts";
import { agentKeyMadePageLive, agentKeyPageLive } from "./agent-key-page.ts";
import { agentToolSignIns } from "./agent-tool-sign-ins.ts";
import { agentsWayLayer } from "./agents-way-choose.ts";
import { amazonSignInsLive } from "./amazon-sign-in.ts";
import { amazonStandIn } from "./amazon-sites.ts";
import { amazonLayer } from "./amazon.ts";
import { accountAttemptLive, attemptsLive } from "./attempts.ts";
import { authGetTokenLive } from "./auth-token.ts";
import { callingWorkerLayer } from "./calling-worker.ts";
import {
  checkAsConnected,
  checksFinishedLive,
  retryMissedChecks,
} from "./check-recovery.ts";
import { ROUND_MINUTES } from "./check-retry.ts";
import { recover, recoverKeys } from "./check.ts";
import { codeSignInLive } from "./code-sign-in.ts";
import {
  connectionsChangedLive,
  listConnectionsLive,
} from "./connections-list.ts";
import { consolesChecked } from "./consoles.ts";
import {
  accountChanged,
  checkAccounts,
  engineWorkersChanged,
  keeperSettingsChanged,
  mcpAccountsChanged,
  mcpLoginChanged,
  vaultSettingsChanged,
  webAccountChanged,
} from "./contracts.ts";
import { credentialsLive } from "./credentials.ts";
import { declaredAttemptsLive } from "./declared-attempts.ts";
import { declaredChanged } from "./declared-copies.ts";
import { Declared, loadDeclarations } from "./declared-entries.ts";
import { inUseLayer } from "./declared-use.ts";
import {
  declaredStatusLive,
  registerDeclared,
  replaceConsentLive,
} from "./declared.ts";
import { deliverAllowPageLive, deliverPageLive } from "./deliver-page.ts";
import { deviceSignInsLive } from "./device-sign-in.ts";
import { deviceStartLive, deviceStateLive } from "./device-start.ts";
import { discoveryLive } from "./discovered.ts";
import {
  engineClientsCreateLive,
  engineClientsListLive,
  engineClientsRevokeLive,
} from "./engine-clients.ts";
import { getAccountByIdLive, requestExactLive } from "./exact-account.ts";
import {
  accountsFromVaultLive,
  attemptEndedLive,
  accountChangedLive,
  signInEndedLive,
  checkAccountLive,
  checkAccountsLive,
  getAccountLive,
  labelAccountLive,
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
  requestLive,
  requestSecretLive,
  setDefaultAccountLive,
  signInLive,
} from "./functions.ts";
import { closeGitRelayLive, openGitRelayLive } from "./git-relay.ts";
import { AccountNews, accountNewsLayer } from "./git-relay/account-news.ts";
import { gitRelaysLayer } from "./git-relay/relays.ts";
import { gitHubCliLayer } from "./github-cli.ts";
import { listenForRunners } from "./github-runner-socket.ts";
import { gitHubSignInsLive } from "./github-sign-in.ts";
import { gitHubTokensLive } from "./github-tokens.ts";
import { identityCenterLayer } from "./identity-center.ts";
import { checkImportLive } from "./import-check.ts";
import { importLive } from "./importer.ts";
import { askInputLive } from "./input-ask.ts";
import {
  inputChangedLive,
  removeInputLive,
  setInputLive,
} from "./input-functions.ts";
import { resumeAhead } from "./input-over.ts";
import { dropStaleInputs } from "./inputs.ts";
import {
  keeperSettingsChangedLive,
  keeperStatusLive,
  secretsEntries,
} from "./keeper.ts";
import { settleRenewals } from "./key-renewal.ts";
import { linkKeyLive, linkNewKeyLive } from "./keys.ts";
import { lastAnswersLayer } from "./last-answers.ts";
import { leaveOutServicesLive } from "./leave-out.ts";
import {
  forgetKeyLimits,
  listLimitsLive,
  limitsChangedLive,
  limitUpdates,
} from "./limits.ts";
import { mcpAccountsListLive } from "./mcp-account-rows.ts";
import {
  mcpAccountsAddLive,
  mcpAccountsRemoveLive,
  mcpAccountsSignInLive,
  mcpAccountsSignOutLive,
} from "./mcp-accounts.ts";
import {
  checkMcpAccounts,
  mcpAccountsCheckLive,
  mcpLoginChangedLive,
} from "./mcp-checks.ts";
import { mcpLoginsChanged, mcpServersChanged } from "./mcp-client-calls.ts";
import {
  mcpClientsListLive,
  mcpClientsRevokeLive,
  mcpClientsShownLive,
} from "./mcp-clients.ts";
import { mcpAccountsManageLive } from "./mcp-manual.ts";
import {
  mcpServersProposeLive,
  mcpServersDismissLive,
} from "./mcp-proposals.ts";
import { mcpAccountsRenameLive } from "./mcp-rename.ts";
import { mcpServersAddLive } from "./mcp-server-add.ts";
import { mcpServersRemoveLive } from "./mcp-server-remove.ts";
import {
  addClientLive,
  clientsChangedLive,
  keepClientSecretLive,
  removeClientLive,
  setClientLive,
  updateClientLive,
} from "./oauth-client-functions.ts";
import { listClientsLive } from "./oauth-client-list.ts";
import { oauthLive } from "./oauth.ts";
import { operatorLayer, ownChatsChecked, sendersChecked } from "./operator.ts";
import { keepOwnChatKeys, mcpClientsMakeOwnLive } from "./own-chat-keys.ts";
import {
  ownSignInLive,
  ownSignInNoLive,
  ownSignInYesLive,
} from "./own-sign-in.ts";
import { PAGE_ROUTES } from "./page-routes.ts";
import { pinSignInsLive } from "./pin-sign-in.ts";
import { refusalsLive } from "./refused-registrations.ts";
import { accountRemovalCostsLive } from "./removal-asked.ts";
import { reportAccountLive } from "./report.ts";
import {
  callbackPageLive,
  linkPageLive,
  mcpCallbackPageLive,
  pickPageLive,
  startPageLive,
} from "./routes.ts";
import { markerPageLive, selfFetchLayer } from "./self-fetch.ts";
import { pinsChecked, removeServiceLive } from "./service-owners.ts";
import { listServicesLive, registerServiceLive } from "./services.ts";
import { settings } from "./settings.ts";
import type { CurrentSettings } from "./settings.ts";
import { sharedAnswersLayer } from "./shared-answers.ts";
import {
  canSignInHereLive,
  signInHereLive,
  signInTabsLive,
} from "./sign-in-here.ts";
import { signInReadinessLive } from "./sign-in-readiness.ts";
import { signInTabLive } from "./sign-in-tab.ts";
import { signInsLive } from "./sign-in.ts";
import { rolesLive } from "./signed.ts";
import {
  listSiteIconsLive,
  siteIconsChangedLive,
  iconSchedule,
} from "./site-icon-store.ts";
import {
  stepsCancelLive,
  stepsForgetLive,
  stepsListLive,
  stepsCheckLive,
  stepsRenameLive,
  stepsWorkersChangedLive,
} from "./steps-manage.ts";
import {
  stepsBringLive,
  stepsConfirmLive,
  stepsDropBroughtLive,
} from "./steps-own.ts";
import { stepSignInsLayer } from "./steps-sign-ins.ts";
import { stepsStepLive } from "./steps.ts";
import { stockConnectionsLayer } from "./stock-connections.ts";
import { engineTokenStore, TokenStore } from "./token-store.ts";
import { callToolLive } from "./tool-call.ts";
import { toolCountsLive } from "./tool-counts.ts";
import { questionsLive, waitingSwept } from "./tool-questions.ts";
import { VAULT_APP } from "./vault-app.ts";
import {
  copyVaultKeyForLive,
  findVaultKeysLive,
  useVaultKeyLive,
  vaultSettingsChangedLive,
} from "./vault-keys.ts";
import { webCancelLive } from "./web-cancel.ts";
import {
  startWebSessions,
  WEB_OBSERVER_ID,
  webAccountChangedLive,
} from "./web-reconcile.ts";
import { webClaimLive, webSessionLive } from "./web-session-custody.ts";
import {
  tailscaleConfigurationLayer,
  webCanSignInLive,
  webContinueLive,
  webSignInLive,
} from "./web-sign-in.ts";
import { webCheckLive, webDiscardLive } from "./web-unconfirmed.ts";
import {
  engineWorkersChangedLive,
  workerChangesLayer,
} from "./worker-changes.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Connects accounts of outside services by sign-in, keeps them renewed, and sends requests as them.",
  name: manifest.name,
  version: manifest.version,
});

// The http worker's own address, when it cannot be asked.
const LOCAL = "http://127.0.0.1:3111";

const httpStatus = defineFunction({
  description: "Where iii's http worker listens.",
  id: "http::status",
  input: Schema.Struct({}),
  output: Schema.Struct({ url: Schema.NullOr(Schema.String) }),
});

// The configured address, else the http worker's own, which only a browser on the engine's
// machine can open.
const publicUrl = Layer.effect(
  PublicUrl,
  Effect.gen(function* publicUrlService() {
    const context = yield* Effect.context<IIIWorker | CurrentSettings>();
    const local = yield* Effect.cachedWithTTL(
      call(httpStatus, {}).pipe(
        Effect.map(({ url }) => url ?? LOCAL),
        Effect.catchTag("CallFailed", (failed) =>
          Effect.logWarning(
            `iii's http worker did not say where it listens: ${failureName(failed)}`
          ).pipe(Effect.as(LOCAL))
        ),
        Effect.provideContext(context)
      ),
      "1 minute"
    );
    return {
      get: Effect.gen(function* currentPublicUrl() {
        const { public_url: configured } = yield* settings.get;
        const url = configured.trim() === "" ? yield* local : configured.trim();
        return url.replace(/\/+$/u, "");
      }).pipe(Effect.provideContext(context)),
      tailnet: settings.get.pipe(
        Effect.map(({ tailnet_url: tailnet }) => tailnet),
        Effect.provideContext(context)
      ),
    };
  })
);

const announce = Layer.effect(
  Announce,
  Effect.gen(function* announceService() {
    const context = yield* Effect.context<IIIWorker>();
    const { tell } = yield* AccountNews;
    return {
      send: (change) =>
        call(accountChanged, change).pipe(
          Effect.asVoid,
          Effect.catchTag("CallFailed", (failed) =>
            Effect.logWarning(`nobody was told: ${failureName(failed)}`)
          ),
          // A relay open as this account ends at once when it may not go on.
          Effect.ensuring(tell),
          Effect.provideContext(context)
        ),
    };
  })
);

const functions = serve(
  checksFinishedLive,
  accountAttemptLive,
  registerServiceLive,
  listSiteIconsLive,
  siteIconsChangedLive,
  removeServiceLive,
  listServicesLive,
  listConnectionsLive,
  connectionsChangedLive,
  listLimitsLive,
  limitsChangedLive,
  accountsFromVaultLive,
  listAccountsLive,
  signInLive,
  signInTabLive,
  checkAccountLive,
  checkAccountsLive,
  setDefaultAccountLive,
  removeAccountLive,
  renameAccountLive,
  labelAccountLive,
  leaveOutServicesLive,
  getAccountLive,
  linkKeyLive,
  linkNewKeyLive,
  findVaultKeysLive,
  useVaultKeyLive,
  copyVaultKeyForLive,
  vaultSettingsChangedLive,
  mcpClientsListLive,
  mcpClientsShownLive,
  mcpClientsRevokeLive,
  mcpClientsMakeOwnLive,
  engineClientsListLive,
  engineClientsCreateLive,
  engineClientsRevokeLive,
  mcpServersProposeLive,
  mcpServersDismissLive,
  mcpServersAddLive,
  mcpServersRemoveLive,
  mcpAccountsListLive,
  mcpAccountsManageLive,
  mcpAccountsCheckLive,
  mcpLoginChangedLive,
  mcpAccountsAddLive,
  mcpAccountsSignInLive,
  mcpAccountsSignOutLive,
  mcpAccountsRenameLive,
  mcpAccountsRemoveLive,
  keeperStatusLive,
  keeperSettingsChangedLive,
  reportAccountLive,
  accountDeviceLive,
  deviceStartLive,
  deviceStateLive,
  codeSignInLive,
  askInputLive,
  setInputLive,
  removeInputLive,
  inputChangedLive,
  importLive,
  checkImportLive,
  listClientsLive,
  keepClientSecretLive,
  setClientLive,
  addClientLive,
  clientsChangedLive,
  updateClientLive,
  removeClientLive,
  accountChangedLive,
  signInEndedLive,
  attemptEndedLive,
  requestLive,
  requestExactLive,
  requestSecretLive,
  openGitRelayLive,
  closeGitRelayLive,
  callToolLive,
  getAccountByIdLive,
  startPageLive,
  callbackPageLive,
  linkPageLive,
  webAccountChangedLive,
  webClaimLive,
  webSessionLive,
  webCanSignInLive,
  webSignInLive,
  canSignInHereLive,
  signInReadinessLive,
  signInHereLive,
  ownSignInLive,
  ownSignInYesLive,
  ownSignInNoLive,
  webContinueLive,
  webCheckLive,
  webDiscardLive,
  webCancelLive,
  authGetTokenLive,
  mcpCallbackPageLive,
  pickPageLive,
  deliverPageLive,
  deliverAllowPageLive,
  agentKeyPageLive,
  agentKeyMadePageLive,
  markerPageLive,
  accountRemovalCostsLive,
  stepsListLive,
  stepsStepLive,
  stepsBringLive,
  stepsConfirmLive,
  stepsDropBroughtLive,
  stepsCancelLive,
  stepsForgetLive,
  stepsCheckLive,
  stepsRenameLive,
  stepsWorkersChangedLive,
  engineWorkersChangedLive,
  implement(mcpAccountsChanged, () => Effect.succeed({})),
  declaredStatusLive,
  replaceConsentLive
);

const route = (path: string, method: string) => ({
  args: { method, path },
  function_id: "http::on-request",
});

const observers = Layer.effectDiscard(
  Effect.gen(function* observers() {
    for (const { method, page, path } of PAGE_ROUTES) {
      yield* observe(route(path, method), page);
    }
    // web-sessions' account events say which site to read again. The engine answers this
    // registration only once web-sessions has registered the event, so it waits on a fiber of its
    // own and holds up nothing else. Its id is connect's own, so only activations of this observer
    // start a read.
    yield* observe(
      {
        capture: ["input"],
        function_id: "web-sessions::accounts::on-changed",
      },
      webAccountChanged,
      { id: WEB_OBSERVER_ID }
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "web-sessions' account events are not observed",
          cause
        )
      ),
      Effect.forkScoped
    );
    // At start, the services whoever runs the engine declared: registered as their owners would,
    // then their copies made current, or taken back for an entry no longer declared.
    yield* registerDeclared.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the declared services were not registered", cause)
      ),
      withLogger("connect.start-declared"),
      Effect.forkScoped
    );
    // At start, only what web sessions need; the cron does the rest of the scheduled check.
    yield* startWebSessions.pipe(
      // One wide event of its own, as an invocation would be.
      withLogger("connect.start"),
      Effect.delay("5 seconds"),
      Effect.forkScoped
    );
    // At start, inputs recorded as given whose secret is gone (given under a name connect no
    // longer derives) come off their accounts, so the page says Not given as a request would.
    yield* dropStaleInputs.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("stale inputs were not looked for", cause)
      ),
      withLogger("connect.start-inputs"),
      Effect.delay("5 seconds"),
      Effect.forkScoped
    );
    // At start, inputs asked for or given ahead go when their time comes; the scheduled check looks
    // for what is left.
    yield* resumeAhead.pipe(
      withLogger("connect.start-inputs-ahead"),
      Effect.delay("5 seconds"),
      Effect.forkScoped
    );
    // At start, a key whose renewal was cut short: its account says at once if the key is gone.
    yield* settleRenewals.pipe(
      withLogger("connect.start-renewals"),
      Effect.delay("5 seconds"),
      Effect.forkScoped
    );
    // At start, a key for the MCP door for each of iii's own chats that has none.
    yield* keepOwnChatKeys.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the keys of iii's own chats were not made", cause)
      ),
      withLogger("connect.start-own-chats"),
      Effect.delay("5 seconds"),
      Effect.forkScoped
    );
    // A connection came or went: connect looks which workers run, and tells the page of a change.
    // Waits on a fiber of its own, as the engine answers it when it can.
    yield* observe(
      { function_id: "engine::on-workers-changed" },
      engineWorkersChanged
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the engine's worker changes are not observed", cause)
      ),
      Effect.forkScoped
    );
    // mcp-client keeps the accounts of MCP servers, and says when one of them changed.
    yield* Effect.all(
      [
        observe(mcpServersChanged, mcpAccountsChanged),
        observe(mcpLoginsChanged, mcpLoginChanged),
      ],
      { concurrency: "unbounded", discard: true }
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("mcp-client's changes are not observed", cause)
      ),
      Effect.forkScoped
    );
    yield* observe(
      {
        filters: { "input.id": { $in: yield* secretsEntries } },
        function_id: "configuration::on-updated",
      },
      keeperSettingsChanged
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "changes to the key store settings are not observed",
          cause
        )
      ),
      Effect.forkScoped
    );
    // Once the vault's worker took a change of its settings: a copy goes at once when copying is off.
    yield* observe(configChangeId(VAULT_APP.worker), vaultSettingsChanged).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "changes to the password vault's settings are not observed",
          cause
        )
      ),
      Effect.forkScoped
    );
    // Every ten minutes; which accounts are due is the check_every_hours setting.
    yield* observe(
      {
        args: { expression: `0 */${ROUND_MINUTES} * * * *` },
        function_id: "cron::on-tick",
      },
      checkAccounts,
      { max_in_flight: 1 }
    );
  })
);

// The token store reports every change. One that concerns an account that is not working, its
// sign-in or the key it points at, is a chance to get it working again without a person.
const recovery = Layer.effectDiscard(
  Effect.gen(function* recovery() {
    yield* retryMissedChecks.pipe(Effect.forkScoped);
    yield* checkAsConnected.pipe(Effect.forkScoped);
    yield* checkMcpAccounts.pipe(Effect.forkScoped);
    const store = yield* TokenStore;
    yield* store.changes.pipe(
      Stream.tap(forgetKeyLimits),
      Stream.runForEach((name) =>
        Effect.all([recover(name), recoverKeys(name), declaredChanged(name)], {
          discard: true,
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(`could not try ${name} again`, cause)
          ),
          Effect.forkScoped
        )
      ),
      Effect.forkScoped
    );
  })
);

// A proof against a stand-in of Amazon on this machine sets CONNECT_AMAZON_API_URL (amazon-sites.ts):
// the host's choice, never a caller's. Unset, Amazon's own.
const standIn = amazonStandIn();
const amazonApiOf = standIn === undefined ? undefined : () => standIn;

const services = Layer.mergeAll(amazonSignInsLive, gitHubSignInsLive).pipe(
  Layer.provideMerge(gitHubTokensLive),
  Layer.provideMerge(deviceSignInsLive),
  Layer.provideMerge(pinSignInsLive),
  Layer.provideMerge(rolesLive),
  Layer.provideMerge(signInTabsLive),
  Layer.provideMerge(signInsLive),
  Layer.provideMerge(selfFetchLayer),
  // Without CONNECT_AGENT_SIGN_IN no account has one, and connect::call-tool sends nothing.
  Layer.provideMerge(agentToolSignIns),
  Layer.provideMerge(gitRelaysLayer()),
  Layer.provideMerge(discoveryLive),
  Layer.provideMerge(credentialsLive),
  Layer.provideMerge(identityCenterLayer()),
  Layer.provideMerge(amazonLayer(amazonApiOf)),
  Layer.provideMerge(oauthLive),
  Layer.provideMerge(gitHubCliLayer(process.env.CONNECT_GITHUB_CLI)),
  // Without CONNECT_TOOL_QUESTIONS no service is told that it can ask a person.
  Layer.provideMerge(questionsLive),
  Layer.provideMerge(
    Layer.mergeAll(
      engineTokenStore,
      announce,
      limitUpdates,
      publicUrl,
      operatorLayer(),
      callingWorkerLayer,
      stepSignInsLayer,
      sharedAnswersLayer,
      workerChangesLayer,
      stockConnectionsLayer,
      tailscaleConfigurationLayer,
      declaredAttemptsLive,
      attemptsLive,
      refusalsLive,
      toolCountsLive,
      // CONNECT_DESCRIPTIONS_FILE, read once, now.
      Layer.succeed(Declared, loadDeclarations(process.env))
    )
  ),
  Layer.provideMerge(
    Layer.mergeAll(accountNewsLayer, inUseLayer, lastAnswersLayer)
  ),
  Layer.provideMerge(settings.layer),
  Layer.provideMerge(FetchHttpClient.layer)
);

runMain(
  Layer.mergeAll(
    observers,
    recovery,
    // Its pages in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships too.
    consolePage(new URL("../ui/dist/", import.meta.url), {
      modules: ["page-body.js"],
    }),
    pinsChecked,
    sendersChecked,
    ownChatsChecked,
    // On a fiber of its own: it goes on for as long as connect runs, and holds nothing else up.
    Layer.effectDiscard(
      listenForRunners(
        process.env.CONNECT_GITHUB_RUNNER_SOCKET,
        process.env.CONNECT_GITHUB_RUNNER_REPOSITORIES
      ).pipe(Effect.forkScoped)
    ),
    consolesChecked,
    waitingSwept,
    iconSchedule.layer
  ).pipe(
    Layer.provide(Layer.merge(functions, agentsWayLayer)),
    Layer.provide(services),
    Layer.provide(worker)
  )
);
