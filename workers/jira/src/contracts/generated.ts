// Written by scripts/contracts.ts (pnpm --filter jira contracts); do not edit. One export per
// operation of Atlassian's Jira platform and Jira Software documents, named for its function:
// jira::api::get-issue is apiGetIssue. Then the functions that say what a call would do.
import { contractOf, lineOf } from "../api.ts";

export const apiStartBatch = contractOf("jira::api::start-batch");
export const apiStartUniform = contractOf("jira::api::start-uniform");
export const apiGetBanner = contractOf("jira::api::get-banner");
export const apiSetBanner = contractOf("jira::api::set-banner");
export const apiGetCustomFieldsConfigurations = contractOf(
  "jira::api::get-custom-fields-configurations"
);
export const apiGetCustomFieldConfiguration = contractOf(
  "jira::api::get-custom-field-configuration"
);
export const apiUpdateCustomFieldConfiguration = contractOf(
  "jira::api::update-custom-field-configuration"
);
export const apiGetApplicationProperty = contractOf(
  "jira::api::get-application-property"
);
export const apiGetAdvancedSettings = contractOf(
  "jira::api::get-advanced-settings"
);
export const apiSetApplicationProperty = contractOf(
  "jira::api::set-application-property"
);
export const apiGetAllApplicationRoles = contractOf(
  "jira::api::get-all-application-roles"
);
export const apiGetApplicationRole = contractOf(
  "jira::api::get-application-role"
);
export const apiGetAttachmentContent = contractOf(
  "jira::api::get-attachment-content"
);
export const apiGetAttachmentMeta = contractOf(
  "jira::api::get-attachment-meta"
);
export const apiGetAttachmentThumbnail = contractOf(
  "jira::api::get-attachment-thumbnail"
);
export const apiGetAttachment = contractOf("jira::api::get-attachment");
export const apiRemoveAttachment = contractOf("jira::api::remove-attachment");
export const apiExpandAttachmentForHumans = contractOf(
  "jira::api::expand-attachment-for-humans"
);
export const apiExpandAttachmentForMachines = contractOf(
  "jira::api::expand-attachment-for-machines"
);
export const apiGetAuditRecords = contractOf("jira::api::get-audit-records");
export const apiGetAllSystemAvatars = contractOf(
  "jira::api::get-all-system-avatars"
);
export const apiSubmitBulkDelete = contractOf("jira::api::submit-bulk-delete");
export const apiGetBulkEditableFields = contractOf(
  "jira::api::get-bulk-editable-fields"
);
export const apiSubmitBulkEdit = contractOf("jira::api::submit-bulk-edit");
export const apiSubmitBulkMove = contractOf("jira::api::submit-bulk-move");
export const apiGetAvailableTransitions = contractOf(
  "jira::api::get-available-transitions"
);
export const apiSubmitBulkTransition = contractOf(
  "jira::api::submit-bulk-transition"
);
export const apiSubmitBulkUnwatch = contractOf(
  "jira::api::submit-bulk-unwatch"
);
export const apiSubmitBulkWatch = contractOf("jira::api::submit-bulk-watch");
export const apiGetBulkOperationProgress = contractOf(
  "jira::api::get-bulk-operation-progress"
);
export const apiGetBulkChangelogs = contractOf(
  "jira::api::get-bulk-changelogs"
);
export const apiGetAllUserDataClassificationLevels = contractOf(
  "jira::api::get-all-user-data-classification-levels"
);
export const apiGetCommentsByIds = contractOf("jira::api::get-comments-by-ids");
export const apiGetCommentPropertyKeys = contractOf(
  "jira::api::get-comment-property-keys"
);
export const apiGetCommentProperty = contractOf(
  "jira::api::get-comment-property"
);
export const apiSetCommentProperty = contractOf(
  "jira::api::set-comment-property"
);
export const apiDeleteCommentProperty = contractOf(
  "jira::api::delete-comment-property"
);
export const apiFindComponentsForProjects = contractOf(
  "jira::api::find-components-for-projects"
);
export const apiCreateComponent = contractOf("jira::api::create-component");
export const apiGetComponent = contractOf("jira::api::get-component");
export const apiUpdateComponent = contractOf("jira::api::update-component");
export const apiDeleteComponent = contractOf("jira::api::delete-component");
export const apiGetComponentRelatedIssues = contractOf(
  "jira::api::get-component-related-issues"
);
export const apiGetFieldAssociationSchemes = contractOf(
  "jira::api::get-field-association-schemes"
);
export const apiCreateFieldAssociationScheme = contractOf(
  "jira::api::create-field-association-scheme"
);
export const apiUpdateFieldsAssociatedWithSchemes = contractOf(
  "jira::api::update-fields-associated-with-schemes"
);
export const apiRemoveFieldsAssociatedWithSchemes = contractOf(
  "jira::api::remove-fields-associated-with-schemes"
);
export const apiUpdateFieldAssociationSchemeItemParameters = contractOf(
  "jira::api::update-field-association-scheme-item-parameters"
);
export const apiRemoveFieldAssociationSchemeItemParameters = contractOf(
  "jira::api::remove-field-association-scheme-item-parameters"
);
export const apiGetProjectsWithFieldSchemes = contractOf(
  "jira::api::get-projects-with-field-schemes"
);
export const apiAssociateProjectsToFieldAssociationSchemes = contractOf(
  "jira::api::associate-projects-to-field-association-schemes"
);
export const apiGetFieldAssociationSchemeById = contractOf(
  "jira::api::get-field-association-scheme-by-id"
);
export const apiUpdateFieldAssociationScheme = contractOf(
  "jira::api::update-field-association-scheme"
);
export const apiDeleteFieldAssociationScheme = contractOf(
  "jira::api::delete-field-association-scheme"
);
export const apiCloneFieldAssociationScheme = contractOf(
  "jira::api::clone-field-association-scheme"
);
export const apiSearchFieldAssociationSchemeFields = contractOf(
  "jira::api::search-field-association-scheme-fields"
);
export const apiGetFieldAssociationSchemeItemParameters = contractOf(
  "jira::api::get-field-association-scheme-item-parameters"
);
export const apiSearchFieldAssociationSchemeProjects = contractOf(
  "jira::api::search-field-association-scheme-projects"
);
export const apiGetConfiguration = contractOf("jira::api::get-configuration");
export const apiGetSelectedTimeTrackingImplementation = contractOf(
  "jira::api::get-selected-time-tracking-implementation"
);
export const apiSelectTimeTrackingImplementation = contractOf(
  "jira::api::select-time-tracking-implementation"
);
export const apiGetAvailableTimeTrackingImplementations = contractOf(
  "jira::api::get-available-time-tracking-implementations"
);
export const apiGetSharedTimeTrackingConfiguration = contractOf(
  "jira::api::get-shared-time-tracking-configuration"
);
export const apiSetSharedTimeTrackingConfiguration = contractOf(
  "jira::api::set-shared-time-tracking-configuration"
);
export const apiGetCustomFieldOption = contractOf(
  "jira::api::get-custom-field-option"
);
export const apiGetAllDashboards = contractOf("jira::api::get-all-dashboards");
export const apiCreateDashboard = contractOf("jira::api::create-dashboard");
export const apiBulkEditDashboards = contractOf(
  "jira::api::bulk-edit-dashboards"
);
export const apiGetAllAvailableDashboardGadgets = contractOf(
  "jira::api::get-all-available-dashboard-gadgets"
);
export const apiGetDashboardsPaginated = contractOf(
  "jira::api::get-dashboards-paginated"
);
export const apiGetAllGadgets = contractOf("jira::api::get-all-gadgets");
export const apiAddGadget = contractOf("jira::api::add-gadget");
export const apiUpdateGadget = contractOf("jira::api::update-gadget");
export const apiRemoveGadget = contractOf("jira::api::remove-gadget");
export const apiGetDashboardItemPropertyKeys = contractOf(
  "jira::api::get-dashboard-item-property-keys"
);
export const apiGetDashboardItemProperty = contractOf(
  "jira::api::get-dashboard-item-property"
);
export const apiSetDashboardItemProperty = contractOf(
  "jira::api::set-dashboard-item-property"
);
export const apiDeleteDashboardItemProperty = contractOf(
  "jira::api::delete-dashboard-item-property"
);
export const apiGetDashboard = contractOf("jira::api::get-dashboard");
export const apiUpdateDashboard = contractOf("jira::api::update-dashboard");
export const apiDeleteDashboard = contractOf("jira::api::delete-dashboard");
export const apiCopyDashboard = contractOf("jira::api::copy-dashboard");
export const apiGetPolicy = contractOf("jira::api::get-policy");
export const apiGetPolicies = contractOf("jira::api::get-policies");
export const apiGetEvents = contractOf("jira::api::get-events");
export const apiAnalyseExpression = contractOf("jira::api::analyse-expression");
export const apiEvaluateJiraExpression = contractOf(
  "jira::api::evaluate-jira-expression"
);
export const apiEvaluateJsisJiraExpression = contractOf(
  "jira::api::evaluate-jsis-jira-expression"
);
export const apiGetFields = contractOf("jira::api::get-fields");
export const apiCreateCustomField = contractOf(
  "jira::api::create-custom-field"
);
export const apiCreateAssociations = contractOf(
  "jira::api::create-associations"
);
export const apiRemoveAssociations = contractOf(
  "jira::api::remove-associations"
);
export const apiGetFieldsPaginated = contractOf(
  "jira::api::get-fields-paginated"
);
export const apiGetTrashedFieldsPaginated = contractOf(
  "jira::api::get-trashed-fields-paginated"
);
export const apiUpdateCustomField = contractOf(
  "jira::api::update-custom-field"
);
export const apiGetFieldProjectAssociations = contractOf(
  "jira::api::get-field-project-associations"
);
export const apiGetContextsForField = contractOf(
  "jira::api::get-contexts-for-field"
);
export const apiCreateCustomFieldContext = contractOf(
  "jira::api::create-custom-field-context"
);
export const apiGetDefaultValues = contractOf("jira::api::get-default-values");
export const apiSetDefaultValues = contractOf("jira::api::set-default-values");
export const apiGetContextDefaultValues = contractOf(
  "jira::api::get-context-default-values"
);
export const apiSetContextDefaultValues = contractOf(
  "jira::api::set-context-default-values"
);
export const apiGetIssueTypeMappingsForContexts = contractOf(
  "jira::api::get-issue-type-mappings-for-contexts"
);
export const apiGetCustomFieldContextsForProjectsAndIssueTypes = contractOf(
  "jira::api::get-custom-field-contexts-for-projects-and-issue-types"
);
export const apiGetProjectContextMapping = contractOf(
  "jira::api::get-project-context-mapping"
);
export const apiUpdateCustomFieldContext = contractOf(
  "jira::api::update-custom-field-context"
);
export const apiDeleteCustomFieldContext = contractOf(
  "jira::api::delete-custom-field-context"
);
export const apiAddIssueTypesToContext = contractOf(
  "jira::api::add-issue-types-to-context"
);
export const apiRemoveIssueTypesFromContext = contractOf(
  "jira::api::remove-issue-types-from-context"
);
export const apiGetOptionsForContext = contractOf(
  "jira::api::get-options-for-context"
);
export const apiCreateCustomFieldOption = contractOf(
  "jira::api::create-custom-field-option"
);
export const apiUpdateCustomFieldOption = contractOf(
  "jira::api::update-custom-field-option"
);
export const apiReorderCustomFieldOptions = contractOf(
  "jira::api::reorder-custom-field-options"
);
export const apiDeleteCustomFieldOption = contractOf(
  "jira::api::delete-custom-field-option"
);
export const apiReplaceCustomFieldOption = contractOf(
  "jira::api::replace-custom-field-option"
);
export const apiAssignProjectsToCustomFieldContext = contractOf(
  "jira::api::assign-projects-to-custom-field-context"
);
export const apiRemoveCustomFieldContextFromProjects = contractOf(
  "jira::api::remove-custom-field-context-from-projects"
);
export const apiGetContextsForFieldDeprecated = contractOf(
  "jira::api::get-contexts-for-field-deprecated"
);
export const apiGetScreensForField = contractOf(
  "jira::api::get-screens-for-field"
);
export const apiGetAllIssueFieldOptions = contractOf(
  "jira::api::get-all-issue-field-options"
);
export const apiCreateIssueFieldOption = contractOf(
  "jira::api::create-issue-field-option"
);
export const apiGetSelectableIssueFieldOptions = contractOf(
  "jira::api::get-selectable-issue-field-options"
);
export const apiGetVisibleIssueFieldOptions = contractOf(
  "jira::api::get-visible-issue-field-options"
);
export const apiGetIssueFieldOption = contractOf(
  "jira::api::get-issue-field-option"
);
export const apiUpdateIssueFieldOption = contractOf(
  "jira::api::update-issue-field-option"
);
export const apiDeleteIssueFieldOption = contractOf(
  "jira::api::delete-issue-field-option"
);
export const apiReplaceIssueFieldOption = contractOf(
  "jira::api::replace-issue-field-option"
);
export const apiDeleteCustomField = contractOf(
  "jira::api::delete-custom-field"
);
export const apiRestoreCustomField = contractOf(
  "jira::api::restore-custom-field"
);
export const apiTrashCustomField = contractOf("jira::api::trash-custom-field");
export const apiGetAllFieldConfigurations = contractOf(
  "jira::api::get-all-field-configurations"
);
export const apiCreateFieldConfiguration = contractOf(
  "jira::api::create-field-configuration"
);
export const apiUpdateFieldConfiguration = contractOf(
  "jira::api::update-field-configuration"
);
export const apiDeleteFieldConfiguration = contractOf(
  "jira::api::delete-field-configuration"
);
export const apiGetFieldConfigurationItems = contractOf(
  "jira::api::get-field-configuration-items"
);
export const apiUpdateFieldConfigurationItems = contractOf(
  "jira::api::update-field-configuration-items"
);
export const apiGetAllFieldConfigurationSchemes = contractOf(
  "jira::api::get-all-field-configuration-schemes"
);
export const apiCreateFieldConfigurationScheme = contractOf(
  "jira::api::create-field-configuration-scheme"
);
export const apiGetFieldConfigurationSchemeMappings = contractOf(
  "jira::api::get-field-configuration-scheme-mappings"
);
export const apiGetFieldConfigurationSchemeProjectMapping = contractOf(
  "jira::api::get-field-configuration-scheme-project-mapping"
);
export const apiAssignFieldConfigurationSchemeToProject = contractOf(
  "jira::api::assign-field-configuration-scheme-to-project"
);
export const apiUpdateFieldConfigurationScheme = contractOf(
  "jira::api::update-field-configuration-scheme"
);
export const apiDeleteFieldConfigurationScheme = contractOf(
  "jira::api::delete-field-configuration-scheme"
);
export const apiSetFieldConfigurationSchemeMapping = contractOf(
  "jira::api::set-field-configuration-scheme-mapping"
);
export const apiRemoveIssueTypesFromGlobalFieldConfigurationScheme = contractOf(
  "jira::api::remove-issue-types-from-global-field-configuration-scheme"
);
export const apiCreateFilter = contractOf("jira::api::create-filter");
export const apiGetDefaultShareScope = contractOf(
  "jira::api::get-default-share-scope"
);
export const apiSetDefaultShareScope = contractOf(
  "jira::api::set-default-share-scope"
);
export const apiGetFavouriteFilters = contractOf(
  "jira::api::get-favourite-filters"
);
export const apiGetMyFilters = contractOf("jira::api::get-my-filters");
export const apiGetFiltersPaginated = contractOf(
  "jira::api::get-filters-paginated"
);
export const apiGetFilter = contractOf("jira::api::get-filter");
export const apiUpdateFilter = contractOf("jira::api::update-filter");
export const apiDeleteFilter = contractOf("jira::api::delete-filter");
export const apiGetColumns = contractOf("jira::api::get-columns");
export const apiSetColumns = contractOf("jira::api::set-columns");
export const apiResetColumns = contractOf("jira::api::reset-columns");
export const apiSetFavouriteForFilter = contractOf(
  "jira::api::set-favourite-for-filter"
);
export const apiDeleteFavouriteForFilter = contractOf(
  "jira::api::delete-favourite-for-filter"
);
export const apiChangeFilterOwner = contractOf(
  "jira::api::change-filter-owner"
);
export const apiGetSharePermissions = contractOf(
  "jira::api::get-share-permissions"
);
export const apiAddSharePermission = contractOf(
  "jira::api::add-share-permission"
);
export const apiGetSharePermission = contractOf(
  "jira::api::get-share-permission"
);
export const apiDeleteSharePermission = contractOf(
  "jira::api::delete-share-permission"
);
export const apiBulkPinUnpinProjectsAsync = contractOf(
  "jira::api::bulk-pin-unpin-projects-async"
);
export const apiGetBulkPinStatus = contractOf("jira::api::get-bulk-pin-status");
export const apiGetGroup = contractOf("jira::api::get-group");
export const apiCreateGroup = contractOf("jira::api::create-group");
export const apiRemoveGroup = contractOf("jira::api::remove-group");
export const apiBulkGetGroups = contractOf("jira::api::bulk-get-groups");
export const apiGetUsersFromGroup = contractOf(
  "jira::api::get-users-from-group"
);
export const apiAddUserToGroup = contractOf("jira::api::add-user-to-group");
export const apiRemoveUserFromGroup = contractOf(
  "jira::api::remove-user-from-group"
);
export const apiFindGroups = contractOf("jira::api::find-groups");
export const apiFindUsersAndGroups = contractOf(
  "jira::api::find-users-and-groups"
);
export const apiGetLicense = contractOf("jira::api::get-license");
export const apiGetAuditEntries = contractOf("jira::api::get-audit-entries");
export const apiCreateIssue = contractOf("jira::api::create-issue");
export const apiArchiveIssuesAsync = contractOf(
  "jira::api::archive-issues-async"
);
export const apiArchiveIssues = contractOf("jira::api::archive-issues");
export const apiCreateIssues = contractOf("jira::api::create-issues");
export const apiBulkFetchIssues = contractOf("jira::api::bulk-fetch-issues");
export const apiGetCreateIssueMeta = contractOf(
  "jira::api::get-create-issue-meta"
);
export const apiGetCreateIssueMetaIssueTypes = contractOf(
  "jira::api::get-create-issue-meta-issue-types"
);
export const apiGetCreateIssueMetaIssueTypeId = contractOf(
  "jira::api::get-create-issue-meta-issue-type-id"
);
export const apiGetIssueAdfLimitReport = contractOf(
  "jira::api::get-issue-adf-limit-report"
);
export const apiGetIssueLimitReport = contractOf(
  "jira::api::get-issue-limit-report"
);
export const apiGetIssuePickerResource = contractOf(
  "jira::api::get-issue-picker-resource"
);
export const apiBulkSetIssuesPropertiesList = contractOf(
  "jira::api::bulk-set-issues-properties-list"
);
export const apiBulkSetIssuePropertiesByIssue = contractOf(
  "jira::api::bulk-set-issue-properties-by-issue"
);
export const apiBulkSetIssueProperty = contractOf(
  "jira::api::bulk-set-issue-property"
);
export const apiBulkDeleteIssueProperty = contractOf(
  "jira::api::bulk-delete-issue-property"
);
export const apiUnarchiveIssues = contractOf("jira::api::unarchive-issues");
export const apiGetIsWatchingIssueBulk = contractOf(
  "jira::api::get-is-watching-issue-bulk"
);
export const apiGetIssue = contractOf("jira::api::get-issue");
export const apiEditIssue = contractOf("jira::api::edit-issue");
export const apiDeleteIssue = contractOf("jira::api::delete-issue");
export const apiAssignIssue = contractOf("jira::api::assign-issue");
export const apiAddAttachment = contractOf("jira::api::add-attachment");
export const apiGetChangeLogs = contractOf("jira::api::get-change-logs");
export const apiGetChangeLogsByIds = contractOf(
  "jira::api::get-change-logs-by-ids"
);
export const apiGetComments = contractOf("jira::api::get-comments");
export const apiAddComment = contractOf("jira::api::add-comment");
export const apiGetComment = contractOf("jira::api::get-comment");
export const apiUpdateComment = contractOf("jira::api::update-comment");
export const apiDeleteComment = contractOf("jira::api::delete-comment");
export const apiGetEditIssueMeta = contractOf("jira::api::get-edit-issue-meta");
export const apiNotify = contractOf("jira::api::notify");
export const apiGetIssuePropertyKeys = contractOf(
  "jira::api::get-issue-property-keys"
);
export const apiGetIssueProperty = contractOf("jira::api::get-issue-property");
export const apiSetIssueProperty = contractOf("jira::api::set-issue-property");
export const apiDeleteIssueProperty = contractOf(
  "jira::api::delete-issue-property"
);
export const apiGetRemoteIssueLinks = contractOf(
  "jira::api::get-remote-issue-links"
);
export const apiCreateOrUpdateRemoteIssueLink = contractOf(
  "jira::api::create-or-update-remote-issue-link"
);
export const apiDeleteRemoteIssueLinkByGlobalId = contractOf(
  "jira::api::delete-remote-issue-link-by-global-id"
);
export const apiGetRemoteIssueLinkById = contractOf(
  "jira::api::get-remote-issue-link-by-id"
);
export const apiUpdateRemoteIssueLink = contractOf(
  "jira::api::update-remote-issue-link"
);
export const apiDeleteRemoteIssueLinkById = contractOf(
  "jira::api::delete-remote-issue-link-by-id"
);
export const apiGetTransitions = contractOf("jira::api::get-transitions");
export const apiDoTransition = contractOf("jira::api::do-transition");
export const apiGetVotes = contractOf("jira::api::get-votes");
export const apiAddVote = contractOf("jira::api::add-vote");
export const apiRemoveVote = contractOf("jira::api::remove-vote");
export const apiGetIssueWatchers = contractOf("jira::api::get-issue-watchers");
export const apiAddWatcher = contractOf("jira::api::add-watcher");
export const apiRemoveWatcher = contractOf("jira::api::remove-watcher");
export const apiGetIssueWorklog = contractOf("jira::api::get-issue-worklog");
export const apiAddWorklog = contractOf("jira::api::add-worklog");
export const apiBulkDeleteWorklogs = contractOf(
  "jira::api::bulk-delete-worklogs"
);
export const apiBulkMoveWorklogs = contractOf("jira::api::bulk-move-worklogs");
export const apiGetWorklog = contractOf("jira::api::get-worklog");
export const apiUpdateWorklog = contractOf("jira::api::update-worklog");
export const apiDeleteWorklog = contractOf("jira::api::delete-worklog");
export const apiGetWorklogPropertyKeys = contractOf(
  "jira::api::get-worklog-property-keys"
);
export const apiGetWorklogProperty = contractOf(
  "jira::api::get-worklog-property"
);
export const apiSetWorklogProperty = contractOf(
  "jira::api::set-worklog-property"
);
export const apiDeleteWorklogProperty = contractOf(
  "jira::api::delete-worklog-property"
);
export const apiLinkIssues = contractOf("jira::api::link-issues");
export const apiGetIssueLink = contractOf("jira::api::get-issue-link");
export const apiDeleteIssueLink = contractOf("jira::api::delete-issue-link");
export const apiGetIssueLinkTypes = contractOf(
  "jira::api::get-issue-link-types"
);
export const apiCreateIssueLinkType = contractOf(
  "jira::api::create-issue-link-type"
);
export const apiGetIssueLinkType = contractOf("jira::api::get-issue-link-type");
export const apiUpdateIssueLinkType = contractOf(
  "jira::api::update-issue-link-type"
);
export const apiDeleteIssueLinkType = contractOf(
  "jira::api::delete-issue-link-type"
);
export const apiExportArchivedIssues = contractOf(
  "jira::api::export-archived-issues"
);
export const apiGetIssueSecuritySchemes = contractOf(
  "jira::api::get-issue-security-schemes"
);
export const apiCreateIssueSecurityScheme = contractOf(
  "jira::api::create-issue-security-scheme"
);
export const apiGetSecurityLevels = contractOf(
  "jira::api::get-security-levels"
);
export const apiSetDefaultLevels = contractOf("jira::api::set-default-levels");
export const apiGetSecurityLevelMembers = contractOf(
  "jira::api::get-security-level-members"
);
export const apiSearchProjectsUsingSecuritySchemes = contractOf(
  "jira::api::search-projects-using-security-schemes"
);
export const apiAssociateSchemesToProjects = contractOf(
  "jira::api::associate-schemes-to-projects"
);
export const apiSearchSecuritySchemes = contractOf(
  "jira::api::search-security-schemes"
);
export const apiGetIssueSecurityScheme = contractOf(
  "jira::api::get-issue-security-scheme"
);
export const apiUpdateIssueSecurityScheme = contractOf(
  "jira::api::update-issue-security-scheme"
);
export const apiGetIssueSecurityLevelMembers = contractOf(
  "jira::api::get-issue-security-level-members"
);
export const apiDeleteSecurityScheme = contractOf(
  "jira::api::delete-security-scheme"
);
export const apiAddSecurityLevel = contractOf("jira::api::add-security-level");
export const apiUpdateSecurityLevel = contractOf(
  "jira::api::update-security-level"
);
export const apiRemoveLevel = contractOf("jira::api::remove-level");
export const apiAddSecurityLevelMembers = contractOf(
  "jira::api::add-security-level-members"
);
export const apiRemoveMemberFromSecurityLevel = contractOf(
  "jira::api::remove-member-from-security-level"
);
export const apiGetIssueAllTypes = contractOf("jira::api::get-issue-all-types");
export const apiCreateIssueType = contractOf("jira::api::create-issue-type");
export const apiGetIssueTypesForProject = contractOf(
  "jira::api::get-issue-types-for-project"
);
export const apiGetIssueType = contractOf("jira::api::get-issue-type");
export const apiUpdateIssueType = contractOf("jira::api::update-issue-type");
export const apiDeleteIssueType = contractOf("jira::api::delete-issue-type");
export const apiGetAlternativeIssueTypes = contractOf(
  "jira::api::get-alternative-issue-types"
);
export const apiCreateIssueTypeAvatar = contractOf(
  "jira::api::create-issue-type-avatar"
);
export const apiGetIssueTypePropertyKeys = contractOf(
  "jira::api::get-issue-type-property-keys"
);
export const apiGetIssueTypeProperty = contractOf(
  "jira::api::get-issue-type-property"
);
export const apiSetIssueTypeProperty = contractOf(
  "jira::api::set-issue-type-property"
);
export const apiDeleteIssueTypeProperty = contractOf(
  "jira::api::delete-issue-type-property"
);
export const apiGetAllIssueTypeSchemes = contractOf(
  "jira::api::get-all-issue-type-schemes"
);
export const apiCreateIssueTypeScheme = contractOf(
  "jira::api::create-issue-type-scheme"
);
export const apiGetIssueTypeSchemesMapping = contractOf(
  "jira::api::get-issue-type-schemes-mapping"
);
export const apiGetIssueTypeSchemeForProjects = contractOf(
  "jira::api::get-issue-type-scheme-for-projects"
);
export const apiAssignIssueTypeSchemeToProject = contractOf(
  "jira::api::assign-issue-type-scheme-to-project"
);
export const apiUpdateIssueTypeScheme = contractOf(
  "jira::api::update-issue-type-scheme"
);
export const apiDeleteIssueTypeScheme = contractOf(
  "jira::api::delete-issue-type-scheme"
);
export const apiAddIssueTypesToIssueTypeScheme = contractOf(
  "jira::api::add-issue-types-to-issue-type-scheme"
);
export const apiReorderIssueTypesInIssueTypeScheme = contractOf(
  "jira::api::reorder-issue-types-in-issue-type-scheme"
);
export const apiRemoveIssueTypeFromIssueTypeScheme = contractOf(
  "jira::api::remove-issue-type-from-issue-type-scheme"
);
export const apiGetIssueTypeScreenSchemes = contractOf(
  "jira::api::get-issue-type-screen-schemes"
);
export const apiCreateIssueTypeScreenScheme = contractOf(
  "jira::api::create-issue-type-screen-scheme"
);
export const apiGetIssueTypeScreenSchemeMappings = contractOf(
  "jira::api::get-issue-type-screen-scheme-mappings"
);
export const apiGetIssueTypeScreenSchemeProjectAssociations = contractOf(
  "jira::api::get-issue-type-screen-scheme-project-associations"
);
export const apiAssignIssueTypeScreenSchemeToProject = contractOf(
  "jira::api::assign-issue-type-screen-scheme-to-project"
);
export const apiUpdateIssueTypeScreenScheme = contractOf(
  "jira::api::update-issue-type-screen-scheme"
);
export const apiDeleteIssueTypeScreenScheme = contractOf(
  "jira::api::delete-issue-type-screen-scheme"
);
export const apiAppendMappingsForIssueTypeScreenScheme = contractOf(
  "jira::api::append-mappings-for-issue-type-screen-scheme"
);
export const apiUpdateDefaultScreenScheme = contractOf(
  "jira::api::update-default-screen-scheme"
);
export const apiRemoveMappingsFromIssueTypeScreenScheme = contractOf(
  "jira::api::remove-mappings-from-issue-type-screen-scheme"
);
export const apiGetProjectsForIssueTypeScreenScheme = contractOf(
  "jira::api::get-projects-for-issue-type-screen-scheme"
);
export const apiGetAutoComplete = contractOf("jira::api::get-auto-complete");
export const apiGetAutoCompletePost = contractOf(
  "jira::api::get-auto-complete-post"
);
export const apiGetFieldAutoCompleteForQueryString = contractOf(
  "jira::api::get-field-auto-complete-for-query-string"
);
export const apiMatchIssues = contractOf("jira::api::match-issues");
export const apiParseJqlQueries = contractOf("jira::api::parse-jql-queries");
export const apiMigrateQueries = contractOf("jira::api::migrate-queries");
export const apiSanitiseJqlQueries = contractOf(
  "jira::api::sanitise-jql-queries"
);
export const apiGetAllLabels = contractOf("jira::api::get-all-labels");
export const apiGetApproximateLicenseCount = contractOf(
  "jira::api::get-approximate-license-count"
);
export const apiGetApproximateApplicationLicenseCount = contractOf(
  "jira::api::get-approximate-application-license-count"
);
export const apiGetMyPermissions = contractOf("jira::api::get-my-permissions");
export const apiGetPreference = contractOf("jira::api::get-preference");
export const apiSetPreference = contractOf("jira::api::set-preference");
export const apiRemovePreference = contractOf("jira::api::remove-preference");
export const apiGetLocale = contractOf("jira::api::get-locale");
export const apiGetCurrentUser = contractOf("jira::api::get-current-user");
export const apiGetNotificationSchemes = contractOf(
  "jira::api::get-notification-schemes"
);
export const apiCreateNotificationScheme = contractOf(
  "jira::api::create-notification-scheme"
);
export const apiGetNotificationSchemeToProjectMappings = contractOf(
  "jira::api::get-notification-scheme-to-project-mappings"
);
export const apiGetNotificationScheme = contractOf(
  "jira::api::get-notification-scheme"
);
export const apiUpdateNotificationScheme = contractOf(
  "jira::api::update-notification-scheme"
);
export const apiAddNotifications = contractOf("jira::api::add-notifications");
export const apiDeleteNotificationScheme = contractOf(
  "jira::api::delete-notification-scheme"
);
export const apiRemoveNotificationFromNotificationScheme = contractOf(
  "jira::api::remove-notification-from-notification-scheme"
);
export const apiGetAllPermissions = contractOf(
  "jira::api::get-all-permissions"
);
export const apiGetBulkPermissions = contractOf(
  "jira::api::get-bulk-permissions"
);
export const apiGetPermittedProjects = contractOf(
  "jira::api::get-permitted-projects"
);
export const apiGetAllPermissionSchemes = contractOf(
  "jira::api::get-all-permission-schemes"
);
export const apiCreatePermissionScheme = contractOf(
  "jira::api::create-permission-scheme"
);
export const apiGetPermissionScheme = contractOf(
  "jira::api::get-permission-scheme"
);
export const apiUpdatePermissionScheme = contractOf(
  "jira::api::update-permission-scheme"
);
export const apiDeletePermissionScheme = contractOf(
  "jira::api::delete-permission-scheme"
);
export const apiGetPermissionSchemeGrants = contractOf(
  "jira::api::get-permission-scheme-grants"
);
export const apiCreatePermissionGrant = contractOf(
  "jira::api::create-permission-grant"
);
export const apiGetPermissionSchemeGrant = contractOf(
  "jira::api::get-permission-scheme-grant"
);
export const apiDeletePermissionSchemeEntity = contractOf(
  "jira::api::delete-permission-scheme-entity"
);
export const apiGetPlans = contractOf("jira::api::get-plans");
export const apiCreatePlan = contractOf("jira::api::create-plan");
export const apiGetPlan = contractOf("jira::api::get-plan");
export const apiUpdatePlan = contractOf("jira::api::update-plan");
export const apiArchivePlan = contractOf("jira::api::archive-plan");
export const apiDuplicatePlan = contractOf("jira::api::duplicate-plan");
export const apiGetTeams = contractOf("jira::api::get-teams");
export const apiAddAtlassianTeam = contractOf("jira::api::add-atlassian-team");
export const apiGetAtlassianTeam = contractOf("jira::api::get-atlassian-team");
export const apiUpdateAtlassianTeam = contractOf(
  "jira::api::update-atlassian-team"
);
export const apiRemoveAtlassianTeam = contractOf(
  "jira::api::remove-atlassian-team"
);
export const apiCreatePlanOnlyTeam = contractOf(
  "jira::api::create-plan-only-team"
);
export const apiGetPlanOnlyTeam = contractOf("jira::api::get-plan-only-team");
export const apiUpdatePlanOnlyTeam = contractOf(
  "jira::api::update-plan-only-team"
);
export const apiDeletePlanOnlyTeam = contractOf(
  "jira::api::delete-plan-only-team"
);
export const apiTrashPlan = contractOf("jira::api::trash-plan");
export const apiListPolicies = contractOf("jira::api::list-policies");
export const apiGetPolicyState = contractOf("jira::api::get-policy-state");
export const apiSetProjectPolicies = contractOf(
  "jira::api::set-project-policies"
);
export const apiGetProjectRules = contractOf("jira::api::get-project-rules");
export const apiValidatePolicyApplication = contractOf(
  "jira::api::validate-policy-application"
);
export const apiAddPolicyToProjects = contractOf(
  "jira::api::add-policy-to-projects"
);
export const apiRemovePolicyFromProjects = contractOf(
  "jira::api::remove-policy-from-projects"
);
export const apiGetPriorities = contractOf("jira::api::get-priorities");
export const apiCreatePriority = contractOf("jira::api::create-priority");
export const apiSetDefaultPriority = contractOf(
  "jira::api::set-default-priority"
);
export const apiMovePriorities = contractOf("jira::api::move-priorities");
export const apiSearchPriorities = contractOf("jira::api::search-priorities");
export const apiGetPriority = contractOf("jira::api::get-priority");
export const apiUpdatePriority = contractOf("jira::api::update-priority");
export const apiDeletePriority = contractOf("jira::api::delete-priority");
export const apiGetPrioritySchemes = contractOf(
  "jira::api::get-priority-schemes"
);
export const apiCreatePriorityScheme = contractOf(
  "jira::api::create-priority-scheme"
);
export const apiSuggestedPrioritiesForMappings = contractOf(
  "jira::api::suggested-priorities-for-mappings"
);
export const apiGetAvailablePrioritiesByPriorityScheme = contractOf(
  "jira::api::get-available-priorities-by-priority-scheme"
);
export const apiUpdatePriorityScheme = contractOf(
  "jira::api::update-priority-scheme"
);
export const apiDeletePriorityScheme = contractOf(
  "jira::api::delete-priority-scheme"
);
export const apiGetPrioritiesByPriorityScheme = contractOf(
  "jira::api::get-priorities-by-priority-scheme"
);
export const apiGetProjectsByPriorityScheme = contractOf(
  "jira::api::get-projects-by-priority-scheme"
);
export const apiGetAllProjects = contractOf("jira::api::get-all-projects");
export const apiCreateProject = contractOf("jira::api::create-project");
export const apiCreateProjectWithCustomTemplate = contractOf(
  "jira::api::create-project-with-custom-template"
);
export const apiEditTemplate = contractOf("jira::api::edit-template");
export const apiLiveTemplate = contractOf("jira::api::live-template");
export const apiRemoveTemplate = contractOf("jira::api::remove-template");
export const apiSaveTemplate = contractOf("jira::api::save-template");
export const apiGetRecent = contractOf("jira::api::get-recent");
export const apiSearchProjects = contractOf("jira::api::search-projects");
export const apiGetAllProjectTypes = contractOf(
  "jira::api::get-all-project-types"
);
export const apiGetAllAccessibleProjectTypes = contractOf(
  "jira::api::get-all-accessible-project-types"
);
export const apiGetProjectTypeByKey = contractOf(
  "jira::api::get-project-type-by-key"
);
export const apiGetAccessibleProjectTypeByKey = contractOf(
  "jira::api::get-accessible-project-type-by-key"
);
export const apiGetProject = contractOf("jira::api::get-project");
export const apiUpdateProject = contractOf("jira::api::update-project");
export const apiDeleteProject = contractOf("jira::api::delete-project");
export const apiArchiveProject = contractOf("jira::api::archive-project");
export const apiUpdateProjectAvatar = contractOf(
  "jira::api::update-project-avatar"
);
export const apiDeleteProjectAvatar = contractOf(
  "jira::api::delete-project-avatar"
);
export const apiCreateProjectAvatar = contractOf(
  "jira::api::create-project-avatar"
);
export const apiGetAllProjectAvatars = contractOf(
  "jira::api::get-all-project-avatars"
);
export const apiGetProjectClassificationConfig = contractOf(
  "jira::api::get-project-classification-config"
);
export const apiGetDefaultProjectClassification = contractOf(
  "jira::api::get-default-project-classification"
);
export const apiUpdateDefaultProjectClassification = contractOf(
  "jira::api::update-default-project-classification"
);
export const apiRemoveDefaultProjectClassification = contractOf(
  "jira::api::remove-default-project-classification"
);
export const apiGetProjectComponentsPaginated = contractOf(
  "jira::api::get-project-components-paginated"
);
export const apiGetProjectComponents = contractOf(
  "jira::api::get-project-components"
);
export const apiDeleteProjectAsynchronously = contractOf(
  "jira::api::delete-project-asynchronously"
);
export const apiGetFeaturesForProject = contractOf(
  "jira::api::get-features-for-project"
);
export const apiToggleFeatureForProject = contractOf(
  "jira::api::toggle-feature-for-project"
);
export const apiGetProjectPropertyKeys = contractOf(
  "jira::api::get-project-property-keys"
);
export const apiGetProjectProperty = contractOf(
  "jira::api::get-project-property"
);
export const apiSetProjectProperty = contractOf(
  "jira::api::set-project-property"
);
export const apiDeleteProjectProperty = contractOf(
  "jira::api::delete-project-property"
);
export const apiRestore = contractOf("jira::api::restore");
export const apiGetProjectRoles = contractOf("jira::api::get-project-roles");
export const apiGetProjectRole = contractOf("jira::api::get-project-role");
export const apiAddActorUsers = contractOf("jira::api::add-actor-users");
export const apiSetActors = contractOf("jira::api::set-actors");
export const apiDeleteActor = contractOf("jira::api::delete-actor");
export const apiGetProjectRoleDetails = contractOf(
  "jira::api::get-project-role-details"
);
export const apiGetAllStatuses = contractOf("jira::api::get-all-statuses");
export const apiGetProjectVersionsPaginated = contractOf(
  "jira::api::get-project-versions-paginated"
);
export const apiGetProjectVersions = contractOf(
  "jira::api::get-project-versions"
);
export const apiGetProjectEmail = contractOf("jira::api::get-project-email");
export const apiUpdateProjectEmail = contractOf(
  "jira::api::update-project-email"
);
export const apiGetHierarchy = contractOf("jira::api::get-hierarchy");
export const apiGetProjectIssueSecurityScheme = contractOf(
  "jira::api::get-project-issue-security-scheme"
);
export const apiGetNotificationSchemeForProject = contractOf(
  "jira::api::get-notification-scheme-for-project"
);
export const apiGetAssignedPermissionScheme = contractOf(
  "jira::api::get-assigned-permission-scheme"
);
export const apiAssignPermissionScheme = contractOf(
  "jira::api::assign-permission-scheme"
);
export const apiGetSecurityLevelsForProject = contractOf(
  "jira::api::get-security-levels-for-project"
);
export const apiGetAllProjectCategories = contractOf(
  "jira::api::get-all-project-categories"
);
export const apiCreateProjectCategory = contractOf(
  "jira::api::create-project-category"
);
export const apiGetProjectCategoryById = contractOf(
  "jira::api::get-project-category-by-id"
);
export const apiUpdateProjectCategory = contractOf(
  "jira::api::update-project-category"
);
export const apiRemoveProjectCategory = contractOf(
  "jira::api::remove-project-category"
);
export const apiGetProjectFields = contractOf("jira::api::get-project-fields");
export const apiValidateProjectKey = contractOf(
  "jira::api::validate-project-key"
);
export const apiGetValidProjectKey = contractOf(
  "jira::api::get-valid-project-key"
);
export const apiGetValidProjectName = contractOf(
  "jira::api::get-valid-project-name"
);
export const apiGetResolutions = contractOf("jira::api::get-resolutions");
export const apiCreateResolution = contractOf("jira::api::create-resolution");
export const apiSetDefaultResolution = contractOf(
  "jira::api::set-default-resolution"
);
export const apiMoveResolutions = contractOf("jira::api::move-resolutions");
export const apiSearchResolutions = contractOf("jira::api::search-resolutions");
export const apiGetResolution = contractOf("jira::api::get-resolution");
export const apiUpdateResolution = contractOf("jira::api::update-resolution");
export const apiDeleteResolution = contractOf("jira::api::delete-resolution");
export const apiGetAllProjectRoles = contractOf(
  "jira::api::get-all-project-roles"
);
export const apiCreateProjectRole = contractOf(
  "jira::api::create-project-role"
);
export const apiGetProjectRoleById = contractOf(
  "jira::api::get-project-role-by-id"
);
export const apiPartialUpdateProjectRole = contractOf(
  "jira::api::partial-update-project-role"
);
export const apiFullyUpdateProjectRole = contractOf(
  "jira::api::fully-update-project-role"
);
export const apiDeleteProjectRole = contractOf(
  "jira::api::delete-project-role"
);
export const apiGetProjectRoleActorsForRole = contractOf(
  "jira::api::get-project-role-actors-for-role"
);
export const apiAddProjectRoleActorsToRole = contractOf(
  "jira::api::add-project-role-actors-to-role"
);
export const apiDeleteProjectRoleActorsFromRole = contractOf(
  "jira::api::delete-project-role-actors-from-role"
);
export const apiGetScreens = contractOf("jira::api::get-screens");
export const apiCreateScreen = contractOf("jira::api::create-screen");
export const apiAddFieldToDefaultScreen = contractOf(
  "jira::api::add-field-to-default-screen"
);
export const apiGetBulkScreenTabs = contractOf(
  "jira::api::get-bulk-screen-tabs"
);
export const apiUpdateScreen = contractOf("jira::api::update-screen");
export const apiDeleteScreen = contractOf("jira::api::delete-screen");
export const apiGetAvailableScreenFields = contractOf(
  "jira::api::get-available-screen-fields"
);
export const apiGetAllScreenTabs = contractOf("jira::api::get-all-screen-tabs");
export const apiAddScreenTab = contractOf("jira::api::add-screen-tab");
export const apiRenameScreenTab = contractOf("jira::api::rename-screen-tab");
export const apiDeleteScreenTab = contractOf("jira::api::delete-screen-tab");
export const apiGetAllScreenTabFields = contractOf(
  "jira::api::get-all-screen-tab-fields"
);
export const apiAddScreenTabField = contractOf(
  "jira::api::add-screen-tab-field"
);
export const apiRemoveScreenTabField = contractOf(
  "jira::api::remove-screen-tab-field"
);
export const apiMoveScreenTabField = contractOf(
  "jira::api::move-screen-tab-field"
);
export const apiMoveScreenTab = contractOf("jira::api::move-screen-tab");
export const apiGetScreenSchemes = contractOf("jira::api::get-screen-schemes");
export const apiCreateScreenScheme = contractOf(
  "jira::api::create-screen-scheme"
);
export const apiUpdateScreenScheme = contractOf(
  "jira::api::update-screen-scheme"
);
export const apiDeleteScreenScheme = contractOf(
  "jira::api::delete-screen-scheme"
);
export const apiSearchForIssuesUsingJql = contractOf(
  "jira::api::search-for-issues-using-jql"
);
export const apiSearchForIssuesUsingJqlPost = contractOf(
  "jira::api::search-for-issues-using-jql-post"
);
export const apiCountIssues = contractOf("jira::api::count-issues");
export const apiSearchAndReconsileIssuesUsingJql = contractOf(
  "jira::api::search-and-reconsile-issues-using-jql"
);
export const apiSearchAndReconsileIssuesUsingJqlPost = contractOf(
  "jira::api::search-and-reconsile-issues-using-jql-post"
);
export const apiGetIssueSecurityLevel = contractOf(
  "jira::api::get-issue-security-level"
);
export const apiGetServerInfo = contractOf("jira::api::get-server-info");
export const apiGetIssueNavigatorDefaultColumns = contractOf(
  "jira::api::get-issue-navigator-default-columns"
);
export const apiSetIssueNavigatorDefaultColumns = contractOf(
  "jira::api::set-issue-navigator-default-columns"
);
export const apiGetStatuses = contractOf("jira::api::get-statuses");
export const apiGetStatus = contractOf("jira::api::get-status");
export const apiGetStatusCategories = contractOf(
  "jira::api::get-status-categories"
);
export const apiGetStatusCategory = contractOf(
  "jira::api::get-status-category"
);
export const apiGetStatusesById = contractOf("jira::api::get-statuses-by-id");
export const apiCreateStatuses = contractOf("jira::api::create-statuses");
export const apiUpdateStatuses = contractOf("jira::api::update-statuses");
export const apiDeleteStatusesById = contractOf(
  "jira::api::delete-statuses-by-id"
);
export const apiGetStatusesByName = contractOf(
  "jira::api::get-statuses-by-name"
);
export const apiSearch = contractOf("jira::api::search");
export const apiGetProjectIssueTypeUsagesForStatus = contractOf(
  "jira::api::get-project-issue-type-usages-for-status"
);
export const apiGetProjectUsagesForStatus = contractOf(
  "jira::api::get-project-usages-for-status"
);
export const apiGetWorkflowUsagesForStatus = contractOf(
  "jira::api::get-workflow-usages-for-status"
);
export const apiGetTask = contractOf("jira::api::get-task");
export const apiCancelTask = contractOf("jira::api::cancel-task");
export const apiGetAvatars = contractOf("jira::api::get-avatars");
export const apiStoreAvatar = contractOf("jira::api::store-avatar");
export const apiDeleteAvatar = contractOf("jira::api::delete-avatar");
export const apiGetAvatarImageByType = contractOf(
  "jira::api::get-avatar-image-by-type"
);
export const apiGetAvatarImageById = contractOf(
  "jira::api::get-avatar-image-by-id"
);
export const apiGetAvatarImageByOwner = contractOf(
  "jira::api::get-avatar-image-by-owner"
);
export const apiGetUser = contractOf("jira::api::get-user");
export const apiCreateUser = contractOf("jira::api::create-user");
export const apiRemoveUser = contractOf("jira::api::remove-user");
export const apiFindBulkAssignableUsers = contractOf(
  "jira::api::find-bulk-assignable-users"
);
export const apiFindAssignableUsers = contractOf(
  "jira::api::find-assignable-users"
);
export const apiBulkGetUsers = contractOf("jira::api::bulk-get-users");
export const apiBulkGetUsersMigration = contractOf(
  "jira::api::bulk-get-users-migration"
);
export const apiGetUserDefaultColumns = contractOf(
  "jira::api::get-user-default-columns"
);
export const apiSetUserColumns = contractOf("jira::api::set-user-columns");
export const apiResetUserColumns = contractOf("jira::api::reset-user-columns");
export const apiGetUserGroups = contractOf("jira::api::get-user-groups");
export const apiFindUsersWithAllPermissions = contractOf(
  "jira::api::find-users-with-all-permissions"
);
export const apiFindUsersForPicker = contractOf(
  "jira::api::find-users-for-picker"
);
export const apiGetUserPropertyKeys = contractOf(
  "jira::api::get-user-property-keys"
);
export const apiGetUserProperty = contractOf("jira::api::get-user-property");
export const apiSetUserProperty = contractOf("jira::api::set-user-property");
export const apiDeleteUserProperty = contractOf(
  "jira::api::delete-user-property"
);
export const apiFindUsers = contractOf("jira::api::find-users");
export const apiFindUsersByQuery = contractOf("jira::api::find-users-by-query");
export const apiFindUserKeysByQuery = contractOf(
  "jira::api::find-user-keys-by-query"
);
export const apiFindUsersWithBrowsePermission = contractOf(
  "jira::api::find-users-with-browse-permission"
);
export const apiGetAllUsersDefault = contractOf(
  "jira::api::get-all-users-default"
);
export const apiGetAllUsers = contractOf("jira::api::get-all-users");
export const apiCreateVersion = contractOf("jira::api::create-version");
export const apiGetVersion = contractOf("jira::api::get-version");
export const apiUpdateVersion = contractOf("jira::api::update-version");
export const apiDeleteVersion = contractOf("jira::api::delete-version");
export const apiMergeVersions = contractOf("jira::api::merge-versions");
export const apiMoveVersion = contractOf("jira::api::move-version");
export const apiGetVersionRelatedIssues = contractOf(
  "jira::api::get-version-related-issues"
);
export const apiGetRelatedWork = contractOf("jira::api::get-related-work");
export const apiCreateRelatedWork = contractOf(
  "jira::api::create-related-work"
);
export const apiUpdateRelatedWork = contractOf(
  "jira::api::update-related-work"
);
export const apiDeleteAndReplaceVersion = contractOf(
  "jira::api::delete-and-replace-version"
);
export const apiGetVersionUnresolvedIssues = contractOf(
  "jira::api::get-version-unresolved-issues"
);
export const apiDeleteRelatedWork = contractOf(
  "jira::api::delete-related-work"
);
export const apiGetDynamicWebhooksForApp = contractOf(
  "jira::api::get-dynamic-webhooks-for-app"
);
export const apiRegisterDynamicWebhooks = contractOf(
  "jira::api::register-dynamic-webhooks"
);
export const apiDeleteWebhookById = contractOf(
  "jira::api::delete-webhook-by-id"
);
export const apiGetFailedWebhooks = contractOf(
  "jira::api::get-failed-webhooks"
);
export const apiRefreshWebhooks = contractOf("jira::api::refresh-webhooks");
export const apiReadWorkflowFromHistory = contractOf(
  "jira::api::read-workflow-from-history"
);
export const apiListWorkflowHistory = contractOf(
  "jira::api::list-workflow-history"
);
export const apiGetWorkflowsPaginated = contractOf(
  "jira::api::get-workflows-paginated"
);
export const apiDeleteInactiveWorkflow = contractOf(
  "jira::api::delete-inactive-workflow"
);
export const apiGetWorkflowProjectIssueTypeUsages = contractOf(
  "jira::api::get-workflow-project-issue-type-usages"
);
export const apiGetProjectUsagesForWorkflow = contractOf(
  "jira::api::get-project-usages-for-workflow"
);
export const apiGetWorkflowSchemeUsagesForWorkflow = contractOf(
  "jira::api::get-workflow-scheme-usages-for-workflow"
);
export const apiReadWorkflows = contractOf("jira::api::read-workflows");
export const apiWorkflowCapabilities = contractOf(
  "jira::api::workflow-capabilities"
);
export const apiCopyWorkflow = contractOf("jira::api::copy-workflow");
export const apiCreateWorkflows = contractOf("jira::api::create-workflows");
export const apiValidateCreateWorkflows = contractOf(
  "jira::api::validate-create-workflows"
);
export const apiGetDefaultEditor = contractOf("jira::api::get-default-editor");
export const apiReadWorkflowPreviews = contractOf(
  "jira::api::read-workflow-previews"
);
export const apiSearchWorkflows = contractOf("jira::api::search-workflows");
export const apiUpdateWorkflows = contractOf("jira::api::update-workflows");
export const apiValidateUpdateWorkflows = contractOf(
  "jira::api::validate-update-workflows"
);
export const apiGetAllWorkflowSchemes = contractOf(
  "jira::api::get-all-workflow-schemes"
);
export const apiCreateWorkflowScheme = contractOf(
  "jira::api::create-workflow-scheme"
);
export const apiGetWorkflowSchemeProjectAssociations = contractOf(
  "jira::api::get-workflow-scheme-project-associations"
);
export const apiAssignSchemeToProject = contractOf(
  "jira::api::assign-scheme-to-project"
);
export const apiSwitchWorkflowSchemeForProject = contractOf(
  "jira::api::switch-workflow-scheme-for-project"
);
export const apiReadWorkflowSchemes = contractOf(
  "jira::api::read-workflow-schemes"
);
export const apiUpdateSchemes = contractOf("jira::api::update-schemes");
export const apiGetRequiredWorkflowSchemeMappings = contractOf(
  "jira::api::get-required-workflow-scheme-mappings"
);
export const apiGetWorkflowScheme = contractOf(
  "jira::api::get-workflow-scheme"
);
export const apiUpdateWorkflowScheme = contractOf(
  "jira::api::update-workflow-scheme"
);
export const apiDeleteWorkflowScheme = contractOf(
  "jira::api::delete-workflow-scheme"
);
export const apiCreateWorkflowSchemeDraftFromParent = contractOf(
  "jira::api::create-workflow-scheme-draft-from-parent"
);
export const apiGetDefaultWorkflow = contractOf(
  "jira::api::get-default-workflow"
);
export const apiUpdateDefaultWorkflow = contractOf(
  "jira::api::update-default-workflow"
);
export const apiDeleteDefaultWorkflow = contractOf(
  "jira::api::delete-default-workflow"
);
export const apiGetWorkflowSchemeDraft = contractOf(
  "jira::api::get-workflow-scheme-draft"
);
export const apiUpdateWorkflowSchemeDraft = contractOf(
  "jira::api::update-workflow-scheme-draft"
);
export const apiDeleteWorkflowSchemeDraft = contractOf(
  "jira::api::delete-workflow-scheme-draft"
);
export const apiGetDraftDefaultWorkflow = contractOf(
  "jira::api::get-draft-default-workflow"
);
export const apiUpdateDraftDefaultWorkflow = contractOf(
  "jira::api::update-draft-default-workflow"
);
export const apiDeleteDraftDefaultWorkflow = contractOf(
  "jira::api::delete-draft-default-workflow"
);
export const apiGetWorkflowSchemeDraftIssueType = contractOf(
  "jira::api::get-workflow-scheme-draft-issue-type"
);
export const apiSetWorkflowSchemeDraftIssueType = contractOf(
  "jira::api::set-workflow-scheme-draft-issue-type"
);
export const apiDeleteWorkflowSchemeDraftIssueType = contractOf(
  "jira::api::delete-workflow-scheme-draft-issue-type"
);
export const apiPublishDraftWorkflowScheme = contractOf(
  "jira::api::publish-draft-workflow-scheme"
);
export const apiGetDraftWorkflow = contractOf("jira::api::get-draft-workflow");
export const apiUpdateDraftWorkflowMapping = contractOf(
  "jira::api::update-draft-workflow-mapping"
);
export const apiDeleteDraftWorkflowMapping = contractOf(
  "jira::api::delete-draft-workflow-mapping"
);
export const apiGetWorkflowSchemeIssueType = contractOf(
  "jira::api::get-workflow-scheme-issue-type"
);
export const apiSetWorkflowSchemeIssueType = contractOf(
  "jira::api::set-workflow-scheme-issue-type"
);
export const apiDeleteWorkflowSchemeIssueType = contractOf(
  "jira::api::delete-workflow-scheme-issue-type"
);
export const apiGetWorkflow = contractOf("jira::api::get-workflow");
export const apiUpdateWorkflowMapping = contractOf(
  "jira::api::update-workflow-mapping"
);
export const apiDeleteWorkflowMapping = contractOf(
  "jira::api::delete-workflow-mapping"
);
export const apiGetProjectUsagesForWorkflowScheme = contractOf(
  "jira::api::get-project-usages-for-workflow-scheme"
);
export const apiGetIdsOfWorklogsDeletedSince = contractOf(
  "jira::api::get-ids-of-worklogs-deleted-since"
);
export const apiGetWorklogsForIds = contractOf(
  "jira::api::get-worklogs-for-ids"
);
export const apiGetIdsOfWorklogsModifiedSince = contractOf(
  "jira::api::get-ids-of-worklogs-modified-since"
);
export const agileMoveIssuesToBacklog = contractOf(
  "jira::agile::move-issues-to-backlog"
);
export const agileMoveIssuesToBacklogForBoard = contractOf(
  "jira::agile::move-issues-to-backlog-for-board"
);
export const agileGetAllBoards = contractOf("jira::agile::get-all-boards");
export const agileCreateBoard = contractOf("jira::agile::create-board");
export const agileGetBoardByFilterId = contractOf(
  "jira::agile::get-board-by-filter-id"
);
export const agileGetBoard = contractOf("jira::agile::get-board");
export const agileDeleteBoard = contractOf("jira::agile::delete-board");
export const agileGetIssuesForBacklog = contractOf(
  "jira::agile::get-issues-for-backlog"
);
export const agileGetIssuesForBacklogJsis = contractOf(
  "jira::agile::get-issues-for-backlog-jsis"
);
export const agileGetApproximateIssueCountForBacklog = contractOf(
  "jira::agile::get-approximate-issue-count-for-backlog"
);
export const agileGetConfiguration = contractOf(
  "jira::agile::get-configuration"
);
export const agileGetEpics = contractOf("jira::agile::get-epics");
export const agileGetIssuesWithoutEpicForBoard = contractOf(
  "jira::agile::get-issues-without-epic-for-board"
);
export const agileGetIssuesWithoutEpicForBoardJsis = contractOf(
  "jira::agile::get-issues-without-epic-for-board-jsis"
);
export const agileGetBoardIssuesForEpic = contractOf(
  "jira::agile::get-board-issues-for-epic"
);
export const agileGetBoardIssuesForEpicJsis = contractOf(
  "jira::agile::get-board-issues-for-epic-jsis"
);
export const agileGetFeaturesForBoard = contractOf(
  "jira::agile::get-features-for-board"
);
export const agileToggleFeatures = contractOf("jira::agile::toggle-features");
export const agileGetIssuesForBoard = contractOf(
  "jira::agile::get-issues-for-board"
);
export const agileMoveIssuesToBoard = contractOf(
  "jira::agile::move-issues-to-board"
);
export const agileGetIssuesForBoardJsis = contractOf(
  "jira::agile::get-issues-for-board-jsis"
);
export const agileGetApproximateIssueCountForBoard = contractOf(
  "jira::agile::get-approximate-issue-count-for-board"
);
export const agileGetProjects = contractOf("jira::agile::get-projects");
export const agileGetProjectsFull = contractOf(
  "jira::agile::get-projects-full"
);
export const agileGetBoardPropertyKeys = contractOf(
  "jira::agile::get-board-property-keys"
);
export const agileGetBoardProperty = contractOf(
  "jira::agile::get-board-property"
);
export const agileSetBoardProperty = contractOf(
  "jira::agile::set-board-property"
);
export const agileDeleteBoardProperty = contractOf(
  "jira::agile::delete-board-property"
);
export const agileGetAllQuickFilters = contractOf(
  "jira::agile::get-all-quick-filters"
);
export const agileGetQuickFilter = contractOf("jira::agile::get-quick-filter");
export const agileGetReportsForBoard = contractOf(
  "jira::agile::get-reports-for-board"
);
export const agileGetAllSprints = contractOf("jira::agile::get-all-sprints");
export const agileGetBoardIssuesForSprint = contractOf(
  "jira::agile::get-board-issues-for-sprint"
);
export const agileGetBoardIssuesForSprintJsis = contractOf(
  "jira::agile::get-board-issues-for-sprint-jsis"
);
export const agileGetAllVersions = contractOf("jira::agile::get-all-versions");
export const agileGetIssuesWithoutEpic = contractOf(
  "jira::agile::get-issues-without-epic"
);
export const agileRemoveIssuesFromEpic = contractOf(
  "jira::agile::remove-issues-from-epic"
);
export const agileGetIssuesWithoutEpicJsis = contractOf(
  "jira::agile::get-issues-without-epic-jsis"
);
export const agileGetEpic = contractOf("jira::agile::get-epic");
export const agilePartiallyUpdateEpic = contractOf(
  "jira::agile::partially-update-epic"
);
export const agileGetIssuesForEpic = contractOf(
  "jira::agile::get-issues-for-epic"
);
export const agileMoveIssuesToEpic = contractOf(
  "jira::agile::move-issues-to-epic"
);
export const agileGetIssuesForEpicJsis = contractOf(
  "jira::agile::get-issues-for-epic-jsis"
);
export const agileRankEpics = contractOf("jira::agile::rank-epics");
export const agileRankIssues = contractOf("jira::agile::rank-issues");
export const agileGetIssue = contractOf("jira::agile::get-issue");
export const agileGetIssueEstimationForBoard = contractOf(
  "jira::agile::get-issue-estimation-for-board"
);
export const agileEstimateIssueForBoard = contractOf(
  "jira::agile::estimate-issue-for-board"
);
export const agileCreateSprint = contractOf("jira::agile::create-sprint");
export const agileGetSprint = contractOf("jira::agile::get-sprint");
export const agilePartiallyUpdateSprint = contractOf(
  "jira::agile::partially-update-sprint"
);
export const agileUpdateSprint = contractOf("jira::agile::update-sprint");
export const agileDeleteSprint = contractOf("jira::agile::delete-sprint");
export const agileGetIssuesForSprint = contractOf(
  "jira::agile::get-issues-for-sprint"
);
export const agileMoveIssuesToSprintAndRank = contractOf(
  "jira::agile::move-issues-to-sprint-and-rank"
);
export const agileGetIssuesForSprintJsis = contractOf(
  "jira::agile::get-issues-for-sprint-jsis"
);
export const agileGetPropertiesKeys = contractOf(
  "jira::agile::get-properties-keys"
);
export const agileGetProperty = contractOf("jira::agile::get-property");
export const agileSetProperty = contractOf("jira::agile::set-property");
export const agileDeleteProperty = contractOf("jira::agile::delete-property");
export const agileSwapSprint = contractOf("jira::agile::swap-sprint");
export const agileStoreDevelopmentInformation = contractOf(
  "jira::agile::store-development-information"
);
export const agileGetRepository = contractOf("jira::agile::get-repository");
export const agileDeleteRepository = contractOf(
  "jira::agile::delete-repository"
);
export const agileDeleteByProperties = contractOf(
  "jira::agile::delete-by-properties"
);
export const agileExistsByProperties = contractOf(
  "jira::agile::exists-by-properties"
);
export const agileDeleteEntity = contractOf("jira::agile::delete-entity");
export const agileSubmitFeatureFlags = contractOf(
  "jira::agile::submit-feature-flags"
);
export const agileDeleteFeatureFlagsByProperty = contractOf(
  "jira::agile::delete-feature-flags-by-property"
);
export const agileGetFeatureFlagById = contractOf(
  "jira::agile::get-feature-flag-by-id"
);
export const agileDeleteFeatureFlagById = contractOf(
  "jira::agile::delete-feature-flag-by-id"
);
export const agileSubmitDeployments = contractOf(
  "jira::agile::submit-deployments"
);
export const agileDeleteDeploymentsByProperty = contractOf(
  "jira::agile::delete-deployments-by-property"
);
export const agileGetDeploymentByKey = contractOf(
  "jira::agile::get-deployment-by-key"
);
export const agileDeleteDeploymentByKey = contractOf(
  "jira::agile::delete-deployment-by-key"
);
export const agileGetDeploymentGatingStatusByKey = contractOf(
  "jira::agile::get-deployment-gating-status-by-key"
);
export const agileSubmitBuilds = contractOf("jira::agile::submit-builds");
export const agileDeleteBuildsByProperty = contractOf(
  "jira::agile::delete-builds-by-property"
);
export const agileGetBuildByKey = contractOf("jira::agile::get-build-by-key");
export const agileDeleteBuildByKey = contractOf(
  "jira::agile::delete-build-by-key"
);
export const agileSubmitRemoteLinks = contractOf(
  "jira::agile::submit-remote-links"
);
export const agileDeleteRemoteLinksByProperty = contractOf(
  "jira::agile::delete-remote-links-by-property"
);
export const agileGetRemoteLinkById = contractOf(
  "jira::agile::get-remote-link-by-id"
);
export const agileDeleteRemoteLinkById = contractOf(
  "jira::agile::delete-remote-link-by-id"
);
export const agileSubmitWorkspaces = contractOf(
  "jira::agile::submit-workspaces"
);
export const agileDeleteLinkedWorkspaces = contractOf(
  "jira::agile::delete-linked-workspaces"
);
export const agileGetLinkedWorkspaces = contractOf(
  "jira::agile::get-linked-workspaces"
);
export const agileGetLinkedWorkspaceById = contractOf(
  "jira::agile::get-linked-workspace-by-id"
);
export const agileSubmitVulnerabilities = contractOf(
  "jira::agile::submit-vulnerabilities"
);
export const agileDeleteVulnerabilitiesByProperty = contractOf(
  "jira::agile::delete-vulnerabilities-by-property"
);
export const agileGetVulnerabilityById = contractOf(
  "jira::agile::get-vulnerability-by-id"
);
export const agileDeleteVulnerabilityById = contractOf(
  "jira::agile::delete-vulnerability-by-id"
);
export const agileSubmitOperationsWorkspaces = contractOf(
  "jira::agile::submit-operations-workspaces"
);
export const agileDeleteWorkspaces = contractOf(
  "jira::agile::delete-workspaces"
);
export const agileGetWorkspaces = contractOf("jira::agile::get-workspaces");
export const agileSubmitEntity = contractOf("jira::agile::submit-entity");
export const agileDeleteEntityByProperty = contractOf(
  "jira::agile::delete-entity-by-property"
);
export const agileGetIncidentById = contractOf(
  "jira::agile::get-incident-by-id"
);
export const agileDeleteIncidentById = contractOf(
  "jira::agile::delete-incident-by-id"
);
export const agileGetReviewById = contractOf("jira::agile::get-review-by-id");
export const agileDeleteReviewById = contractOf(
  "jira::agile::delete-review-by-id"
);
export const agileSubmitComponents = contractOf(
  "jira::agile::submit-components"
);
export const agileDeleteComponentsByProperty = contractOf(
  "jira::agile::delete-components-by-property"
);
export const agileGetComponentById = contractOf(
  "jira::agile::get-component-by-id"
);
export const agileDeleteComponentById = contractOf(
  "jira::agile::delete-component-by-id"
);

