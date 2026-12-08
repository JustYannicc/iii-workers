// Written by scripts/generate.ts from Atlassian's Service Management documents; do not edit.
// One contract per operation, exported by name, its segment first, so callers import them as
// they import the hand-written ones: `call(apiGetQueues, { serviceDeskId: "1" })`.
import { operation } from "../api.ts";

/** GET /rest/servicedeskapi/assets/workspace */
export const apiGetAssetsWorkspaces = operation("api", "get-assets-workspaces");

/** PUT /rest/servicedeskapi/customer/user/{accountId}/revoke-portal-only-access */
export const apiRevokePortalOnlyAccessForUser = operation(
  "api",
  "revoke-portal-only-access-for-user"
);

/** GET /rest/servicedeskapi/info */
export const apiGetInfo = operation("api", "get-info");

/** GET /rest/servicedeskapi/insight/workspace */
export const apiGetInsightWorkspaces = operation(
  "api",
  "get-insight-workspaces"
);

/** GET /rest/servicedeskapi/knowledgebase/article */
export const apiGetArticles = operation("api", "get-articles");

/** GET /rest/servicedeskapi/knowledgebase/article/view/{pageId} */
export const apiViewArticle = operation("api", "view-article");

/** GET /rest/servicedeskapi/organization */
export const apiGetOrganizations = operation("api", "get-organizations");

/** POST /rest/servicedeskapi/organization */
export const apiCreateOrganization = operation("api", "create-organization");

/** GET /rest/servicedeskapi/organization/{organizationId} */
export const apiGetOrganization = operation("api", "get-organization");

/** DELETE /rest/servicedeskapi/organization/{organizationId} */
export const apiDeleteOrganization = operation("api", "delete-organization");

/** GET /rest/servicedeskapi/organization/{organizationId}/property */
export const apiGetPropertiesKeys = operation("api", "get-properties-keys");

/** GET /rest/servicedeskapi/organization/{organizationId}/property/{propertyKey} */
export const apiGetProperty = operation("api", "get-property");

/** PUT /rest/servicedeskapi/organization/{organizationId}/property/{propertyKey} */
export const apiSetProperty = operation("api", "set-property");

/** DELETE /rest/servicedeskapi/organization/{organizationId}/property/{propertyKey} */
export const apiDeleteProperty = operation("api", "delete-property");

/** GET /rest/servicedeskapi/organization/{organizationId}/user */
export const apiGetUsersInOrganization = operation(
  "api",
  "get-users-in-organization"
);

/** POST /rest/servicedeskapi/organization/{organizationId}/user */
export const apiAddUsersToOrganization = operation(
  "api",
  "add-users-to-organization"
);

/** DELETE /rest/servicedeskapi/organization/{organizationId}/user */
export const apiRemoveUsersFromOrganization = operation(
  "api",
  "remove-users-from-organization"
);

/** GET /rest/servicedeskapi/request */
export const apiGetCustomerRequests = operation("api", "get-customer-requests");

/** POST /rest/servicedeskapi/request */
export const apiCreateCustomerRequest = operation(
  "api",
  "create-customer-request"
);

/** POST /rest/servicedeskapi/request/validate */
export const apiValidateCustomerRequest = operation(
  "api",
  "validate-customer-request"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey} */
