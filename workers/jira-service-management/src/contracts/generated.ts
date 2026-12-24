// Written by scripts/generate.ts from Atlassian's Service Management documents; do not edit.
// One contract per operation, exported by name, its segment first, so callers import them as
// they import the hand-written ones: `call(apiGetQueues, { serviceDeskId: "1" })`. Then the
// functions that say, for the person asked, what a call would do.
import { contractOf, lineOf } from "../api.ts";

/** GET /rest/servicedeskapi/assets/workspace */
export const apiGetAssetsWorkspaces = contractOf(
  "jira-service-management::api::get-assets-workspaces"
);

/** POST /rest/servicedeskapi/customer */
export const apiCreateCustomer = contractOf(
  "jira-service-management::api::create-customer"
);

/** PUT /rest/servicedeskapi/customer/user/{accountId}/revoke-portal-only-access */
export const apiRevokePortalOnlyAccessForUser = contractOf(
  "jira-service-management::api::revoke-portal-only-access-for-user"
);

/** GET /rest/servicedeskapi/info */
export const apiGetInfo = contractOf("jira-service-management::api::get-info");

/** GET /rest/servicedeskapi/insight/workspace */
export const apiGetInsightWorkspaces = contractOf(
  "jira-service-management::api::get-insight-workspaces"
);

/** GET /rest/servicedeskapi/knowledgebase/article */
export const apiGetArticles = contractOf(
  "jira-service-management::api::get-articles"
);

/** GET /rest/servicedeskapi/knowledgebase/article/view/{pageId} */
export const apiViewArticle = contractOf(
  "jira-service-management::api::view-article"
);

/** GET /rest/servicedeskapi/organization */
export const apiGetOrganizations = contractOf(
  "jira-service-management::api::get-organizations"
);

/** POST /rest/servicedeskapi/organization */
export const apiCreateOrganization = contractOf(
  "jira-service-management::api::create-organization"
);

/** GET /rest/servicedeskapi/organization/{organizationId} */
export const apiGetOrganization = contractOf(
  "jira-service-management::api::get-organization"
);

/** DELETE /rest/servicedeskapi/organization/{organizationId} */
export const apiDeleteOrganization = contractOf(
  "jira-service-management::api::delete-organization"
);

/** GET /rest/servicedeskapi/organization/{organizationId}/property */
export const apiGetPropertiesKeys = contractOf(
  "jira-service-management::api::get-properties-keys"
);

/** GET /rest/servicedeskapi/organization/{organizationId}/property/{propertyKey} */
export const apiGetProperty = contractOf(
  "jira-service-management::api::get-property"
);

/** PUT /rest/servicedeskapi/organization/{organizationId}/property/{propertyKey} */
export const apiSetProperty = contractOf(
  "jira-service-management::api::set-property"
);

/** DELETE /rest/servicedeskapi/organization/{organizationId}/property/{propertyKey} */
export const apiDeleteProperty = contractOf(
  "jira-service-management::api::delete-property"
);

/** GET /rest/servicedeskapi/organization/{organizationId}/user */
export const apiGetUsersInOrganization = contractOf(
  "jira-service-management::api::get-users-in-organization"
);

/** POST /rest/servicedeskapi/organization/{organizationId}/user */
export const apiAddUsersToOrganization = contractOf(
  "jira-service-management::api::add-users-to-organization"
);

/** DELETE /rest/servicedeskapi/organization/{organizationId}/user */
export const apiRemoveUsersFromOrganization = contractOf(
  "jira-service-management::api::remove-users-from-organization"
);

/** GET /rest/servicedeskapi/request */
export const apiGetCustomerRequests = contractOf(
  "jira-service-management::api::get-customer-requests"
);

/** POST /rest/servicedeskapi/request */
export const apiCreateCustomerRequest = contractOf(
  "jira-service-management::api::create-customer-request"
);

/** POST /rest/servicedeskapi/request/validate */
export const apiValidateCustomerRequest = contractOf(
  "jira-service-management::api::validate-customer-request"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey} */