export const describeAgileCreateBoard = lineOf(
  "jira::agile::create-board::describe"
);
export const describeAgileCreateSprint = lineOf(
  "jira::agile::create-sprint::describe"
);
export const describeAgileDeleteBoard = lineOf(
  "jira::agile::delete-board::describe"
);
export const describeAgileDeleteSprint = lineOf(
  "jira::agile::delete-sprint::describe"
);
export const describeAgileEstimateIssueForBoard = lineOf(
  "jira::agile::estimate-issue-for-board::describe"
);
export const describeAgileMoveIssuesToBacklog = lineOf(
  "jira::agile::move-issues-to-backlog::describe"
);
export const describeAgileMoveIssuesToBacklogForBoard = lineOf(
  "jira::agile::move-issues-to-backlog-for-board::describe"
);
export const describeAgileMoveIssuesToBoard = lineOf(
  "jira::agile::move-issues-to-board::describe"
);
export const describeAgileMoveIssuesToEpic = lineOf(
  "jira::agile::move-issues-to-epic::describe"
);
export const describeAgileMoveIssuesToSprintAndRank = lineOf(
  "jira::agile::move-issues-to-sprint-and-rank::describe"
);
export const describeAgilePartiallyUpdateEpic = lineOf(
  "jira::agile::partially-update-epic::describe"
);
export const describeAgilePartiallyUpdateSprint = lineOf(
  "jira::agile::partially-update-sprint::describe"
);
export const describeAgileRankEpics = lineOf(
  "jira::agile::rank-epics::describe"
);
export const describeAgileRankIssues = lineOf(
  "jira::agile::rank-issues::describe"
);
export const describeAgileRemoveIssuesFromEpic = lineOf(
  "jira::agile::remove-issues-from-epic::describe"
);
export const describeAgileSwapSprint = lineOf(
  "jira::agile::swap-sprint::describe"
);
export const describeAgileToggleFeatures = lineOf(
  "jira::agile::toggle-features::describe"
);
export const describeAgileUpdateSprint = lineOf(
  "jira::agile::update-sprint::describe"
);
export const describeApiAddActorUsers = lineOf(
  "jira::api::add-actor-users::describe"
);
export const describeApiAddAttachment = lineOf(
  "jira::api::add-attachment::describe"
);
export const describeApiAddComment = lineOf("jira::api::add-comment::describe");
export const describeApiAddGadget = lineOf("jira::api::add-gadget::describe");
export const describeApiAddSharePermission = lineOf(
  "jira::api::add-share-permission::describe"
);
export const describeApiAddVote = lineOf("jira::api::add-vote::describe");
export const describeApiAddWatcher = lineOf("jira::api::add-watcher::describe");
export const describeApiAddWorklog = lineOf("jira::api::add-worklog::describe");
export const describeApiArchiveIssues = lineOf(
  "jira::api::archive-issues::describe"
);
export const describeApiArchivePlan = lineOf(
  "jira::api::archive-plan::describe"
);
export const describeApiArchiveProject = lineOf(
  "jira::api::archive-project::describe"
);
export const describeApiAssignIssue = lineOf(
  "jira::api::assign-issue::describe"
);
export const describeApiBulkDeleteWorklogs = lineOf(
  "jira::api::bulk-delete-worklogs::describe"
);
export const describeApiBulkEditDashboards = lineOf(
  "jira::api::bulk-edit-dashboards::describe"
);
export const describeApiBulkMoveWorklogs = lineOf(
  "jira::api::bulk-move-worklogs::describe"
);
export const describeApiCancelTask = lineOf("jira::api::cancel-task::describe");
export const describeApiChangeFilterOwner = lineOf(
  "jira::api::change-filter-owner::describe"
);
export const describeApiCopyDashboard = lineOf(
  "jira::api::copy-dashboard::describe"
);
export const describeApiCreateComponent = lineOf(
  "jira::api::create-component::describe"
);
export const describeApiCreateCustomFieldOption = lineOf(
  "jira::api::create-custom-field-option::describe"
);
export const describeApiCreateDashboard = lineOf(
  "jira::api::create-dashboard::describe"
);
export const describeApiCreateFilter = lineOf(
  "jira::api::create-filter::describe"
);
export const describeApiCreateIssue = lineOf(
  "jira::api::create-issue::describe"
);
export const describeApiCreateIssues = lineOf(
  "jira::api::create-issues::describe"
);
export const describeApiCreateOrUpdateRemoteIssueLink = lineOf(
  "jira::api::create-or-update-remote-issue-link::describe"
);
export const describeApiCreatePlan = lineOf("jira::api::create-plan::describe");
export const describeApiCreatePlanOnlyTeam = lineOf(
  "jira::api::create-plan-only-team::describe"
);
export const describeApiCreateProject = lineOf(
  "jira::api::create-project::describe"
);
export const describeApiCreateProjectCategory = lineOf(
  "jira::api::create-project-category::describe"
);
export const describeApiCreateRelatedWork = lineOf(
  "jira::api::create-related-work::describe"
);
export const describeApiCreateVersion = lineOf(
  "jira::api::create-version::describe"
);
export const describeApiDeleteActor = lineOf(
  "jira::api::delete-actor::describe"
);
export const describeApiDeleteAndReplaceVersion = lineOf(
  "jira::api::delete-and-replace-version::describe"
);
export const describeApiDeleteComment = lineOf(
  "jira::api::delete-comment::describe"
);
export const describeApiDeleteComponent = lineOf(
  "jira::api::delete-component::describe"
);
export const describeApiDeleteDashboard = lineOf(
  "jira::api::delete-dashboard::describe"
);
export const describeApiDeleteFilter = lineOf(
  "jira::api::delete-filter::describe"
);
export const describeApiDeleteIssue = lineOf(
  "jira::api::delete-issue::describe"
);
export const describeApiDeleteIssueLink = lineOf(
  "jira::api::delete-issue-link::describe"
);
export const describeApiDeletePlanOnlyTeam = lineOf(
  "jira::api::delete-plan-only-team::describe"
);
export const describeApiDeleteProject = lineOf(
  "jira::api::delete-project::describe"
);
export const describeApiDeleteProjectAsynchronously = lineOf(
  "jira::api::delete-project-asynchronously::describe"
);
export const describeApiDeleteRelatedWork = lineOf(
  "jira::api::delete-related-work::describe"
);
export const describeApiDeleteRemoteIssueLinkByGlobalId = lineOf(
  "jira::api::delete-remote-issue-link-by-global-id::describe"
);
export const describeApiDeleteRemoteIssueLinkById = lineOf(
  "jira::api::delete-remote-issue-link-by-id::describe"
);
export const describeApiDeleteSharePermission = lineOf(
  "jira::api::delete-share-permission::describe"
);
export const describeApiDeleteVersion = lineOf(
  "jira::api::delete-version::describe"
);
export const describeApiDeleteWebhookById = lineOf(
  "jira::api::delete-webhook-by-id::describe"
);
export const describeApiDeleteWorklog = lineOf(
  "jira::api::delete-worklog::describe"
);
export const describeApiDoTransition = lineOf(
  "jira::api::do-transition::describe"
);
export const describeApiDuplicatePlan = lineOf(
  "jira::api::duplicate-plan::describe"
);
export const describeApiEditIssue = lineOf("jira::api::edit-issue::describe");
export const describeApiLinkIssues = lineOf("jira::api::link-issues::describe");
export const describeApiMergeVersions = lineOf(
  "jira::api::merge-versions::describe"
);
export const describeApiMoveVersion = lineOf(
  "jira::api::move-version::describe"
);
export const describeApiNotify = lineOf("jira::api::notify::describe");
export const describeApiRefreshWebhooks = lineOf(
  "jira::api::refresh-webhooks::describe"
);
export const describeApiRegisterDynamicWebhooks = lineOf(
  "jira::api::register-dynamic-webhooks::describe"
);
export const describeApiRemoveAttachment = lineOf(
  "jira::api::remove-attachment::describe"
);
export const describeApiRemoveGadget = lineOf(
  "jira::api::remove-gadget::describe"
);
export const describeApiRemoveProjectCategory = lineOf(
  "jira::api::remove-project-category::describe"
);
export const describeApiRemoveTemplate = lineOf(
  "jira::api::remove-template::describe"
);
export const describeApiRemoveVote = lineOf("jira::api::remove-vote::describe");
export const describeApiRemoveWatcher = lineOf(
  "jira::api::remove-watcher::describe"
);
export const describeApiReorderCustomFieldOptions = lineOf(
  "jira::api::reorder-custom-field-options::describe"
);
export const describeApiResetColumns = lineOf(
  "jira::api::reset-columns::describe"
);
export const describeApiRestore = lineOf("jira::api::restore::describe");
export const describeApiSaveTemplate = lineOf(
  "jira::api::save-template::describe"
);
export const describeApiSetActors = lineOf("jira::api::set-actors::describe");
export const describeApiSetBanner = lineOf("jira::api::set-banner::describe");
export const describeApiSetColumns = lineOf("jira::api::set-columns::describe");
export const describeApiSetDefaultShareScope = lineOf(
  "jira::api::set-default-share-scope::describe"
);
export const describeApiSubmitBulkDelete = lineOf(
  "jira::api::submit-bulk-delete::describe"
);
export const describeApiSubmitBulkEdit = lineOf(
  "jira::api::submit-bulk-edit::describe"
);
export const describeApiSubmitBulkMove = lineOf(
  "jira::api::submit-bulk-move::describe"
);
export const describeApiSubmitBulkTransition = lineOf(
  "jira::api::submit-bulk-transition::describe"
);
export const describeApiToggleFeatureForProject = lineOf(
  "jira::api::toggle-feature-for-project::describe"
);
export const describeApiTrashPlan = lineOf("jira::api::trash-plan::describe");
export const describeApiUnarchiveIssues = lineOf(
  "jira::api::unarchive-issues::describe"
);
export const describeApiUpdateComment = lineOf(
  "jira::api::update-comment::describe"
);
export const describeApiUpdateComponent = lineOf(
  "jira::api::update-component::describe"
);
export const describeApiUpdateCustomFieldOption = lineOf(
  "jira::api::update-custom-field-option::describe"
);
export const describeApiUpdateDashboard = lineOf(
  "jira::api::update-dashboard::describe"
);
export const describeApiUpdateFilter = lineOf(
  "jira::api::update-filter::describe"
);
export const describeApiUpdateGadget = lineOf(
  "jira::api::update-gadget::describe"
);
export const describeApiUpdateProject = lineOf(
  "jira::api::update-project::describe"
);
export const describeApiUpdateProjectCategory = lineOf(
  "jira::api::update-project-category::describe"
);
export const describeApiUpdateProjectEmail = lineOf(
  "jira::api::update-project-email::describe"
);
export const describeApiUpdateRelatedWork = lineOf(
  "jira::api::update-related-work::describe"
);
export const describeApiUpdateRemoteIssueLink = lineOf(
  "jira::api::update-remote-issue-link::describe"
);
export const describeApiUpdateVersion = lineOf(
  "jira::api::update-version::describe"
);
export const describeApiUpdateWorklog = lineOf(
  "jira::api::update-worklog::describe"
);
export const describeRefused = lineOf("jira::refused::describe");