export const apiGetCustomerRequestByIdOrKey = operation(
  "api",
  "get-customer-request-by-id-or-key"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/approval */
export const apiGetApprovals = operation("api", "get-approvals");

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/approval/{approvalId} */
export const apiGetApprovalById = operation("api", "get-approval-by-id");

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/approval/{approvalId} */
export const apiAnswerApproval = operation("api", "answer-approval");

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/attachment */
export const apiGetAttachmentsForRequest = operation(
  "api",
  "get-attachments-for-request"
);

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/attachment */
export const apiCreateCommentWithAttachment = operation(
  "api",
  "create-comment-with-attachment"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/attachment/{attachmentId} */
export const apiGetAttachmentContent = operation(
  "api",
  "get-attachment-content"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/attachment/{attachmentId}/thumbnail */
export const apiGetAttachmentThumbnail = operation(
  "api",
  "get-attachment-thumbnail"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/comment */
export const apiGetRequestComments = operation("api", "get-request-comments");

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/comment */
export const apiCreateRequestComment = operation(
  "api",
  "create-request-comment"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/comment/{commentId} */
export const apiGetRequestCommentById = operation(
  "api",
  "get-request-comment-by-id"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/comment/{commentId}/attachment (experimental) */
export const apiGetCommentAttachments = operation(
  "api",
  "get-comment-attachments"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/notification */
export const apiGetSubscriptionStatus = operation(
  "api",
  "get-subscription-status"
);

/** PUT /rest/servicedeskapi/request/{issueIdOrKey}/notification */
export const apiSubscribe = operation("api", "subscribe");

/** DELETE /rest/servicedeskapi/request/{issueIdOrKey}/notification */
export const apiUnsubscribe = operation("api", "unsubscribe");

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/participant */
export const apiGetRequestParticipants = operation(
  "api",
  "get-request-participants"
);

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/participant */
export const apiAddRequestParticipants = operation(
  "api",
  "add-request-participants"
);

/** DELETE /rest/servicedeskapi/request/{issueIdOrKey}/participant */
export const apiRemoveRequestParticipants = operation(
  "api",
  "remove-request-participants"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/sla */
export const apiGetSlaInformation = operation("api", "get-sla-information");

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/sla/{slaMetricId} */
export const apiGetSlaInformationById = operation(
  "api",
  "get-sla-information-by-id"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/status */
export const apiGetCustomerRequestStatus = operation(
  "api",
  "get-customer-request-status"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/transition */
export const apiGetCustomerTransitions = operation(
  "api",
  "get-customer-transitions"
);

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/transition */
export const apiPerformCustomerTransition = operation(
  "api",
  "perform-customer-transition"
);

/** GET /rest/servicedeskapi/request/{requestIdOrKey}/feedback (experimental) */
export const apiGetFeedback = operation("api", "get-feedback");

/** POST /rest/servicedeskapi/request/{requestIdOrKey}/feedback (experimental) */
export const apiPostFeedback = operation("api", "post-feedback");

/** DELETE /rest/servicedeskapi/request/{requestIdOrKey}/feedback (experimental) */
export const apiDeleteFeedback = operation("api", "delete-feedback");

/** GET /rest/servicedeskapi/requesttype (experimental) */
export const apiGetAllRequestTypes = operation("api", "get-all-request-types");

/** GET /rest/servicedeskapi/servicedesk */
export const apiGetServiceDesks = operation("api", "get-service-desks");

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId} */
export const apiGetServiceDeskById = operation("api", "get-service-desk-by-id");

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/attachTemporaryFile */
export const apiAttachTemporaryFile = operation("api", "attach-temporary-file");

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer (experimental) */
export const apiGetCustomers = operation("api", "get-customers");

/** DELETE /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer (experimental) */
export const apiRemoveCustomers = operation("api", "remove-customers");

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer/invite (experimental) */
export const apiInviteCustomer = operation("api", "invite-customer");

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/knowledgebase/article */
export const apiServicedeskGetArticles = operation(
  "api",
  "servicedesk-get-articles"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/organization */
export const apiOrganizationGetOrganizations = operation(
  "api",
  "organization-get-organizations"
);

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/organization */
export const apiAddOrganization = operation("api", "add-organization");

/** DELETE /rest/servicedeskapi/servicedesk/{serviceDeskId}/organization */
export const apiRemoveOrganization = operation("api", "remove-organization");

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/queue */
export const apiGetQueues = operation("api", "get-queues");

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/queue/{queueId} */
export const apiGetQueue = operation("api", "get-queue");

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/queue/{queueId}/issue */
export const apiGetIssuesInQueue = operation("api", "get-issues-in-queue");

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype */
export const apiGetRequestTypes = operation("api", "get-request-types");

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype (experimental) */
export const apiCreateRequestType = operation("api", "create-request-type");

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/permissions/check (experimental) */
export const apiCheckRequestTypePermissions = operation(
  "api",
  "check-request-type-permissions"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId} */
export const apiGetRequestTypeById = operation("api", "get-request-type-by-id");

/** DELETE /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId} (experimental) */
export const apiDeleteRequestType = operation("api", "delete-request-type");

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/field */
export const apiGetRequestTypeFields = operation(
  "api",
  "get-request-type-fields"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/property (experimental) */
export const apiServicedeskGetPropertiesKeys = operation(
  "api",
  "servicedesk-get-properties-keys"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/property/{propertyKey} (experimental) */
export const apiServicedeskGetProperty = operation(
  "api",
  "servicedesk-get-property"
);

/** PUT /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/property/{propertyKey} (experimental) */
export const apiServicedeskSetProperty = operation(
  "api",
  "servicedesk-set-property"
);

/** DELETE /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/property/{propertyKey} (experimental) */
export const apiServicedeskDeleteProperty = operation(
  "api",
  "servicedesk-delete-property"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttypegroup */
export const apiGetRequestTypeGroups = operation(
  "api",
  "get-request-type-groups"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/aql/objects */
export const assetsAqlFindObjects = operation("assets", "aql-find-objects");

/** GET /jsm/assets/workspace/{workspaceId}/v1/icon/{id} */
export const assetsIconFind = operation("assets", "icon-find");

/** GET /jsm/assets/workspace/{workspaceId}/v1/icon/{id}/icon.png */
export const assetsIconLoadImage = operation("assets", "icon-load-image");

/** GET /jsm/assets/workspace/{workspaceId}/v1/icon/global */
export const assetsIconFindGlobalIcons = operation(
  "assets",
  "icon-find-global-icons"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/import/start/{id} */
export const assetsImportStart = operation("assets", "import-start");

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{id} */
export const assetsGetImportSource = operation("assets", "get-import-source");

/** PUT /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/mapping */
export const assetsSubmitSchemaAndMappingConfiguration = operation(
  "assets",
  "submit-schema-and-mapping-configuration"
);

/** PATCH /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/mapping */
export const assetsUpdateSchemaAndMappingConfiguration = operation(
  "assets",
  "update-schema-and-mapping-configuration"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/mapping/progress/{resourceId} */
export const assetsGetTheProgressOfAnAsynchronousSchemaAndMappingOperation =
  operation(
    "assets",
    "get-the-progress-of-an-asynchronous-schema-and-mapping-operation"
  );

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/configstatus */
export const assetsStatusOfImportConfiguration = operation(
  "assets",
  "status-of-import-configuration"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/schema-and-mapping */
export const assetsGetSchemaAndMappingOfImportConfiguration = operation(
  "assets",
  "get-schema-and-mapping-of-import-configuration"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions */
export const assetsStartDataIngestion = operation(
  "assets",
  "start-data-ingestion"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{importExecutionId} */
export const assetsCancelImport = operation("assets", "cancel-import");

/** PUT /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{importExecutionId}/progress */
export const assetsSubmitProgress = operation("assets", "submit-progress");

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{importExecutionId}/data */
export const assetsSubmitDataForIngestion = operation(
  "assets",
  "submit-data-for-ingestion"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{importExecutionId}/status */
export const assetsStatusOfImportExecution = operation(
  "assets",
  "status-of-import-execution"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/status */
export const assetsStatusOfMostRecentlyCreatedImportExecution = operation(
  "assets",
  "status-of-most-recently-created-import-execution"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{executionId}/history/failed */
export const assetsCreateFailedImportHistory = operation(
  "assets",
  "create-failed-import-history"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/token */
export const assetsGenerateBearerToken = operation(
  "assets",
  "generate-bearer-token"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/schedule */
export const assetsGetImportScheduleLinks = operation(
  "assets",
  "get-import-schedule-links"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/iql/objects */
export const assetsIqlFindObjects = operation("assets", "iql-find-objects");

/** GET /jsm/assets/workspace/{workspaceId}/v1/object/{id} */
export const assetsObjectFind = operation("assets", "object-find");

/** PUT /jsm/assets/workspace/{workspaceId}/v1/object/{id} */
export const assetsObjectUpdate = operation("assets", "object-update");

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/object/{id} */
export const assetsObjectDelete = operation("assets", "object-delete");

/** GET /jsm/assets/workspace/{workspaceId}/v1/object/{id}/attributes */
export const assetsObjectFindAttributes = operation(
  "assets",
  "object-find-attributes"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/object/{id}/history */
export const assetsObjectFindHistoryEntries = operation(
  "assets",
  "object-find-history-entries"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/object/{id}/referenceinfo */
export const assetsObjectFindReferences = operation(
  "assets",
  "object-find-references"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/create */
export const assetsObjectCreate = operation("assets", "object-create");

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/navlist/aql */
export const assetsObjectNavigatorList = operation(
  "assets",
  "object-navigator-list"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/navlist/iql */
export const assetsObjectNavigatorListDeprecated = operation(
  "assets",
  "object-navigator-list-deprecated"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/aql */
export const assetsObjectsByAql = operation("assets", "objects-by-aql");

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/aql/totalcount */
export const assetsCountObjectsByAql = operation(
  "assets",
  "count-objects-by-aql"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectconnectedtickets/{objectId}/tickets */
export const assetsObjectConnectedTickets = operation(
  "assets",
  "object-connected-tickets"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/list */
export const assetsSchemaList = operation("assets", "schema-list");

/** POST /jsm/assets/workspace/{workspaceId}/v1/objectschema/create */
export const assetsSchemaCreate = operation("assets", "schema-create");

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id} */
export const assetsSchemaFind = operation("assets", "schema-find");

/** PUT /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id} */
export const assetsSchemaUpdate = operation("assets", "schema-update");

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id} */
export const assetsSchemaDelete = operation("assets", "schema-delete");

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id}/attributes */
export const assetsSchemaFindAllAttributes = operation(
  "assets",
  "schema-find-all-attributes"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id}/objecttypes */
export const assetsSchemaFindAllObjectTypes = operation(
  "assets",
  "schema-find-all-object-types"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id}/objecttypes/flat */
export const assetsSchemaFindAllObjectTypesFlat = operation(
  "assets",
  "schema-find-all-object-types-flat"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id} */
export const assetsObjectTypeFind = operation("assets", "object-type-find");

/** PUT /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id} */
export const assetsObjectTypeUpdate = operation("assets", "object-type-update");

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id} */
export const assetsObjectTypeDelete = operation("assets", "object-type-delete");

/** GET /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id}/attributes */
export const assetsObjectTypeFindAllAttributes = operation(
  "assets",
  "object-type-find-all-attributes"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id}/position */
export const assetsObjectTypeChangePosition = operation(
  "assets",
  "object-type-change-position"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/objecttype/create */
export const assetsObjectTypeCreate = operation("assets", "object-type-create");

/** POST /jsm/assets/workspace/{workspaceId}/v1/objecttypeattribute/{objectTypeId} */
export const assetsObjectTypeAttributeCreate = operation(
  "assets",
  "object-type-attribute-create"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/objecttypeattribute/{objectTypeId}/{id} */
export const assetsObjectTypeAttributeUpdate = operation(
  "assets",
  "object-type-attribute-update"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/objecttypeattribute/{id} */
export const assetsObjectTypeAttributeDelete = operation(
  "assets",
  "object-type-attribute-delete"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/progress/category/imports/{id} */
export const assetsProgressImport = operation("assets", "progress-import");

/** GET /jsm/assets/workspace/{workspaceId}/v1/config/statustype */
export const assetsStatusList = operation("assets", "status-list");

/** POST /jsm/assets/workspace/{workspaceId}/v1/config/statustype */
export const assetsStatusCreate = operation("assets", "status-create");

/** GET /jsm/assets/workspace/{workspaceId}/v1/config/statustype/{id} */
export const assetsStatusFind = operation("assets", "status-find");

/** PUT /jsm/assets/workspace/{workspaceId}/v1/config/statustype/{id} */
export const assetsStatusUpdate = operation("assets", "status-update");

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/config/statustype/{id} */
export const assetsStatusDelete = operation("assets", "status-delete");

/** GET /jsm/assets/workspace/{workspaceId}/v1/config/referencetype */
export const assetsReferenceTypeList = operation(
  "assets",
  "reference-type-list"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/config/referencetype */
export const assetsReferenceTypeCreate = operation(
  "assets",
  "reference-type-create"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/global/config/objectschema/{id}/property */
export const assetsGeneralConfigurationUpdate = operation(
  "assets",
  "general-configuration-update"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/importschedule */
export const assetsCreateImportSchedule = operation(
  "assets",
  "create-import-schedule"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/importschedule/{importScheduleId} */
export const assetsGetImportSchedule = operation(
  "assets",
  "get-import-schedule"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/importschedule/{importScheduleId} */
export const assetsUpdateImportSchedule = operation(
  "assets",
  "update-import-schedule"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/importschedule/{importScheduleId} */
export const assetsDeleteImportSchedule = operation(
  "assets",
  "delete-import-schedule"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/usage */
export const assetsGetTenantUsageInfo = operation(
  "assets",
  "get-tenant-usage-info"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules */
export const opsListSchedules = operation("ops", "list-schedules");

/** POST /jsm/ops/api/{cloudId}/v1/schedules */
export const opsCreateSchedule = operation("ops", "create-schedule");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{id} */
export const opsGetSchedule = operation("ops", "get-schedule");

/** PATCH /jsm/ops/api/{cloudId}/v1/schedules/{id} */
export const opsUpdateSchedule = operation("ops", "update-schedule");

/** DELETE /jsm/ops/api/{cloudId}/v1/schedules/{id} */
export const opsDeleteSchedule = operation("ops", "delete-schedule");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations */
export const opsListRotations = operation("ops", "list-rotations");

/** POST /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations */
export const opsCreateRotation = operation("ops", "create-rotation");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations/{id} */
export const opsGetRotation = operation("ops", "get-rotation");

/** PATCH /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations/{id} */
export const opsUpdateRotation = operation("ops", "update-rotation");

/** DELETE /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations/{id} */
export const opsDeleteRotation = operation("ops", "delete-rotation");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides */
export const opsListOverrides = operation("ops", "list-overrides");

/** POST /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides */
export const opsCreateOverride = operation("ops", "create-override");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides/{alias} */
export const opsGetOverride = operation("ops", "get-override");

/** PUT /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides/{alias} */
export const opsUpdateOverride = operation("ops", "update-override");

/** DELETE /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides/{alias} */
export const opsDeleteOverride = operation("ops", "delete-override");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/timeline */
export const opsGetTimeline = operation("ops", "get-timeline");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}.ics */
export const opsExportTimeline = operation("ops", "export-timeline");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/on-calls */
export const opsGetOnCalls = operation("ops", "get-on-calls");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/next-on-calls */
export const opsGetNextOnCalls = operation("ops", "get-next-on-calls");

/** GET /jsm/ops/api/{cloudId}/v1/schedules/on-calls/{userIdentifier}.ics */
export const opsExportOnCalls = operation("ops", "export-on-calls");

/** GET /jsm/ops/api/{cloudId}/v1/escalations */
export const opsListGlobalEscalations = operation(
  "ops",
  "list-global-escalations"
);

/** POST /jsm/ops/api/{cloudId}/v1/escalations */
export const opsCreateGlobalEscalation = operation(
  "ops",
  "create-global-escalation"
);

/** GET /jsm/ops/api/{cloudId}/v1/escalations/{id} */
export const opsGetGlobalEscalation = operation("ops", "get-global-escalation");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations */
export const opsListEscalation = operation("ops", "list-escalation");

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations */
export const opsCreateEscalation = operation("ops", "create-escalation");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations/{id} */
export const opsGetEscalation = operation("ops", "get-escalation");

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations/{id} */
export const opsUpdateEscalation = operation("ops", "update-escalation");

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations/{id} */
export const opsDeleteEscalation = operation("ops", "delete-escalation");

/** GET /jsm/ops/api/{cloudId}/v1/logs */
export const opsListLogs = operation("ops", "list-logs");

/** GET /jsm/ops/api/{cloudId}/v1/maintenances */
export const opsListGlobalMaintenances = operation(
  "ops",
  "list-global-maintenances"
);

/** POST /jsm/ops/api/{cloudId}/v1/maintenances */
export const opsCreateGlobalMaintenance = operation(
  "ops",
  "create-global-maintenance"
);

/** GET /jsm/ops/api/{cloudId}/v1/maintenances/{id} */
export const opsGetGlobalMaintenance = operation(
  "ops",
  "get-global-maintenance"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/maintenances/{id} */
export const opsUpdateGlobalMaintenance = operation(
  "ops",
  "update-global-maintenance"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/maintenances/{id} */
export const opsDeleteGlobalMaintenance = operation(
  "ops",
  "delete-global-maintenance"
);

/** POST /jsm/ops/api/{cloudId}/v1/maintenances/{id}/cancel */
export const opsCancelGlobalMaintenance = operation(
  "ops",
  "cancel-global-maintenance"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances */
export const opsListTeamMaintenances = operation(
  "ops",
  "list-team-maintenances"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances */
export const opsCreateTeamMaintenance = operation(
  "ops",
  "create-team-maintenance"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances/{id} */
export const opsGetTeamMaintenance = operation("ops", "get-team-maintenance");

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances/{id} */
export const opsUpdateTeamMaintenance = operation(
  "ops",
  "update-team-maintenance"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances/{id} */
export const opsDeleteTeamMaintenance = operation(
  "ops",
  "delete-team-maintenance"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances/{id}/cancel */
export const opsCancelTeamMaintenance = operation(
  "ops",
  "cancel-team-maintenance"
);

/** GET /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps */
export const opsListNotificationRuleSteps = operation(
  "ops",
  "list-notification-rule-steps"
);

/** POST /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps */
export const opsCreateNotificationRuleStep = operation(
  "ops",
  "create-notification-rule-step"
);

/** GET /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps/{id} */
export const opsGetNotificationRuleStep = operation(
  "ops",
  "get-notification-rule-step"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps/{id} */
export const opsUpdateNotificationRuleStep = operation(
  "ops",
  "update-notification-rule-step"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps/{id} */
export const opsDeleteNotificationRuleStep = operation(
  "ops",
  "delete-notification-rule-step"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles/{identifier} */
export const opsGetRole = operation("ops", "get-role");

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles/{identifier} */
export const opsUpdate = operation("ops", "update");

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles/{identifier} */
export const opsDelete = operation("ops", "delete");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles */
export const opsTeamRolesGetRole = operation("ops", "team-roles-get-role");

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles */
export const opsCreate = operation("ops", "create");

/** GET /jsm/ops/api/{cloudId}/v1/roles/{identifier} */
export const opsCustomUserRolesGetRole = operation(
  "ops",
  "custom-user-roles-get-role"
);

/** PUT /jsm/ops/api/{cloudId}/v1/roles/{identifier} */
export const opsCustomUserRolesUpdate = operation(
  "ops",
  "custom-user-roles-update"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/roles/{identifier} */
export const opsCustomUserRolesDelete = operation(
  "ops",
  "custom-user-roles-delete"
);

/** POST /jsm/ops/api/{cloudId}/v1/roles/assign */
export const opsAssignCustomRole = operation("ops", "assign-custom-role");

/** GET /jsm/ops/api/{cloudId}/v1/roles */
export const opsGetRoles = operation("ops", "get-roles");

/** POST /jsm/ops/api/{cloudId}/v1/roles */
export const opsCreateCustomRole = operation("ops", "create-custom-role");

/** GET /jsm/ops/api/{cloudId}/v1/users/contacts */
export const opsList = operation("ops", "list");

/** POST /jsm/ops/api/{cloudId}/v1/users/contacts */
export const opsContactsCreate = operation("ops", "contacts-create");

/** PATCH /jsm/ops/api/{cloudId}/v1/users/contacts/{id}/activate */
export const opsActivate = operation("ops", "activate");

/** PATCH /jsm/ops/api/{cloudId}/v1/users/contacts/{id}/deactivate */
export const opsDeactivate = operation("ops", "deactivate");

/** GET /jsm/ops/api/{cloudId}/v1/users/contacts/{id} */
export const opsGet = operation("ops", "get");

/** PATCH /jsm/ops/api/{cloudId}/v1/users/contacts/{id} */
export const opsUpdate1 = operation("ops", "update-1");

/** DELETE /jsm/ops/api/{cloudId}/v1/users/contacts/{id} */
export const opsDelete1 = operation("ops", "delete-1");

/** GET /jsm/ops/api/{cloudId}/v1/integrations */
export const opsIntegrationsList = operation("ops", "integrations-list");

/** POST /jsm/ops/api/{cloudId}/v1/integrations */
export const opsIntegrationsCreate = operation("ops", "integrations-create");

/** GET /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions */
export const opsList1 = operation("ops", "list-1");

/** POST /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions */
export const opsCreate1 = operation("ops", "create-1");

/** GET /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/outgoing/alert-filter/main */
export const opsIntegrationOutgoingFiltersGet = operation(
  "ops",
  "integration-outgoing-filters-get"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/outgoing/alert-filter/main */
export const opsIntegrationOutgoingFiltersUpdate = operation(
  "ops",
  "integration-outgoing-filters-update"
);

/** GET /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions/{id} */
export const opsGet1 = operation("ops", "get-1");

/** PATCH /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions/{id} */
export const opsIntegrationActionsUpdate1 = operation(
  "ops",
  "integration-actions-update-1"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions/{id} */
export const opsIntegrationActionsDelete = operation(
  "ops",
  "integration-actions-delete"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions/{id}/order */
export const opsReorder = operation("ops", "reorder");

/** GET /jsm/ops/api/{cloudId}/v1/integrations/{id} */
export const opsGet2 = operation("ops", "get-2");

/** PATCH /jsm/ops/api/{cloudId}/v1/integrations/{id} */
export const opsUpdate2 = operation("ops", "update-2");

/** DELETE /jsm/ops/api/{cloudId}/v1/integrations/{id} */
export const opsIntegrationsDelete1 = operation("ops", "integrations-delete-1");

/** GET /jsm/ops/api/{cloudId}/v1/forwarding-rules */
export const opsListForwardings = operation("ops", "list-forwardings");

/** POST /jsm/ops/api/{cloudId}/v1/forwarding-rules */
export const opsCreateForwarding = operation("ops", "create-forwarding");

/** GET /jsm/ops/api/{cloudId}/v1/forwarding-rules/{id} */
export const opsGetForwarding = operation("ops", "get-forwarding");

/** PUT /jsm/ops/api/{cloudId}/v1/forwarding-rules/{id} */
export const opsUpdateForwarding = operation("ops", "update-forwarding");

/** DELETE /jsm/ops/api/{cloudId}/v1/forwarding-rules/{id} */
export const opsDeleteForwarding = operation("ops", "delete-forwarding");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats */
export const opsListHeartbeats = operation("ops", "list-heartbeats");

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats */
export const opsCreateHeartbeat = operation("ops", "create-heartbeat");

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats */
export const opsUpdateHeartbeat = operation("ops", "update-heartbeat");

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats */
export const opsDeleteHeartbeat = operation("ops", "delete-heartbeat");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats/ping */
export const opsPingHeartbeat = operation("ops", "ping-heartbeat");

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats/ping */
export const opsPingHeartbeatWithPost = operation(
  "ops",
  "ping-heartbeat-with-post"
);

/** PUT /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats/ping */
export const opsPingHeartbeatWithPut = operation(
  "ops",
  "ping-heartbeat-with-put"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats/ping */
export const opsPingHeartbeatWithPatch = operation(
  "ops",
  "ping-heartbeat-with-patch"
);

/** GET /jsm/ops/api/{cloudId}/v1/notification-rules */
export const opsListNotificationRule = operation(
  "ops",
  "list-notification-rule"
);

/** POST /jsm/ops/api/{cloudId}/v1/notification-rules */
export const opsCreateNotificationRule = operation(
  "ops",
  "create-notification-rule"
);

/** GET /jsm/ops/api/{cloudId}/v1/notification-rules/{id} */
export const opsGetNotificationRule = operation("ops", "get-notification-rule");

/** PATCH /jsm/ops/api/{cloudId}/v1/notification-rules/{id} */
export const opsUpdateNotificationRule = operation(
  "ops",
  "update-notification-rule"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/notification-rules/{id} */
export const opsDeleteNotificationRule = operation(
  "ops",
  "delete-notification-rule"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules */
export const opsListRoutingRules = operation("ops", "list-routing-rules");

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules */
export const opsCreateRoutingRule = operation("ops", "create-routing-rule");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules/{id} */
export const opsGetRoutingRule = operation("ops", "get-routing-rule");

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules/{id} */
export const opsUpdateRoutingRule = operation("ops", "update-routing-rule");

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules/{id} */
export const opsDeleteRoutingRule = operation("ops", "delete-routing-rule");

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules/{id}/change-order */
export const opsChangeRoutingRuleOrder = operation(
  "ops",
  "change-routing-rule-order"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/requests/{id} */
export const opsGetRequestStatus = operation("ops", "get-request-status");

/** GET /jsm/ops/api/{cloudId}/v1/alerts */
export const opsListAlerts = operation("ops", "list-alerts");

/** POST /jsm/ops/api/{cloudId}/v1/alerts */
export const opsCreateAlert = operation("ops", "create-alert");

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{id} */
export const opsGetAlertWithId = operation("ops", "get-alert-with-id");

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{id} */
export const opsDeleteAlert = operation("ops", "delete-alert");

/** GET /jsm/ops/api/{cloudId}/v1/alerts/alias */
export const opsGetAlertWithAlias = operation("ops", "get-alert-with-alias");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/acknowledge */
export const opsAckAlert = operation("ops", "ack-alert");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/assign */
export const opsAssignAlert = operation("ops", "assign-alert");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/responders */
export const opsAddResponder = operation("ops", "add-responder");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/extra-properties */
export const opsAddExtraPropertyToAlert = operation(
  "ops",
  "add-extra-property-to-alert"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{id}/extra-properties */
export const opsDeleteExtraPropertyFromAlert = operation(
  "ops",
  "delete-extra-property-from-alert"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/tags */
export const opsAddTags = operation("ops", "add-tags");

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{id}/tags */
export const opsDeleteTags = operation("ops", "delete-tags");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/services (experimental) */
export const opsAddServices = operation("ops", "add-services");

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{id}/services (experimental) */
export const opsRemoveServices = operation("ops", "remove-services");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/close */
export const opsCloseAlert = operation("ops", "close-alert");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/escalate */
export const opsEscalateAlert = operation("ops", "escalate-alert");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/action */
export const opsExecuteAlertAction = operation("ops", "execute-alert-action");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/snooze */
export const opsSnoozeAlert = operation("ops", "snooze-alert");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/unacknowledge */
export const opsUnackAlert = operation("ops", "unack-alert");

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{id}/notes */
export const opsGetAlertNotes = operation("ops", "get-alert-notes");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/notes */
export const opsAddAlertNote = operation("ops", "add-alert-note");

/** PATCH /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/notes/{id} */
export const opsUpdateAlertNote = operation("ops", "update-alert-note");

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/notes/{id} */
export const opsDeleteAlertNote = operation("ops", "delete-alert-note");

/** PATCH /jsm/ops/api/{cloudId}/v1/alerts/{id}/priority */
export const opsUpdateAlertPriority = operation("ops", "update-alert-priority");

/** PATCH /jsm/ops/api/{cloudId}/v1/alerts/{id}/message */
export const opsUpdateAlertMessage = operation("ops", "update-alert-message");

/** PATCH /jsm/ops/api/{cloudId}/v1/alerts/{id}/description */
export const opsUpdateAlertDescription = operation(
  "ops",
  "update-alert-description"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{id}/logs */
export const opsGetAlertLogs = operation("ops", "get-alert-logs");

/** GET /jsm/ops/api/{cloudId}/v1/syncs */
export const opsSyncsList = operation("ops", "syncs-list");

/** POST /jsm/ops/api/{cloudId}/v1/syncs */
export const opsCreateSync = operation("ops", "create-sync");

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{id} */
export const opsGetSync = operation("ops", "get-sync");

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{id} */
export const opsUpdateSync = operation("ops", "update-sync");

/** DELETE /jsm/ops/api/{cloudId}/v1/syncs/{id} */
export const opsDeleteSync = operation("ops", "delete-sync");

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions */
export const opsSyncActionsList1 = operation("ops", "sync-actions-list-1");

/** POST /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions */
export const opsSyncActionsCreate = operation("ops", "sync-actions-create");

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions/{id} */
export const opsSyncActionsGet = operation("ops", "sync-actions-get");

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions/{id} */
export const opsSyncActionsUpdate = operation("ops", "sync-actions-update");

/** DELETE /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions/{id} */
export const opsSyncActionsDelete = operation("ops", "sync-actions-delete");

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions/{id}/order */
export const opsSyncActionsReorder = operation("ops", "sync-actions-reorder");

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups */
export const opsList2 = operation("ops", "list-2");

/** POST /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups */
export const opsSyncActionGroupsCreate1 = operation(
  "ops",
  "sync-action-groups-create-1"
);

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups/{id} */
export const opsSyncActionGroupsGet1 = operation(
  "ops",
  "sync-action-groups-get-1"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups/{id} */
export const opsSyncActionGroupsUpdate1 = operation(
  "ops",
  "sync-action-groups-update-1"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups/{id} */
export const opsSyncActionGroupsDelete1 = operation(
  "ops",
  "sync-action-groups-delete-1"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups/{id}/order */
export const opsReorder1 = operation("ops", "reorder-1");

/** GET /jsm/ops/api/{cloudId}/v1/alerts/policies */
export const opsListGlobalPolicies = operation("ops", "list-global-policies");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/policies */
export const opsCreateGlobalPolicy = operation("ops", "create-global-policy");

/** GET /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId} */
export const opsGetGlobalPolicies = operation("ops", "get-global-policies");

/** PUT /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId} */
export const opsPutGlobalPolicies = operation("ops", "put-global-policies");

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId} */
export const opsDeleteGlobalPolicies = operation(
  "ops",
  "delete-global-policies"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId}/change-order */
export const opsPoliciesCreateGlobalPolicy = operation(
  "ops",
  "policies-create-global-policy"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId}/enable */
export const opsEnableGlobalPolicy = operation("ops", "enable-global-policy");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId}/disable */
export const opsDisableGlobalPolicy = operation("ops", "disable-global-policy");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies */
export const opsListTeamPolicies = operation("ops", "list-team-policies");

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies */
export const opsPutTeamPolicies = operation("ops", "put-team-policies");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId} */
export const opsGetTeamPolicies = operation("ops", "get-team-policies");

/** PUT /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId} */
export const opsTeamPoliciesPutTeamPolicies = operation(
  "ops",
  "team-policies-put-team-policies"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId} */
export const opsTeamPoliciesDeleteGlobalPolicies = operation(
  "ops",
  "team-policies-delete-global-policies"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId}/change-order */
export const opsTeamPoliciesCreateGlobalPolicy = operation(
  "ops",
  "team-policies-create-global-policy"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId}/enable */
export const opsTeamPoliciesEnableGlobalPolicy = operation(
  "ops",
  "team-policies-enable-global-policy"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId}/disable */
export const opsTeamPoliciesDisableGlobalPolicy = operation(
  "ops",
  "team-policies-disable-global-policy"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/enable-ops */
export const opsEnableOperations = operation("ops", "enable-operations");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/requests/{requestId} */
export const opsGetTeamRequestStatus = operation(
  "ops",
  "get-team-request-status"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams */
export const opsGetTeams = operation("ops", "get-teams");

/** GET /jsm/ops/api/{cloudId}/v1/jec/channels (experimental) */
export const opsListJecChannel = operation("ops", "list-jec-channel");

/** POST /jsm/ops/api/{cloudId}/v1/jec/channels (experimental) */
export const opsCreateJecChannel = operation("ops", "create-jec-channel");

/** GET /jsm/ops/api/{cloudId}/v1/jec/channels/{id} (experimental) */
export const opsGetJecChannel = operation("ops", "get-jec-channel");

/** DELETE /jsm/ops/api/{cloudId}/v1/jec/channels/{id} (experimental) */
export const opsDeleteJecChannel = operation("ops", "delete-jec-channel");

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/attachments */
export const opsGetAttachments = operation("ops", "get-attachments");

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/attachments */
export const opsAddAttachment = operation("ops", "add-attachment");

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/attachments/{id} */
export const opsGetAttachment = operation("ops", "get-attachment");

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/attachments/{id} */
export const opsDeleteAttachment = operation("ops", "delete-attachment");

/** POST /jsm/ops/api/{cloudId}/v1/jec/action (experimental) */
export const opsSendJecAction = operation("ops", "send-jec-action");

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId} (experimental) */
export const opsGetStakeholderCommsPage = operation(
  "ops",
  "get-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/update (experimental) */
export const opsUpdateStakeholderCommsPage = operation(
  "ops",
  "update-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/soft_delete (experimental) */
export const opsSoftDeleteStakeholderCommsPage = operation(
  "ops",
  "soft-delete-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages (experimental) */
export const opsCreateStakeholderCommsPage = operation(
  "ops",
  "create-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/permanent_delete (experimental) */
export const opsPermanentDeleteStakeholderCommsPage = operation(
  "ops",
  "permanent-delete-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/delete (experimental) */
export const opsDeleteStakeholderCommsPage = operation(
  "ops",
  "delete-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/delete_permanently (experimental) */
export const opsDeleteStakeholderCommsPagePermanentlyAlias = operation(
  "ops",
  "delete-stakeholder-comms-page-permanently-alias"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/recover (experimental) */
export const opsRecoverStakeholderCommsPage = operation(
  "ops",
  "recover-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/recover_deleted (experimental) */
export const opsRecoverDeletedStakeholderCommsPage = operation(
  "ops",
  "recover-deleted-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/unpublish (experimental) */
export const opsUnpublishStakeholderCommsPage = operation(
  "ops",
  "unpublish-stakeholder-comms-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/summary (experimental) */
export const opsGetStakeholderCommsPageSummaryDetails = operation(
  "ops",
  "get-stakeholder-comms-page-summary-details"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/uptime_percentage (experimental) */
export const opsGetStakeholderCommsPageUptimePercentage = operation(
  "ops",
  "get-stakeholder-comms-page-uptime-percentage"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/by_name/{name} (experimental) */
export const opsGetStakeholderCommsPageByName = operation(
  "ops",
  "get-stakeholder-comms-page-by-name"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/validate/name/{name} (experimental) */
export const opsValidateStakeholderCommsPageName = operation(
  "ops",
  "validate-stakeholder-comms-page-name"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/subdomain/suggest/{pageName} (experimental) */
export const opsSuggestStakeholderCommsSubdomain = operation(
  "ops",
  "suggest-stakeholder-comms-subdomain"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/subdomain/validate/{subdomain} (experimental) */
export const opsValidateStakeholderCommsSubdomain = operation(
  "ops",
  "validate-stakeholder-comms-subdomain"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/summary (experimental) */
export const opsGetStakeholderCommsPagesSummaryByCloudId = operation(
  "ops",
  "get-stakeholder-comms-pages-summary-by-cloud-id"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/summary/v2 (experimental) */
export const opsGetStakeholderCommsPagesSummaryByCloudIdV2 = operation(
  "ops",
  "get-stakeholder-comms-pages-summary-by-cloud-id-v2"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft (experimental) */
export const opsCreateStakeholderCommsDraftPage = operation(
  "ops",
  "create-stakeholder-comms-draft-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/{pageId} (experimental) */
export const opsGetStakeholderCommsDraftPage = operation(
  "ops",
  "get-stakeholder-comms-draft-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/{draftPageId}/update (experimental) */
export const opsUpdateStakeholderCommsDraftPage = operation(
  "ops",
  "update-stakeholder-comms-draft-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/{draftPageId}/delete (experimental) */
export const opsDeleteStakeholderCommsDraftPage = operation(
  "ops",
  "delete-stakeholder-comms-draft-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/by_name/{name} (experimental) */
export const opsGetStakeholderCommsDraftPageByName = operation(
  "ops",
  "get-stakeholder-comms-draft-page-by-name"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/{draftPageId}/publish (experimental) */
export const opsPublishStakeholderCommsDraftPage = operation(
  "ops",
  "publish-stakeholder-comms-draft-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/components/batch_process (experimental) */
export const opsBatchProcessStakeholderCommsComponents = operation(
  "ops",
  "batch-process-stakeholder-comms-components"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/components/draft (experimental) */
export const opsListStakeholderCommsDraftComponentsForPage = operation(
  "ops",
  "list-stakeholder-comms-draft-components-for-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/components/uptime (experimental) */
export const opsGetStakeholderCommsComponentsUptimeForPage = operation(
  "ops",
  "get-stakeholder-comms-components-uptime-for-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/components/draft/v2 (experimental) */
export const opsListStakeholderCommsDraftComponentsForPageV2 = operation(
  "ops",
  "list-stakeholder-comms-draft-components-for-page-v2"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/components/uptime/v2 (experimental) */
export const opsGetStakeholderCommsComponentsUptimeForPageV2 = operation(
  "ops",
  "get-stakeholder-comms-components-uptime-for-page-v2"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/components/{componentId}/uptime (experimental) */
export const opsGetStakeholderCommsComponentWithUptime = operation(
  "ops",
  "get-stakeholder-comms-component-with-uptime"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/components/{componentId}/uptime_percentage (experimental) */
export const opsGetStakeholderCommsNestedComponentWithUptimePercentage =
  operation(
    "ops",
    "get-stakeholder-comms-nested-component-with-uptime-percentage"
  );

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/list (experimental) */
export const opsListStakeholderCommsIncidents = operation(
  "ops",
  "list-stakeholder-comms-incidents"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents (experimental) */
export const opsCreateStakeholderCommsIncident = operation(
  "ops",
  "create-stakeholder-comms-incident"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/update (experimental) */
export const opsUpdateStakeholderCommsIncident = operation(
  "ops",
  "update-stakeholder-comms-incident"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/templates/list (experimental) */
export const opsListStakeholderCommsIncidentTemplates = operation(
  "ops",
  "list-stakeholder-comms-incident-templates"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/templates/{incidentTemplateId} (experimental) */
export const opsGetStakeholderCommsIncidentTemplate = operation(
  "ops",
  "get-stakeholder-comms-incident-template"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/get (experimental) */
export const opsGetStakeholderCommsIncidentByIdentifier = operation(
  "ops",
  "get-stakeholder-comms-incident-by-identifier"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/list/v2 (experimental) */
export const opsListStakeholderCommsIncidentsV2 = operation(
  "ops",
  "list-stakeholder-comms-incidents-v2"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/list (experimental) */
export const opsListStakeholderCommsStakeholders = operation(
  "ops",
  "list-stakeholder-comms-stakeholders"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders (experimental) */
export const opsCreateStakeholderCommsStakeholder = operation(
  "ops",
  "create-stakeholder-comms-stakeholder"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/update (experimental) */
export const opsUpdateStakeholderCommsStakeholder = operation(
  "ops",
  "update-stakeholder-comms-stakeholder"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/{stakeholderId}/delete (experimental) */
export const opsDeleteStakeholderCommsStakeholder = operation(
  "ops",
  "delete-stakeholder-comms-stakeholder"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/bulk (experimental) */
export const opsBulkCreateStakeholderCommsStakeholders = operation(
  "ops",
  "bulk-create-stakeholder-comms-stakeholders"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/bulk_delete (experimental) */
export const opsBulkDeleteStakeholderCommsStakeholders = operation(
  "ops",
  "bulk-delete-stakeholder-comms-stakeholders"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/resend_invite (experimental) */
export const opsResendStakeholderCommsStakeholderInvite = operation(
  "ops",
  "resend-stakeholder-comms-stakeholder-invite"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/get (experimental) */
export const opsGetStakeholderCommsStakeholderByIdentifier = operation(
  "ops",
  "get-stakeholder-comms-stakeholder-by-identifier"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/by_ari (experimental) */
export const opsGetStakeholderCommsStakeholdersByAri = operation(
  "ops",
  "get-stakeholder-comms-stakeholders-by-ari"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/by_assignment/v2 (experimental) */
export const opsGetStakeholderCommsStakeholdersByAssignmentV2 = operation(
  "ops",
  "get-stakeholder-comms-stakeholders-by-assignment-v2"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/flattened_list (experimental) */
export const opsGetStakeholderCommsFlattenedStakeholdersList = operation(
  "ops",
  "get-stakeholder-comms-flattened-stakeholders-list"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/from_similar_incidents/{incidentKey} (experimental) */
export const opsGetStakeholderCommsStakeholdersFromSimilarIncidents = operation(
  "ops",
  "get-stakeholder-comms-stakeholders-from-similar-incidents"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/assignments/remove (experimental) */
export const opsRemoveStakeholderCommsStakeholderAssignment = operation(
  "ops",
  "remove-stakeholder-comms-stakeholder-assignment"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/list (experimental) */
export const opsListStakeholderCommsSubscribers = operation(
  "ops",
  "list-stakeholder-comms-subscribers"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers (experimental) */
export const opsCreateStakeholderCommsSubscriber = operation(
  "ops",
  "create-stakeholder-comms-subscriber"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/unsubscribe (experimental) */
export const opsUnsubscribeStakeholderCommsSubscriber = operation(
  "ops",
  "unsubscribe-stakeholder-comms-subscriber"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/validate_token (experimental) */
export const opsValidateStakeholderCommsSubscriberToken = operation(
  "ops",
  "validate-stakeholder-comms-subscriber-token"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/total_in_cloud (experimental) */
export const opsGetStakeholderCommsSubscribersTotalInCloud = operation(
  "ops",
  "get-stakeholder-comms-subscribers-total-in-cloud"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/stats (experimental) */
export const opsGetStakeholderCommsSubscriptionStats = operation(
  "ops",
  "get-stakeholder-comms-subscription-stats"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups (experimental) */
export const opsCreateStakeholderCommsGroup = operation(
  "ops",
  "create-stakeholder-comms-group"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId} (experimental) */
export const opsGetStakeholderCommsGroup = operation(
  "ops",
  "get-stakeholder-comms-group"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/update (experimental) */
export const opsUpdateStakeholderCommsGroup = operation(
  "ops",
  "update-stakeholder-comms-group"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/delete (experimental) */
export const opsDeleteStakeholderCommsGroup = operation(
  "ops",
  "delete-stakeholder-comms-group"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/members (experimental) */
export const opsAddStakeholderCommsGroupMembers = operation(
  "ops",
  "add-stakeholder-comms-group-members"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/members/remove (experimental) */
export const opsRemoveStakeholderCommsGroupMembers = operation(
  "ops",
  "remove-stakeholder-comms-group-members"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/by_membership/{id} (experimental) */
export const opsGetStakeholderCommsGroupsByMembership = operation(
  "ops",
  "get-stakeholder-comms-groups-by-membership"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{id}/with_memberships (experimental) */
export const opsGetStakeholderCommsGroupWithMemberships = operation(
  "ops",
  "get-stakeholder-comms-group-with-memberships"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/with_memberships (experimental) */
export const opsGetStakeholderCommsGroupsWithMemberships = operation(
  "ops",
  "get-stakeholder-comms-groups-with-memberships"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/with_stakeholders (experimental) */
export const opsGetStakeholderCommsGroupsWithStakeholders = operation(
  "ops",
  "get-stakeholder-comms-groups-with-stakeholders"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/by_name/{name} (experimental) */
export const opsGetStakeholderCommsGroupsByName = operation(
  "ops",
  "get-stakeholder-comms-groups-by-name"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/memberships (experimental) */
export const opsGetStakeholderCommsStakeholderGroupMemberships = operation(
  "ops",
  "get-stakeholder-comms-stakeholder-group-memberships"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/validate/name/{name} (experimental) */
export const opsValidateStakeholderCommsGroupName = operation(
  "ops",
  "validate-stakeholder-comms-group-name"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/bulk_delete (experimental) */
export const opsBulkDeleteStakeholderCommsGroups = operation(
  "ops",
  "bulk-delete-stakeholder-comms-groups"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/list/connection (experimental) */
export const opsListStakeholderCommsSubscribersConnection = operation(
  "ops",
  "list-stakeholder-comms-subscribers-connection"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/delete (experimental) */
export const opsDeleteStakeholderCommsSubscribers = operation(
  "ops",
  "delete-stakeholder-comms-subscribers"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/assignments/by_stakeholder/v2 (experimental) */
export const opsGetStakeholderCommsAssignmentsByStakeholderV2 = operation(
  "ops",
  "get-stakeholder-comms-assignments-by-stakeholder-v2"
);