export const apiGetCustomerRequestByIdOrKey = contractOf(
  "jira-service-management::api::get-customer-request-by-id-or-key"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/approval */
export const apiGetApprovals = contractOf(
  "jira-service-management::api::get-approvals"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/approval/{approvalId} */
export const apiGetApprovalById = contractOf(
  "jira-service-management::api::get-approval-by-id"
);

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/approval/{approvalId} */
export const apiAnswerApproval = contractOf(
  "jira-service-management::api::answer-approval"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/attachment */
export const apiGetAttachmentsForRequest = contractOf(
  "jira-service-management::api::get-attachments-for-request"
);

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/attachment */
export const apiCreateCommentWithAttachment = contractOf(
  "jira-service-management::api::create-comment-with-attachment"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/attachment/{attachmentId} */
export const apiGetAttachmentContent = contractOf(
  "jira-service-management::api::get-attachment-content"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/attachment/{attachmentId}/thumbnail */
export const apiGetAttachmentThumbnail = contractOf(
  "jira-service-management::api::get-attachment-thumbnail"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/comment */
export const apiGetRequestComments = contractOf(
  "jira-service-management::api::get-request-comments"
);

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/comment */
export const apiCreateRequestComment = contractOf(
  "jira-service-management::api::create-request-comment"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/comment/{commentId} */
export const apiGetRequestCommentById = contractOf(
  "jira-service-management::api::get-request-comment-by-id"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/comment/{commentId}/attachment (experimental) */
export const apiGetCommentAttachments = contractOf(
  "jira-service-management::api::get-comment-attachments"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/notification */
export const apiGetSubscriptionStatus = contractOf(
  "jira-service-management::api::get-subscription-status"
);

/** PUT /rest/servicedeskapi/request/{issueIdOrKey}/notification */
export const apiSubscribe = contractOf(
  "jira-service-management::api::subscribe"
);

/** DELETE /rest/servicedeskapi/request/{issueIdOrKey}/notification */
export const apiUnsubscribe = contractOf(
  "jira-service-management::api::unsubscribe"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/participant */
export const apiGetRequestParticipants = contractOf(
  "jira-service-management::api::get-request-participants"
);

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/participant */
export const apiAddRequestParticipants = contractOf(
  "jira-service-management::api::add-request-participants"
);

/** DELETE /rest/servicedeskapi/request/{issueIdOrKey}/participant */
export const apiRemoveRequestParticipants = contractOf(
  "jira-service-management::api::remove-request-participants"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/sla */
export const apiGetSlaInformation = contractOf(
  "jira-service-management::api::get-sla-information"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/sla/{slaMetricId} */
export const apiGetSlaInformationById = contractOf(
  "jira-service-management::api::get-sla-information-by-id"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/status */
export const apiGetCustomerRequestStatus = contractOf(
  "jira-service-management::api::get-customer-request-status"
);

/** GET /rest/servicedeskapi/request/{issueIdOrKey}/transition */
export const apiGetCustomerTransitions = contractOf(
  "jira-service-management::api::get-customer-transitions"
);

/** POST /rest/servicedeskapi/request/{issueIdOrKey}/transition */
export const apiPerformCustomerTransition = contractOf(
  "jira-service-management::api::perform-customer-transition"
);

/** GET /rest/servicedeskapi/request/{requestIdOrKey}/feedback (experimental) */
export const apiGetFeedback = contractOf(
  "jira-service-management::api::get-feedback"
);

/** POST /rest/servicedeskapi/request/{requestIdOrKey}/feedback (experimental) */
export const apiPostFeedback = contractOf(
  "jira-service-management::api::post-feedback"
);

/** DELETE /rest/servicedeskapi/request/{requestIdOrKey}/feedback (experimental) */
export const apiDeleteFeedback = contractOf(
  "jira-service-management::api::delete-feedback"
);

/** GET /rest/servicedeskapi/requesttype (experimental) */
export const apiGetAllRequestTypes = contractOf(
  "jira-service-management::api::get-all-request-types"
);

/** GET /rest/servicedeskapi/servicedesk */
export const apiGetServiceDesks = contractOf(
  "jira-service-management::api::get-service-desks"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId} */
export const apiGetServiceDeskById = contractOf(
  "jira-service-management::api::get-service-desk-by-id"
);

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/attachTemporaryFile */
export const apiAttachTemporaryFile = contractOf(
  "jira-service-management::api::attach-temporary-file"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer (experimental) */
export const apiGetCustomers = contractOf(
  "jira-service-management::api::get-customers"
);

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer */
export const apiAddCustomers = contractOf(
  "jira-service-management::api::add-customers"
);

/** DELETE /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer (experimental) */
export const apiRemoveCustomers = contractOf(
  "jira-service-management::api::remove-customers"
);

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/customer/invite (experimental) */
export const apiInviteCustomer = contractOf(
  "jira-service-management::api::invite-customer"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/knowledgebase/article */
export const apiServicedeskGetArticles = contractOf(
  "jira-service-management::api::servicedesk-get-articles"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/organization */
export const apiOrganizationGetOrganizations = contractOf(
  "jira-service-management::api::organization-get-organizations"
);

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/organization */
export const apiAddOrganization = contractOf(
  "jira-service-management::api::add-organization"
);

/** DELETE /rest/servicedeskapi/servicedesk/{serviceDeskId}/organization */
export const apiRemoveOrganization = contractOf(
  "jira-service-management::api::remove-organization"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/queue */
export const apiGetQueues = contractOf(
  "jira-service-management::api::get-queues"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/queue/{queueId} */
export const apiGetQueue = contractOf(
  "jira-service-management::api::get-queue"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/queue/{queueId}/issue */
export const apiGetIssuesInQueue = contractOf(
  "jira-service-management::api::get-issues-in-queue"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype */
export const apiGetRequestTypes = contractOf(
  "jira-service-management::api::get-request-types"
);

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype (experimental) */
export const apiCreateRequestType = contractOf(
  "jira-service-management::api::create-request-type"
);

/** POST /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/permissions/check (experimental) */
export const apiCheckRequestTypePermissions = contractOf(
  "jira-service-management::api::check-request-type-permissions"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId} */
export const apiGetRequestTypeById = contractOf(
  "jira-service-management::api::get-request-type-by-id"
);

/** DELETE /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId} (experimental) */
export const apiDeleteRequestType = contractOf(
  "jira-service-management::api::delete-request-type"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/field */
export const apiGetRequestTypeFields = contractOf(
  "jira-service-management::api::get-request-type-fields"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/property (experimental) */
export const apiServicedeskGetPropertiesKeys = contractOf(
  "jira-service-management::api::servicedesk-get-properties-keys"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/property/{propertyKey} (experimental) */
export const apiServicedeskGetProperty = contractOf(
  "jira-service-management::api::servicedesk-get-property"
);

/** PUT /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/property/{propertyKey} (experimental) */
export const apiServicedeskSetProperty = contractOf(
  "jira-service-management::api::servicedesk-set-property"
);

/** DELETE /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttype/{requestTypeId}/property/{propertyKey} (experimental) */
export const apiServicedeskDeleteProperty = contractOf(
  "jira-service-management::api::servicedesk-delete-property"
);

/** GET /rest/servicedeskapi/servicedesk/{serviceDeskId}/requesttypegroup */
export const apiGetRequestTypeGroups = contractOf(
  "jira-service-management::api::get-request-type-groups"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/aql/objects */
export const assetsAqlFindObjects = contractOf(
  "jira-service-management::assets::aql-find-objects"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/icon/{id} */
export const assetsIconFind = contractOf(
  "jira-service-management::assets::icon-find"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/icon/{id}/icon.png */
export const assetsIconLoadImage = contractOf(
  "jira-service-management::assets::icon-load-image"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/icon/global */
export const assetsIconFindGlobalIcons = contractOf(
  "jira-service-management::assets::icon-find-global-icons"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/import/start/{id} */
export const assetsImportStart = contractOf(
  "jira-service-management::assets::import-start"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{id} */
export const assetsGetImportSource = contractOf(
  "jira-service-management::assets::get-import-source"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/mapping */
export const assetsSubmitSchemaAndMappingConfiguration = contractOf(
  "jira-service-management::assets::submit-schema-and-mapping-configuration"
);

/** PATCH /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/mapping */
export const assetsUpdateSchemaAndMappingConfiguration = contractOf(
  "jira-service-management::assets::update-schema-and-mapping-configuration"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/mapping/progress/{resourceId} */
export const assetsGetTheProgressOfAnAsynchronousSchemaAndMappingOperation =
  contractOf(
    "jira-service-management::assets::get-the-progress-of-an-asynchronous-schema-and-mapping-operation"
  );

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/configstatus */
export const assetsStatusOfImportConfiguration = contractOf(
  "jira-service-management::assets::status-of-import-configuration"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/schema-and-mapping */
export const assetsGetSchemaAndMappingOfImportConfiguration = contractOf(
  "jira-service-management::assets::get-schema-and-mapping-of-import-configuration"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions */
export const assetsStartDataIngestion = contractOf(
  "jira-service-management::assets::start-data-ingestion"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{importExecutionId} */
export const assetsCancelImport = contractOf(
  "jira-service-management::assets::cancel-import"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{importExecutionId}/progress */
export const assetsSubmitProgress = contractOf(
  "jira-service-management::assets::submit-progress"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{importExecutionId}/data */
export const assetsSubmitDataForIngestion = contractOf(
  "jira-service-management::assets::submit-data-for-ingestion"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{importExecutionId}/status */
export const assetsStatusOfImportExecution = contractOf(
  "jira-service-management::assets::status-of-import-execution"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/status */
export const assetsStatusOfMostRecentlyCreatedImportExecution = contractOf(
  "jira-service-management::assets::status-of-most-recently-created-import-execution"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/executions/{executionId}/history/failed */
export const assetsCreateFailedImportHistory = contractOf(
  "jira-service-management::assets::create-failed-import-history"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/token */
export const assetsGenerateBearerToken = contractOf(
  "jira-service-management::assets::generate-bearer-token"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/schedule */
export const assetsGetImportScheduleLinks = contractOf(
  "jira-service-management::assets::get-import-schedule-links"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/iql/objects */
export const assetsIqlFindObjects = contractOf(
  "jira-service-management::assets::iql-find-objects"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/object/{id} */
export const assetsObjectFind = contractOf(
  "jira-service-management::assets::object-find"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/object/{id} */
export const assetsObjectUpdate = contractOf(
  "jira-service-management::assets::object-update"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/object/{id} */
export const assetsObjectDelete = contractOf(
  "jira-service-management::assets::object-delete"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/object/{id}/attributes */
export const assetsObjectFindAttributes = contractOf(
  "jira-service-management::assets::object-find-attributes"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/object/{id}/history */
export const assetsObjectFindHistoryEntries = contractOf(
  "jira-service-management::assets::object-find-history-entries"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/object/{id}/referenceinfo */
export const assetsObjectFindReferences = contractOf(
  "jira-service-management::assets::object-find-references"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/create */
export const assetsObjectCreate = contractOf(
  "jira-service-management::assets::object-create"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/navlist/aql */
export const assetsObjectNavigatorList = contractOf(
  "jira-service-management::assets::object-navigator-list"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/navlist/iql */
export const assetsObjectNavigatorListDeprecated = contractOf(
  "jira-service-management::assets::object-navigator-list-deprecated"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/aql */
export const assetsObjectsByAql = contractOf(
  "jira-service-management::assets::objects-by-aql"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/object/aql/totalcount */
export const assetsCountObjectsByAql = contractOf(
  "jira-service-management::assets::count-objects-by-aql"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectconnectedtickets/{objectId}/tickets */
export const assetsObjectConnectedTickets = contractOf(
  "jira-service-management::assets::object-connected-tickets"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/list */
export const assetsSchemaList = contractOf(
  "jira-service-management::assets::schema-list"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/objectschema/create */
export const assetsSchemaCreate = contractOf(
  "jira-service-management::assets::schema-create"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id} */
export const assetsSchemaFind = contractOf(
  "jira-service-management::assets::schema-find"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id} */
export const assetsSchemaUpdate = contractOf(
  "jira-service-management::assets::schema-update"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id} */
export const assetsSchemaDelete = contractOf(
  "jira-service-management::assets::schema-delete"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id}/attributes */
export const assetsSchemaFindAllAttributes = contractOf(
  "jira-service-management::assets::schema-find-all-attributes"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id}/objecttypes */
export const assetsSchemaFindAllObjectTypes = contractOf(
  "jira-service-management::assets::schema-find-all-object-types"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objectschema/{id}/objecttypes/flat */
export const assetsSchemaFindAllObjectTypesFlat = contractOf(
  "jira-service-management::assets::schema-find-all-object-types-flat"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id} */
export const assetsObjectTypeFind = contractOf(
  "jira-service-management::assets::object-type-find"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id} */
export const assetsObjectTypeUpdate = contractOf(
  "jira-service-management::assets::object-type-update"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id} */
export const assetsObjectTypeDelete = contractOf(
  "jira-service-management::assets::object-type-delete"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id}/attributes */
export const assetsObjectTypeFindAllAttributes = contractOf(
  "jira-service-management::assets::object-type-find-all-attributes"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/objecttype/{id}/position */
export const assetsObjectTypeChangePosition = contractOf(
  "jira-service-management::assets::object-type-change-position"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/objecttype/create */
export const assetsObjectTypeCreate = contractOf(
  "jira-service-management::assets::object-type-create"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/objecttypeattribute/{objectTypeId} */
export const assetsObjectTypeAttributeCreate = contractOf(
  "jira-service-management::assets::object-type-attribute-create"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/objecttypeattribute/{objectTypeId}/{id} */
export const assetsObjectTypeAttributeUpdate = contractOf(
  "jira-service-management::assets::object-type-attribute-update"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/objecttypeattribute/{id} */
export const assetsObjectTypeAttributeDelete = contractOf(
  "jira-service-management::assets::object-type-attribute-delete"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/progress/category/imports/{id} */
export const assetsProgressImport = contractOf(
  "jira-service-management::assets::progress-import"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/config/statustype */
export const assetsStatusList = contractOf(
  "jira-service-management::assets::status-list"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/config/statustype */
export const assetsStatusCreate = contractOf(
  "jira-service-management::assets::status-create"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/config/statustype/{id} */
export const assetsStatusFind = contractOf(
  "jira-service-management::assets::status-find"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/config/statustype/{id} */
export const assetsStatusUpdate = contractOf(
  "jira-service-management::assets::status-update"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/config/statustype/{id} */
export const assetsStatusDelete = contractOf(
  "jira-service-management::assets::status-delete"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/config/referencetype */
export const assetsReferenceTypeList = contractOf(
  "jira-service-management::assets::reference-type-list"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/config/referencetype */
export const assetsReferenceTypeCreate = contractOf(
  "jira-service-management::assets::reference-type-create"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/global/config/objectschema/{id}/property */
export const assetsGeneralConfigurationUpdate = contractOf(
  "jira-service-management::assets::general-configuration-update"
);

/** POST /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/importschedule */
export const assetsCreateImportSchedule = contractOf(
  "jira-service-management::assets::create-import-schedule"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/importschedule/{importScheduleId} */
export const assetsGetImportSchedule = contractOf(
  "jira-service-management::assets::get-import-schedule"
);

/** PUT /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/importschedule/{importScheduleId} */
export const assetsUpdateImportSchedule = contractOf(
  "jira-service-management::assets::update-import-schedule"
);

/** DELETE /jsm/assets/workspace/{workspaceId}/v1/importsource/{importSourceId}/importschedule/{importScheduleId} */
export const assetsDeleteImportSchedule = contractOf(
  "jira-service-management::assets::delete-import-schedule"
);

/** GET /jsm/assets/workspace/{workspaceId}/v1/usage */
export const assetsGetTenantUsageInfo = contractOf(
  "jira-service-management::assets::get-tenant-usage-info"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules */
export const opsListSchedules = contractOf(
  "jira-service-management::ops::list-schedules"
);

/** POST /jsm/ops/api/{cloudId}/v1/schedules */
export const opsCreateSchedule = contractOf(
  "jira-service-management::ops::create-schedule"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{id} */
export const opsGetSchedule = contractOf(
  "jira-service-management::ops::get-schedule"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/schedules/{id} */
export const opsUpdateSchedule = contractOf(
  "jira-service-management::ops::update-schedule"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/schedules/{id} */
export const opsDeleteSchedule = contractOf(
  "jira-service-management::ops::delete-schedule"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations */
export const opsListRotations = contractOf(
  "jira-service-management::ops::list-rotations"
);

/** POST /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations */
export const opsCreateRotation = contractOf(
  "jira-service-management::ops::create-rotation"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations/{id} */
export const opsGetRotation = contractOf(
  "jira-service-management::ops::get-rotation"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations/{id} */
export const opsUpdateRotation = contractOf(
  "jira-service-management::ops::update-rotation"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/rotations/{id} */
export const opsDeleteRotation = contractOf(
  "jira-service-management::ops::delete-rotation"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides */
export const opsListOverrides = contractOf(
  "jira-service-management::ops::list-overrides"
);

/** POST /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides */
export const opsCreateOverride = contractOf(
  "jira-service-management::ops::create-override"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides/{alias} */
export const opsGetOverride = contractOf(
  "jira-service-management::ops::get-override"
);

/** PUT /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides/{alias} */
export const opsUpdateOverride = contractOf(
  "jira-service-management::ops::update-override"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/overrides/{alias} */
export const opsDeleteOverride = contractOf(
  "jira-service-management::ops::delete-override"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/timeline */
export const opsGetTimeline = contractOf(
  "jira-service-management::ops::get-timeline"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}.ics */
export const opsExportTimeline = contractOf(
  "jira-service-management::ops::export-timeline"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/on-calls */
export const opsGetOnCalls = contractOf(
  "jira-service-management::ops::get-on-calls"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/{scheduleId}/next-on-calls */
export const opsGetNextOnCalls = contractOf(
  "jira-service-management::ops::get-next-on-calls"
);

/** GET /jsm/ops/api/{cloudId}/v1/schedules/on-calls/{userIdentifier}.ics */
export const opsExportOnCalls = contractOf(
  "jira-service-management::ops::export-on-calls"
);

/** GET /jsm/ops/api/{cloudId}/v1/escalations */
export const opsListGlobalEscalations = contractOf(
  "jira-service-management::ops::list-global-escalations"
);

/** POST /jsm/ops/api/{cloudId}/v1/escalations */
export const opsCreateGlobalEscalation = contractOf(
  "jira-service-management::ops::create-global-escalation"
);

/** GET /jsm/ops/api/{cloudId}/v1/escalations/{id} */
export const opsGetGlobalEscalation = contractOf(
  "jira-service-management::ops::get-global-escalation"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations */
export const opsListEscalation = contractOf(
  "jira-service-management::ops::list-escalation"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations */
export const opsCreateEscalation = contractOf(
  "jira-service-management::ops::create-escalation"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations/{id} */
export const opsGetEscalation = contractOf(
  "jira-service-management::ops::get-escalation"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations/{id} */
export const opsUpdateEscalation = contractOf(
  "jira-service-management::ops::update-escalation"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/escalations/{id} */
export const opsDeleteEscalation = contractOf(
  "jira-service-management::ops::delete-escalation"
);

/** GET /jsm/ops/api/{cloudId}/v1/logs */
export const opsListLogs = contractOf(
  "jira-service-management::ops::list-logs"
);

/** GET /jsm/ops/api/{cloudId}/v1/maintenances */
export const opsListGlobalMaintenances = contractOf(
  "jira-service-management::ops::list-global-maintenances"
);

/** POST /jsm/ops/api/{cloudId}/v1/maintenances */
export const opsCreateGlobalMaintenance = contractOf(
  "jira-service-management::ops::create-global-maintenance"
);

/** GET /jsm/ops/api/{cloudId}/v1/maintenances/{id} */
export const opsGetGlobalMaintenance = contractOf(
  "jira-service-management::ops::get-global-maintenance"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/maintenances/{id} */
export const opsUpdateGlobalMaintenance = contractOf(
  "jira-service-management::ops::update-global-maintenance"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/maintenances/{id} */
export const opsDeleteGlobalMaintenance = contractOf(
  "jira-service-management::ops::delete-global-maintenance"
);

/** POST /jsm/ops/api/{cloudId}/v1/maintenances/{id}/cancel */
export const opsCancelGlobalMaintenance = contractOf(
  "jira-service-management::ops::cancel-global-maintenance"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances */
export const opsListTeamMaintenances = contractOf(
  "jira-service-management::ops::list-team-maintenances"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances */
export const opsCreateTeamMaintenance = contractOf(
  "jira-service-management::ops::create-team-maintenance"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances/{id} */
export const opsGetTeamMaintenance = contractOf(
  "jira-service-management::ops::get-team-maintenance"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances/{id} */
export const opsUpdateTeamMaintenance = contractOf(
  "jira-service-management::ops::update-team-maintenance"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances/{id} */
export const opsDeleteTeamMaintenance = contractOf(
  "jira-service-management::ops::delete-team-maintenance"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/maintenances/{id}/cancel */
export const opsCancelTeamMaintenance = contractOf(
  "jira-service-management::ops::cancel-team-maintenance"
);

/** GET /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps */
export const opsListNotificationRuleSteps = contractOf(
  "jira-service-management::ops::list-notification-rule-steps"
);

/** POST /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps */
export const opsCreateNotificationRuleStep = contractOf(
  "jira-service-management::ops::create-notification-rule-step"
);

/** GET /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps/{id} */
export const opsGetNotificationRuleStep = contractOf(
  "jira-service-management::ops::get-notification-rule-step"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps/{id} */
export const opsUpdateNotificationRuleStep = contractOf(
  "jira-service-management::ops::update-notification-rule-step"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/notification-rules/{ruleId}/steps/{id} */
export const opsDeleteNotificationRuleStep = contractOf(
  "jira-service-management::ops::delete-notification-rule-step"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles/{identifier} */
export const opsGetRole = contractOf("jira-service-management::ops::get-role");

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles/{identifier} */
export const opsUpdate = contractOf("jira-service-management::ops::update");

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles/{identifier} */
export const opsDelete = contractOf("jira-service-management::ops::delete");

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles */
export const opsTeamRolesGetRole = contractOf(
  "jira-service-management::ops::team-roles-get-role"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/roles */
export const opsCreate = contractOf("jira-service-management::ops::create");

/** GET /jsm/ops/api/{cloudId}/v1/roles/{identifier} */
export const opsCustomUserRolesGetRole = contractOf(
  "jira-service-management::ops::custom-user-roles-get-role"
);

/** PUT /jsm/ops/api/{cloudId}/v1/roles/{identifier} */
export const opsCustomUserRolesUpdate = contractOf(
  "jira-service-management::ops::custom-user-roles-update"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/roles/{identifier} */
export const opsCustomUserRolesDelete = contractOf(
  "jira-service-management::ops::custom-user-roles-delete"
);

/** POST /jsm/ops/api/{cloudId}/v1/roles/assign */
export const opsAssignCustomRole = contractOf(
  "jira-service-management::ops::assign-custom-role"
);

/** GET /jsm/ops/api/{cloudId}/v1/roles */
export const opsGetRoles = contractOf(
  "jira-service-management::ops::get-roles"
);

/** POST /jsm/ops/api/{cloudId}/v1/roles */
export const opsCreateCustomRole = contractOf(
  "jira-service-management::ops::create-custom-role"
);

/** GET /jsm/ops/api/{cloudId}/v1/users/contacts */
export const opsList = contractOf("jira-service-management::ops::list");

/** POST /jsm/ops/api/{cloudId}/v1/users/contacts */
export const opsContactsCreate = contractOf(
  "jira-service-management::ops::contacts-create"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/users/contacts/{id}/activate */
export const opsActivate = contractOf("jira-service-management::ops::activate");

/** PATCH /jsm/ops/api/{cloudId}/v1/users/contacts/{id}/deactivate */
export const opsDeactivate = contractOf(
  "jira-service-management::ops::deactivate"
);

/** GET /jsm/ops/api/{cloudId}/v1/users/contacts/{id} */
export const opsGet = contractOf("jira-service-management::ops::get");

/** PATCH /jsm/ops/api/{cloudId}/v1/users/contacts/{id} */
export const opsUpdate1 = contractOf("jira-service-management::ops::update-1");

/** DELETE /jsm/ops/api/{cloudId}/v1/users/contacts/{id} */
export const opsDelete1 = contractOf("jira-service-management::ops::delete-1");

/** GET /jsm/ops/api/{cloudId}/v1/integrations */
export const opsIntegrationsList = contractOf(
  "jira-service-management::ops::integrations-list"
);

/** POST /jsm/ops/api/{cloudId}/v1/integrations */
export const opsIntegrationsCreate = contractOf(
  "jira-service-management::ops::integrations-create"
);

/** GET /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions */
export const opsList1 = contractOf("jira-service-management::ops::list-1");

/** POST /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions */
export const opsCreate1 = contractOf("jira-service-management::ops::create-1");

/** GET /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/outgoing/alert-filter/main */
export const opsIntegrationOutgoingFiltersGet = contractOf(
  "jira-service-management::ops::integration-outgoing-filters-get"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/outgoing/alert-filter/main */
export const opsIntegrationOutgoingFiltersUpdate = contractOf(
  "jira-service-management::ops::integration-outgoing-filters-update"
);

/** GET /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions/{id} */
export const opsGet1 = contractOf("jira-service-management::ops::get-1");

/** PATCH /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions/{id} */
export const opsIntegrationActionsUpdate1 = contractOf(
  "jira-service-management::ops::integration-actions-update-1"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions/{id} */
export const opsIntegrationActionsDelete = contractOf(
  "jira-service-management::ops::integration-actions-delete"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/integrations/{integrationId}/actions/{id}/order */
export const opsReorder = contractOf("jira-service-management::ops::reorder");

/** GET /jsm/ops/api/{cloudId}/v1/integrations/{id} */
export const opsGet2 = contractOf("jira-service-management::ops::get-2");

/** PATCH /jsm/ops/api/{cloudId}/v1/integrations/{id} */
export const opsUpdate2 = contractOf("jira-service-management::ops::update-2");

/** DELETE /jsm/ops/api/{cloudId}/v1/integrations/{id} */
export const opsIntegrationsDelete1 = contractOf(
  "jira-service-management::ops::integrations-delete-1"
);

/** GET /jsm/ops/api/{cloudId}/v1/forwarding-rules */
export const opsListForwardings = contractOf(
  "jira-service-management::ops::list-forwardings"
);

/** POST /jsm/ops/api/{cloudId}/v1/forwarding-rules */
export const opsCreateForwarding = contractOf(
  "jira-service-management::ops::create-forwarding"
);

/** GET /jsm/ops/api/{cloudId}/v1/forwarding-rules/{id} */
export const opsGetForwarding = contractOf(
  "jira-service-management::ops::get-forwarding"
);

/** PUT /jsm/ops/api/{cloudId}/v1/forwarding-rules/{id} */
export const opsUpdateForwarding = contractOf(
  "jira-service-management::ops::update-forwarding"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/forwarding-rules/{id} */
export const opsDeleteForwarding = contractOf(
  "jira-service-management::ops::delete-forwarding"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats */
export const opsListHeartbeats = contractOf(
  "jira-service-management::ops::list-heartbeats"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats */
export const opsCreateHeartbeat = contractOf(
  "jira-service-management::ops::create-heartbeat"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats */
export const opsUpdateHeartbeat = contractOf(
  "jira-service-management::ops::update-heartbeat"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats */
export const opsDeleteHeartbeat = contractOf(
  "jira-service-management::ops::delete-heartbeat"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats/ping */
export const opsPingHeartbeat = contractOf(
  "jira-service-management::ops::ping-heartbeat"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats/ping */
export const opsPingHeartbeatWithPost = contractOf(
  "jira-service-management::ops::ping-heartbeat-with-post"
);

/** PUT /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats/ping */
export const opsPingHeartbeatWithPut = contractOf(
  "jira-service-management::ops::ping-heartbeat-with-put"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/heartbeats/ping */
export const opsPingHeartbeatWithPatch = contractOf(
  "jira-service-management::ops::ping-heartbeat-with-patch"
);

/** GET /jsm/ops/api/{cloudId}/v1/notification-rules */
export const opsListNotificationRule = contractOf(
  "jira-service-management::ops::list-notification-rule"
);

/** POST /jsm/ops/api/{cloudId}/v1/notification-rules */
export const opsCreateNotificationRule = contractOf(
  "jira-service-management::ops::create-notification-rule"
);

/** GET /jsm/ops/api/{cloudId}/v1/notification-rules/{id} */
export const opsGetNotificationRule = contractOf(
  "jira-service-management::ops::get-notification-rule"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/notification-rules/{id} */
export const opsUpdateNotificationRule = contractOf(
  "jira-service-management::ops::update-notification-rule"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/notification-rules/{id} */
export const opsDeleteNotificationRule = contractOf(
  "jira-service-management::ops::delete-notification-rule"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules */
export const opsListRoutingRules = contractOf(
  "jira-service-management::ops::list-routing-rules"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules */
export const opsCreateRoutingRule = contractOf(
  "jira-service-management::ops::create-routing-rule"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules/{id} */
export const opsGetRoutingRule = contractOf(
  "jira-service-management::ops::get-routing-rule"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules/{id} */
export const opsUpdateRoutingRule = contractOf(
  "jira-service-management::ops::update-routing-rule"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules/{id} */
export const opsDeleteRoutingRule = contractOf(
  "jira-service-management::ops::delete-routing-rule"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/teams/{teamId}/routing-rules/{id}/change-order */
export const opsChangeRoutingRuleOrder = contractOf(
  "jira-service-management::ops::change-routing-rule-order"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/requests/{id} */
export const opsGetRequestStatus = contractOf(
  "jira-service-management::ops::get-request-status"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts */
export const opsListAlerts = contractOf(
  "jira-service-management::ops::list-alerts"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts */
export const opsCreateAlert = contractOf(
  "jira-service-management::ops::create-alert"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{id} */
export const opsGetAlertWithId = contractOf(
  "jira-service-management::ops::get-alert-with-id"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{id} */
export const opsDeleteAlert = contractOf(
  "jira-service-management::ops::delete-alert"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/alias */
export const opsGetAlertWithAlias = contractOf(
  "jira-service-management::ops::get-alert-with-alias"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/acknowledge */
export const opsAckAlert = contractOf(
  "jira-service-management::ops::ack-alert"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/assign */
export const opsAssignAlert = contractOf(
  "jira-service-management::ops::assign-alert"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/responders */
export const opsAddResponder = contractOf(
  "jira-service-management::ops::add-responder"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/extra-properties */
export const opsAddExtraPropertyToAlert = contractOf(
  "jira-service-management::ops::add-extra-property-to-alert"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{id}/extra-properties */
export const opsDeleteExtraPropertyFromAlert = contractOf(
  "jira-service-management::ops::delete-extra-property-from-alert"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/tags */
export const opsAddTags = contractOf("jira-service-management::ops::add-tags");

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{id}/tags */
export const opsDeleteTags = contractOf(
  "jira-service-management::ops::delete-tags"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/services (experimental) */
export const opsAddServices = contractOf(
  "jira-service-management::ops::add-services"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{id}/services (experimental) */
export const opsRemoveServices = contractOf(
  "jira-service-management::ops::remove-services"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/close */
export const opsCloseAlert = contractOf(
  "jira-service-management::ops::close-alert"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/escalate */
export const opsEscalateAlert = contractOf(
  "jira-service-management::ops::escalate-alert"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/action */
export const opsExecuteAlertAction = contractOf(
  "jira-service-management::ops::execute-alert-action"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/snooze */
export const opsSnoozeAlert = contractOf(
  "jira-service-management::ops::snooze-alert"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/unacknowledge */
export const opsUnackAlert = contractOf(
  "jira-service-management::ops::unack-alert"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{id}/notes */
export const opsGetAlertNotes = contractOf(
  "jira-service-management::ops::get-alert-notes"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{id}/notes */
export const opsAddAlertNote = contractOf(
  "jira-service-management::ops::add-alert-note"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/notes/{id} */
export const opsUpdateAlertNote = contractOf(
  "jira-service-management::ops::update-alert-note"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/notes/{id} */
export const opsDeleteAlertNote = contractOf(
  "jira-service-management::ops::delete-alert-note"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/alerts/{id}/priority */
export const opsUpdateAlertPriority = contractOf(
  "jira-service-management::ops::update-alert-priority"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/alerts/{id}/message */
export const opsUpdateAlertMessage = contractOf(
  "jira-service-management::ops::update-alert-message"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/alerts/{id}/description */
export const opsUpdateAlertDescription = contractOf(
  "jira-service-management::ops::update-alert-description"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{id}/logs */
export const opsGetAlertLogs = contractOf(
  "jira-service-management::ops::get-alert-logs"
);

/** GET /jsm/ops/api/{cloudId}/v1/syncs */
export const opsSyncsList = contractOf(
  "jira-service-management::ops::syncs-list"
);

/** POST /jsm/ops/api/{cloudId}/v1/syncs */
export const opsCreateSync = contractOf(
  "jira-service-management::ops::create-sync"
);

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{id} */
export const opsGetSync = contractOf("jira-service-management::ops::get-sync");

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{id} */
export const opsUpdateSync = contractOf(
  "jira-service-management::ops::update-sync"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/syncs/{id} */
export const opsDeleteSync = contractOf(
  "jira-service-management::ops::delete-sync"
);

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions */
export const opsSyncActionsList1 = contractOf(
  "jira-service-management::ops::sync-actions-list-1"
);

/** POST /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions */
export const opsSyncActionsCreate = contractOf(
  "jira-service-management::ops::sync-actions-create"
);

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions/{id} */
export const opsSyncActionsGet = contractOf(
  "jira-service-management::ops::sync-actions-get"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions/{id} */
export const opsSyncActionsUpdate = contractOf(
  "jira-service-management::ops::sync-actions-update"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions/{id} */
export const opsSyncActionsDelete = contractOf(
  "jira-service-management::ops::sync-actions-delete"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/actions/{id}/order */
export const opsSyncActionsReorder = contractOf(
  "jira-service-management::ops::sync-actions-reorder"
);

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups */
export const opsList2 = contractOf("jira-service-management::ops::list-2");

/** POST /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups */
export const opsSyncActionGroupsCreate1 = contractOf(
  "jira-service-management::ops::sync-action-groups-create-1"
);

/** GET /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups/{id} */
export const opsSyncActionGroupsGet1 = contractOf(
  "jira-service-management::ops::sync-action-groups-get-1"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups/{id} */
export const opsSyncActionGroupsUpdate1 = contractOf(
  "jira-service-management::ops::sync-action-groups-update-1"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups/{id} */
export const opsSyncActionGroupsDelete1 = contractOf(
  "jira-service-management::ops::sync-action-groups-delete-1"
);

/** PATCH /jsm/ops/api/{cloudId}/v1/syncs/{syncId}/action-groups/{id}/order */
export const opsReorder1 = contractOf(
  "jira-service-management::ops::reorder-1"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/policies */
export const opsListGlobalPolicies = contractOf(
  "jira-service-management::ops::list-global-policies"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/policies */
export const opsCreateGlobalPolicy = contractOf(
  "jira-service-management::ops::create-global-policy"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId} */
export const opsGetGlobalPolicies = contractOf(
  "jira-service-management::ops::get-global-policies"
);

/** PUT /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId} */
export const opsPutGlobalPolicies = contractOf(
  "jira-service-management::ops::put-global-policies"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId} */
export const opsDeleteGlobalPolicies = contractOf(
  "jira-service-management::ops::delete-global-policies"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId}/change-order */
export const opsPoliciesCreateGlobalPolicy = contractOf(
  "jira-service-management::ops::policies-create-global-policy"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId}/enable */
export const opsEnableGlobalPolicy = contractOf(
  "jira-service-management::ops::enable-global-policy"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/policies/{policyId}/disable */
export const opsDisableGlobalPolicy = contractOf(
  "jira-service-management::ops::disable-global-policy"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies */
export const opsListTeamPolicies = contractOf(
  "jira-service-management::ops::list-team-policies"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies */
export const opsPutTeamPolicies = contractOf(
  "jira-service-management::ops::put-team-policies"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId} */
export const opsGetTeamPolicies = contractOf(
  "jira-service-management::ops::get-team-policies"
);

/** PUT /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId} */
export const opsTeamPoliciesPutTeamPolicies = contractOf(
  "jira-service-management::ops::team-policies-put-team-policies"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId} */
export const opsTeamPoliciesDeleteGlobalPolicies = contractOf(
  "jira-service-management::ops::team-policies-delete-global-policies"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId}/change-order */
export const opsTeamPoliciesCreateGlobalPolicy = contractOf(
  "jira-service-management::ops::team-policies-create-global-policy"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId}/enable */
export const opsTeamPoliciesEnableGlobalPolicy = contractOf(
  "jira-service-management::ops::team-policies-enable-global-policy"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/policies/{policyId}/disable */
export const opsTeamPoliciesDisableGlobalPolicy = contractOf(
  "jira-service-management::ops::team-policies-disable-global-policy"
);

/** POST /jsm/ops/api/{cloudId}/v1/teams/{teamId}/enable-ops */
export const opsEnableOperations = contractOf(
  "jira-service-management::ops::enable-operations"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams/{teamId}/requests/{requestId} */
export const opsGetTeamRequestStatus = contractOf(
  "jira-service-management::ops::get-team-request-status"
);

/** GET /jsm/ops/api/{cloudId}/v1/teams */
export const opsGetTeams = contractOf(
  "jira-service-management::ops::get-teams"
);

/** GET /jsm/ops/api/{cloudId}/v1/jec/channels (experimental) */
export const opsListJecChannel = contractOf(
  "jira-service-management::ops::list-jec-channel"
);

/** POST /jsm/ops/api/{cloudId}/v1/jec/channels (experimental) */
export const opsCreateJecChannel = contractOf(
  "jira-service-management::ops::create-jec-channel"
);

/** GET /jsm/ops/api/{cloudId}/v1/jec/channels/{id} (experimental) */
export const opsGetJecChannel = contractOf(
  "jira-service-management::ops::get-jec-channel"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/jec/channels/{id} (experimental) */
export const opsDeleteJecChannel = contractOf(
  "jira-service-management::ops::delete-jec-channel"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/attachments */
export const opsGetAttachments = contractOf(
  "jira-service-management::ops::get-attachments"
);

/** POST /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/attachments */
export const opsAddAttachment = contractOf(
  "jira-service-management::ops::add-attachment"
);

/** GET /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/attachments/{id} */
export const opsGetAttachment = contractOf(
  "jira-service-management::ops::get-attachment"
);

/** DELETE /jsm/ops/api/{cloudId}/v1/alerts/{alertId}/attachments/{id} */
export const opsDeleteAttachment = contractOf(
  "jira-service-management::ops::delete-attachment"
);

/** POST /jsm/ops/api/{cloudId}/v1/jec/action (experimental) */
export const opsSendJecAction = contractOf(
  "jira-service-management::ops::send-jec-action"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId} (experimental) */
export const opsGetStakeholderCommsPage = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/update (experimental) */
export const opsUpdateStakeholderCommsPage = contractOf(
  "jira-service-management::ops::update-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/soft_delete (experimental) */
export const opsSoftDeleteStakeholderCommsPage = contractOf(
  "jira-service-management::ops::soft-delete-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages (experimental) */
export const opsCreateStakeholderCommsPage = contractOf(
  "jira-service-management::ops::create-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/permanent_delete (experimental) */
export const opsPermanentDeleteStakeholderCommsPage = contractOf(
  "jira-service-management::ops::permanent-delete-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/delete (experimental) */
export const opsDeleteStakeholderCommsPage = contractOf(
  "jira-service-management::ops::delete-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/delete_permanently (experimental) */
export const opsDeleteStakeholderCommsPagePermanentlyAlias = contractOf(
  "jira-service-management::ops::delete-stakeholder-comms-page-permanently-alias"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/recover (experimental) */
export const opsRecoverStakeholderCommsPage = contractOf(
  "jira-service-management::ops::recover-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/recover_deleted (experimental) */
export const opsRecoverDeletedStakeholderCommsPage = contractOf(
  "jira-service-management::ops::recover-deleted-stakeholder-comms-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/unpublish (experimental) */
export const opsUnpublishStakeholderCommsPage = contractOf(
  "jira-service-management::ops::unpublish-stakeholder-comms-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/summary (experimental) */
export const opsGetStakeholderCommsPageSummaryDetails = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-page-summary-details"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/uptime_percentage (experimental) */
export const opsGetStakeholderCommsPageUptimePercentage = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-page-uptime-percentage"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/by_name/{name} (experimental) */
export const opsGetStakeholderCommsPageByName = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-page-by-name"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/validate/name/{name} (experimental) */
export const opsValidateStakeholderCommsPageName = contractOf(
  "jira-service-management::ops::validate-stakeholder-comms-page-name"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/subdomain/suggest/{pageName} (experimental) */
export const opsSuggestStakeholderCommsSubdomain = contractOf(
  "jira-service-management::ops::suggest-stakeholder-comms-subdomain"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/subdomain/validate/{subdomain} (experimental) */
export const opsValidateStakeholderCommsSubdomain = contractOf(
  "jira-service-management::ops::validate-stakeholder-comms-subdomain"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/summary (experimental) */
export const opsGetStakeholderCommsPagesSummaryByCloudId = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-pages-summary-by-cloud-id"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/summary/v2 (experimental) */
export const opsGetStakeholderCommsPagesSummaryByCloudIdV2 = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-pages-summary-by-cloud-id-v2"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft (experimental) */
export const opsCreateStakeholderCommsDraftPage = contractOf(
  "jira-service-management::ops::create-stakeholder-comms-draft-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/{pageId} (experimental) */
export const opsGetStakeholderCommsDraftPage = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-draft-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/{draftPageId}/update (experimental) */
export const opsUpdateStakeholderCommsDraftPage = contractOf(
  "jira-service-management::ops::update-stakeholder-comms-draft-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/{draftPageId}/delete (experimental) */
export const opsDeleteStakeholderCommsDraftPage = contractOf(
  "jira-service-management::ops::delete-stakeholder-comms-draft-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/by_name/{name} (experimental) */
export const opsGetStakeholderCommsDraftPageByName = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-draft-page-by-name"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/draft/{draftPageId}/publish (experimental) */
export const opsPublishStakeholderCommsDraftPage = contractOf(
  "jira-service-management::ops::publish-stakeholder-comms-draft-page"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/components/batch_process (experimental) */
export const opsBatchProcessStakeholderCommsComponents = contractOf(
  "jira-service-management::ops::batch-process-stakeholder-comms-components"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/components/draft (experimental) */
export const opsListStakeholderCommsDraftComponentsForPage = contractOf(
  "jira-service-management::ops::list-stakeholder-comms-draft-components-for-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/components/uptime (experimental) */
export const opsGetStakeholderCommsComponentsUptimeForPage = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-components-uptime-for-page"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/components/draft/v2 (experimental) */
export const opsListStakeholderCommsDraftComponentsForPageV2 = contractOf(
  "jira-service-management::ops::list-stakeholder-comms-draft-components-for-page-v2"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/pages/{pageId}/components/uptime/v2 (experimental) */
export const opsGetStakeholderCommsComponentsUptimeForPageV2 = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-components-uptime-for-page-v2"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/components/{componentId}/uptime (experimental) */
export const opsGetStakeholderCommsComponentWithUptime = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-component-with-uptime"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/components/{componentId}/uptime_percentage (experimental) */
export const opsGetStakeholderCommsNestedComponentWithUptimePercentage =
  contractOf(
    "jira-service-management::ops::get-stakeholder-comms-nested-component-with-uptime-percentage"
  );

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/list (experimental) */
export const opsListStakeholderCommsIncidents = contractOf(
  "jira-service-management::ops::list-stakeholder-comms-incidents"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents (experimental) */
export const opsCreateStakeholderCommsIncident = contractOf(
  "jira-service-management::ops::create-stakeholder-comms-incident"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/update (experimental) */
export const opsUpdateStakeholderCommsIncident = contractOf(
  "jira-service-management::ops::update-stakeholder-comms-incident"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/templates/list (experimental) */
export const opsListStakeholderCommsIncidentTemplates = contractOf(
  "jira-service-management::ops::list-stakeholder-comms-incident-templates"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/templates/{incidentTemplateId} (experimental) */
export const opsGetStakeholderCommsIncidentTemplate = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-incident-template"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/get (experimental) */
export const opsGetStakeholderCommsIncidentByIdentifier = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-incident-by-identifier"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/incidents/list/v2 (experimental) */
export const opsListStakeholderCommsIncidentsV2 = contractOf(
  "jira-service-management::ops::list-stakeholder-comms-incidents-v2"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/list (experimental) */
export const opsListStakeholderCommsStakeholders = contractOf(
  "jira-service-management::ops::list-stakeholder-comms-stakeholders"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders (experimental) */
export const opsCreateStakeholderCommsStakeholder = contractOf(
  "jira-service-management::ops::create-stakeholder-comms-stakeholder"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/update (experimental) */
export const opsUpdateStakeholderCommsStakeholder = contractOf(
  "jira-service-management::ops::update-stakeholder-comms-stakeholder"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/{stakeholderId}/delete (experimental) */
export const opsDeleteStakeholderCommsStakeholder = contractOf(
  "jira-service-management::ops::delete-stakeholder-comms-stakeholder"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/bulk (experimental) */
export const opsBulkCreateStakeholderCommsStakeholders = contractOf(
  "jira-service-management::ops::bulk-create-stakeholder-comms-stakeholders"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/bulk_delete (experimental) */
export const opsBulkDeleteStakeholderCommsStakeholders = contractOf(
  "jira-service-management::ops::bulk-delete-stakeholder-comms-stakeholders"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/resend_invite (experimental) */
export const opsResendStakeholderCommsStakeholderInvite = contractOf(
  "jira-service-management::ops::resend-stakeholder-comms-stakeholder-invite"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/get (experimental) */
export const opsGetStakeholderCommsStakeholderByIdentifier = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-stakeholder-by-identifier"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/by_ari (experimental) */
export const opsGetStakeholderCommsStakeholdersByAri = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-stakeholders-by-ari"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/by_assignment/v2 (experimental) */
export const opsGetStakeholderCommsStakeholdersByAssignmentV2 = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-stakeholders-by-assignment-v2"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/flattened_list (experimental) */
export const opsGetStakeholderCommsFlattenedStakeholdersList = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-flattened-stakeholders-list"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/from_similar_incidents/{incidentKey} (experimental) */
export const opsGetStakeholderCommsStakeholdersFromSimilarIncidents =
  contractOf(
    "jira-service-management::ops::get-stakeholder-comms-stakeholders-from-similar-incidents"
  );

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholders/assignments/remove (experimental) */
export const opsRemoveStakeholderCommsStakeholderAssignment = contractOf(
  "jira-service-management::ops::remove-stakeholder-comms-stakeholder-assignment"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/list (experimental) */
export const opsListStakeholderCommsSubscribers = contractOf(
  "jira-service-management::ops::list-stakeholder-comms-subscribers"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers (experimental) */
export const opsCreateStakeholderCommsSubscriber = contractOf(
  "jira-service-management::ops::create-stakeholder-comms-subscriber"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/unsubscribe (experimental) */
export const opsUnsubscribeStakeholderCommsSubscriber = contractOf(
  "jira-service-management::ops::unsubscribe-stakeholder-comms-subscriber"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/validate_token (experimental) */
export const opsValidateStakeholderCommsSubscriberToken = contractOf(
  "jira-service-management::ops::validate-stakeholder-comms-subscriber-token"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/total_in_cloud (experimental) */
export const opsGetStakeholderCommsSubscribersTotalInCloud = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-subscribers-total-in-cloud"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/stats (experimental) */
export const opsGetStakeholderCommsSubscriptionStats = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-subscription-stats"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups (experimental) */
export const opsCreateStakeholderCommsGroup = contractOf(
  "jira-service-management::ops::create-stakeholder-comms-group"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId} (experimental) */
export const opsGetStakeholderCommsGroup = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-group"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/update (experimental) */
export const opsUpdateStakeholderCommsGroup = contractOf(
  "jira-service-management::ops::update-stakeholder-comms-group"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/delete (experimental) */
export const opsDeleteStakeholderCommsGroup = contractOf(
  "jira-service-management::ops::delete-stakeholder-comms-group"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/members (experimental) */
export const opsAddStakeholderCommsGroupMembers = contractOf(
  "jira-service-management::ops::add-stakeholder-comms-group-members"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/members/remove (experimental) */
export const opsRemoveStakeholderCommsGroupMembers = contractOf(
  "jira-service-management::ops::remove-stakeholder-comms-group-members"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/by_membership/{id} (experimental) */
export const opsGetStakeholderCommsGroupsByMembership = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-groups-by-membership"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{id}/with_memberships (experimental) */
export const opsGetStakeholderCommsGroupWithMemberships = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-group-with-memberships"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/with_memberships (experimental) */
export const opsGetStakeholderCommsGroupsWithMemberships = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-groups-with-memberships"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/with_stakeholders (experimental) */
export const opsGetStakeholderCommsGroupsWithStakeholders = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-groups-with-stakeholders"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/by_name/{name} (experimental) */
export const opsGetStakeholderCommsGroupsByName = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-groups-by-name"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/{groupId}/memberships (experimental) */
export const opsGetStakeholderCommsStakeholderGroupMemberships = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-stakeholder-group-memberships"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/validate/name/{name} (experimental) */
export const opsValidateStakeholderCommsGroupName = contractOf(
  "jira-service-management::ops::validate-stakeholder-comms-group-name"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/stakeholder_groups/bulk_delete (experimental) */
export const opsBulkDeleteStakeholderCommsGroups = contractOf(
  "jira-service-management::ops::bulk-delete-stakeholder-comms-groups"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/list/connection (experimental) */
export const opsListStakeholderCommsSubscribersConnection = contractOf(
  "jira-service-management::ops::list-stakeholder-comms-subscribers-connection"
);

/** POST /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/subscribers/delete (experimental) */
export const opsDeleteStakeholderCommsSubscribers = contractOf(
  "jira-service-management::ops::delete-stakeholder-comms-subscribers"
);

/** GET /jsm/ops/stakeholder-comms/cloudId/{cloudId}/api/assignments/by_stakeholder/v2 (experimental) */
export const opsGetStakeholderCommsAssignmentsByStakeholderV2 = contractOf(
  "jira-service-management::ops::get-stakeholder-comms-assignments-by-stakeholder-v2"
);

export const describeApiAddCustomers = lineOf(
  "jira-service-management::api::add-customers::describe"
);
export const describeApiAddOrganization = lineOf(
  "jira-service-management::api::add-organization::describe"
);
export const describeApiAddRequestParticipants = lineOf(
  "jira-service-management::api::add-request-participants::describe"
);
export const describeApiAddUsersToOrganization = lineOf(
  "jira-service-management::api::add-users-to-organization::describe"
);
export const describeApiAnswerApproval = lineOf(
  "jira-service-management::api::answer-approval::describe"
);
export const describeApiCreateCustomer = lineOf(
  "jira-service-management::api::create-customer::describe"
);
export const describeApiCreateCustomerRequest = lineOf(
  "jira-service-management::api::create-customer-request::describe"
);
export const describeApiCreateOrganization = lineOf(
  "jira-service-management::api::create-organization::describe"
);
export const describeApiCreateRequestComment = lineOf(
  "jira-service-management::api::create-request-comment::describe"
);
export const describeApiCreateRequestType = lineOf(
  "jira-service-management::api::create-request-type::describe"
);
export const describeApiDeleteFeedback = lineOf(
  "jira-service-management::api::delete-feedback::describe"
);
export const describeApiDeleteOrganization = lineOf(
  "jira-service-management::api::delete-organization::describe"
);
export const describeApiDeleteRequestType = lineOf(
  "jira-service-management::api::delete-request-type::describe"
);
export const describeApiInviteCustomer = lineOf(
  "jira-service-management::api::invite-customer::describe"
);
export const describeApiPerformCustomerTransition = lineOf(
  "jira-service-management::api::perform-customer-transition::describe"
);
export const describeApiPostFeedback = lineOf(
  "jira-service-management::api::post-feedback::describe"
);
export const describeApiRemoveCustomers = lineOf(
  "jira-service-management::api::remove-customers::describe"
);
export const describeApiRemoveOrganization = lineOf(
  "jira-service-management::api::remove-organization::describe"
);
export const describeApiRemoveRequestParticipants = lineOf(
  "jira-service-management::api::remove-request-participants::describe"
);
export const describeApiRemoveUsersFromOrganization = lineOf(
  "jira-service-management::api::remove-users-from-organization::describe"
);
export const describeApiRevokePortalOnlyAccessForUser = lineOf(
  "jira-service-management::api::revoke-portal-only-access-for-user::describe"
);
export const describeAssetsCancelImport = lineOf(
  "jira-service-management::assets::cancel-import::describe"
);
export const describeAssetsDeleteImportSchedule = lineOf(
  "jira-service-management::assets::delete-import-schedule::describe"
);
export const describeAssetsObjectCreate = lineOf(
  "jira-service-management::assets::object-create::describe"
);
export const describeAssetsObjectDelete = lineOf(
  "jira-service-management::assets::object-delete::describe"
);
export const describeAssetsObjectTypeChangePosition = lineOf(
  "jira-service-management::assets::object-type-change-position::describe"
);
export const describeAssetsObjectTypeCreate = lineOf(
  "jira-service-management::assets::object-type-create::describe"
);
export const describeAssetsObjectTypeUpdate = lineOf(
  "jira-service-management::assets::object-type-update::describe"
);
export const describeAssetsObjectUpdate = lineOf(
  "jira-service-management::assets::object-update::describe"
);
export const describeAssetsReferenceTypeCreate = lineOf(
  "jira-service-management::assets::reference-type-create::describe"
);
export const describeAssetsSchemaCreate = lineOf(
  "jira-service-management::assets::schema-create::describe"
);
export const describeAssetsSchemaUpdate = lineOf(
  "jira-service-management::assets::schema-update::describe"
);
export const describeAssetsStatusCreate = lineOf(
  "jira-service-management::assets::status-create::describe"
);
export const describeAssetsStatusUpdate = lineOf(
  "jira-service-management::assets::status-update::describe"
);
export const describeOpsAckAlert = lineOf(
  "jira-service-management::ops::ack-alert::describe"
);
export const describeOpsActivate = lineOf(
  "jira-service-management::ops::activate::describe"
);
export const describeOpsAddAlertNote = lineOf(
  "jira-service-management::ops::add-alert-note::describe"
);
export const describeOpsAddAttachment = lineOf(
  "jira-service-management::ops::add-attachment::describe"
);
export const describeOpsAddExtraPropertyToAlert = lineOf(
  "jira-service-management::ops::add-extra-property-to-alert::describe"
);
export const describeOpsAddResponder = lineOf(
  "jira-service-management::ops::add-responder::describe"
);
export const describeOpsAddTags = lineOf(
  "jira-service-management::ops::add-tags::describe"
);
export const describeOpsAssignAlert = lineOf(
  "jira-service-management::ops::assign-alert::describe"
);
export const describeOpsAssignCustomRole = lineOf(
  "jira-service-management::ops::assign-custom-role::describe"
);
export const describeOpsCancelGlobalMaintenance = lineOf(
  "jira-service-management::ops::cancel-global-maintenance::describe"
);
export const describeOpsCancelTeamMaintenance = lineOf(
  "jira-service-management::ops::cancel-team-maintenance::describe"
);
export const describeOpsChangeRoutingRuleOrder = lineOf(
  "jira-service-management::ops::change-routing-rule-order::describe"
);
export const describeOpsCloseAlert = lineOf(
  "jira-service-management::ops::close-alert::describe"
);
export const describeOpsContactsCreate = lineOf(
  "jira-service-management::ops::contacts-create::describe"
);
export const describeOpsCreateAlert = lineOf(
  "jira-service-management::ops::create-alert::describe"
);
export const describeOpsCreateEscalation = lineOf(
  "jira-service-management::ops::create-escalation::describe"
);
export const describeOpsCreateForwarding = lineOf(
  "jira-service-management::ops::create-forwarding::describe"
);
export const describeOpsCreateGlobalEscalation = lineOf(
  "jira-service-management::ops::create-global-escalation::describe"
);
export const describeOpsCreateGlobalMaintenance = lineOf(
  "jira-service-management::ops::create-global-maintenance::describe"
);
export const describeOpsCreateHeartbeat = lineOf(
  "jira-service-management::ops::create-heartbeat::describe"
);
export const describeOpsCreateNotificationRule = lineOf(
  "jira-service-management::ops::create-notification-rule::describe"
);
export const describeOpsCreateNotificationRuleStep = lineOf(
  "jira-service-management::ops::create-notification-rule-step::describe"
);
export const describeOpsCreateOverride = lineOf(
  "jira-service-management::ops::create-override::describe"
);
export const describeOpsCreateRotation = lineOf(
  "jira-service-management::ops::create-rotation::describe"
);
export const describeOpsCreateRoutingRule = lineOf(
  "jira-service-management::ops::create-routing-rule::describe"
);
export const describeOpsCreateSchedule = lineOf(
  "jira-service-management::ops::create-schedule::describe"
);
export const describeOpsCreateTeamMaintenance = lineOf(
  "jira-service-management::ops::create-team-maintenance::describe"
);
export const describeOpsDeactivate = lineOf(
  "jira-service-management::ops::deactivate::describe"
);
export const describeOpsDeleteGlobalMaintenance = lineOf(
  "jira-service-management::ops::delete-global-maintenance::describe"
);
export const describeOpsDeleteGlobalPolicies = lineOf(
  "jira-service-management::ops::delete-global-policies::describe"
);
export const describeOpsDisableGlobalPolicy = lineOf(
  "jira-service-management::ops::disable-global-policy::describe"
);
export const describeOpsEnableGlobalPolicy = lineOf(
  "jira-service-management::ops::enable-global-policy::describe"
);
export const describeOpsEnableOperations = lineOf(
  "jira-service-management::ops::enable-operations::describe"
);
export const describeOpsEscalateAlert = lineOf(
  "jira-service-management::ops::escalate-alert::describe"
);
export const describeOpsExecuteAlertAction = lineOf(
  "jira-service-management::ops::execute-alert-action::describe"
);
export const describeOpsIntegrationOutgoingFiltersUpdate = lineOf(
  "jira-service-management::ops::integration-outgoing-filters-update::describe"
);
export const describeOpsPingHeartbeat = lineOf(
  "jira-service-management::ops::ping-heartbeat::describe"
);
export const describeOpsPingHeartbeatWithPatch = lineOf(
  "jira-service-management::ops::ping-heartbeat-with-patch::describe"
);
export const describeOpsPingHeartbeatWithPost = lineOf(
  "jira-service-management::ops::ping-heartbeat-with-post::describe"
);
export const describeOpsPingHeartbeatWithPut = lineOf(
  "jira-service-management::ops::ping-heartbeat-with-put::describe"
);
export const describeOpsPoliciesCreateGlobalPolicy = lineOf(
  "jira-service-management::ops::policies-create-global-policy::describe"
);
export const describeOpsReorder = lineOf(
  "jira-service-management::ops::reorder::describe"
);
export const describeOpsReorder1 = lineOf(
  "jira-service-management::ops::reorder-1::describe"
);
export const describeOpsSnoozeAlert = lineOf(
  "jira-service-management::ops::snooze-alert::describe"
);
export const describeOpsSyncActionsReorder = lineOf(
  "jira-service-management::ops::sync-actions-reorder::describe"
);
export const describeOpsTeamPoliciesCreateGlobalPolicy = lineOf(
  "jira-service-management::ops::team-policies-create-global-policy::describe"
);
export const describeOpsTeamPoliciesDisableGlobalPolicy = lineOf(
  "jira-service-management::ops::team-policies-disable-global-policy::describe"
);
export const describeOpsTeamPoliciesEnableGlobalPolicy = lineOf(
  "jira-service-management::ops::team-policies-enable-global-policy::describe"
);
export const describeOpsUnackAlert = lineOf(
  "jira-service-management::ops::unack-alert::describe"
);
export const describeOpsUpdate1 = lineOf(
  "jira-service-management::ops::update-1::describe"
);
export const describeOpsUpdate2 = lineOf(
  "jira-service-management::ops::update-2::describe"
);
export const describeOpsUpdateAlertDescription = lineOf(
  "jira-service-management::ops::update-alert-description::describe"
);
export const describeOpsUpdateAlertMessage = lineOf(
  "jira-service-management::ops::update-alert-message::describe"
);
export const describeOpsUpdateAlertNote = lineOf(
  "jira-service-management::ops::update-alert-note::describe"
);
export const describeOpsUpdateAlertPriority = lineOf(
  "jira-service-management::ops::update-alert-priority::describe"
);
export const describeOpsUpdateEscalation = lineOf(
  "jira-service-management::ops::update-escalation::describe"
);
export const describeOpsUpdateForwarding = lineOf(
  "jira-service-management::ops::update-forwarding::describe"
);
export const describeOpsUpdateGlobalMaintenance = lineOf(
  "jira-service-management::ops::update-global-maintenance::describe"
);
export const describeOpsUpdateHeartbeat = lineOf(
  "jira-service-management::ops::update-heartbeat::describe"
);
export const describeOpsUpdateNotificationRule = lineOf(
  "jira-service-management::ops::update-notification-rule::describe"
);
export const describeOpsUpdateNotificationRuleStep = lineOf(
  "jira-service-management::ops::update-notification-rule-step::describe"
);
export const describeOpsUpdateOverride = lineOf(
  "jira-service-management::ops::update-override::describe"
);
export const describeOpsUpdateRotation = lineOf(
  "jira-service-management::ops::update-rotation::describe"
);
export const describeOpsUpdateRoutingRule = lineOf(
  "jira-service-management::ops::update-routing-rule::describe"
);
export const describeOpsUpdateSchedule = lineOf(
  "jira-service-management::ops::update-schedule::describe"
);
export const describeOpsUpdateSync = lineOf(
  "jira-service-management::ops::update-sync::describe"
);
export const describeOpsUpdateTeamMaintenance = lineOf(
  "jira-service-management::ops::update-team-maintenance::describe"
);
export const describeRefused = lineOf(
  "jira-service-management::refused::describe"
);
