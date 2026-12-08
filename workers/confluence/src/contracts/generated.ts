// Written by scripts/contracts.ts (pnpm --filter confluence contracts); do not edit. One export
// per operation of Atlassian's Confluence v2 and v1 documents, named for its function:
// confluence::api::get-page-by-id is apiGetPageById, confluence::api-v1::move-page apiV1MovePage.
import { contractOf } from "../api.ts";

export const apiGetPageRestrictionState = contractOf(
  "confluence::api::get-page-restriction-state"
);
export const apiSetPageRestrictionState = contractOf(
  "confluence::api::set-page-restriction-state"
);
export const apiGetBlogPostRestrictionState = contractOf(
  "confluence::api::get-blog-post-restriction-state"
);
export const apiSetBlogPostRestrictionState = contractOf(
  "confluence::api::set-blog-post-restriction-state"
);
export const apiGetDatabaseRestrictionState = contractOf(
  "confluence::api::get-database-restriction-state"
);
export const apiSetDatabaseRestrictionState = contractOf(
  "confluence::api::set-database-restriction-state"
);
export const apiGetWhiteboardRestrictionState = contractOf(
  "confluence::api::get-whiteboard-restriction-state"
);
export const apiSetWhiteboardRestrictionState = contractOf(
  "confluence::api::set-whiteboard-restriction-state"
);
export const apiGetFolderRestrictionState = contractOf(
  "confluence::api::get-folder-restriction-state"
);
export const apiSetFolderRestrictionState = contractOf(
  "confluence::api::set-folder-restriction-state"
);
export const apiGetPagePermissions = contractOf(
  "confluence::api::get-page-permissions"
);
export const apiAddPagePermissions = contractOf(
  "confluence::api::add-page-permissions"
);
export const apiSetPagePermissions = contractOf(
  "confluence::api::set-page-permissions"
);
export const apiDeletePagePermissions = contractOf(
  "confluence::api::delete-page-permissions"
);
export const apiGetBlogPostPermissions = contractOf(
  "confluence::api::get-blog-post-permissions"
);
export const apiAddBlogPostPermissions = contractOf(
  "confluence::api::add-blog-post-permissions"
);
export const apiSetBlogPostPermissions = contractOf(
  "confluence::api::set-blog-post-permissions"
);
export const apiDeleteBlogPostPermissions = contractOf(
  "confluence::api::delete-blog-post-permissions"
);
export const apiGetDatabasePermissions = contractOf(
  "confluence::api::get-database-permissions"
);
export const apiAddDatabasePermissions = contractOf(
  "confluence::api::add-database-permissions"
);
export const apiSetDatabasePermissions = contractOf(
  "confluence::api::set-database-permissions"
);
export const apiDeleteDatabasePermissions = contractOf(
  "confluence::api::delete-database-permissions"
);
export const apiGetWhiteboardPermissions = contractOf(
  "confluence::api::get-whiteboard-permissions"
);
export const apiAddWhiteboardPermissions = contractOf(
  "confluence::api::add-whiteboard-permissions"
);
export const apiSetWhiteboardPermissions = contractOf(
  "confluence::api::set-whiteboard-permissions"
);
export const apiDeleteWhiteboardPermissions = contractOf(
  "confluence::api::delete-whiteboard-permissions"
);
export const apiGetFolderPermissions = contractOf(
  "confluence::api::get-folder-permissions"
);
export const apiAddFolderPermissions = contractOf(
  "confluence::api::add-folder-permissions"
);
export const apiSetFolderPermissions = contractOf(
  "confluence::api::set-folder-permissions"
);
export const apiDeleteFolderPermissions = contractOf(
  "confluence::api::delete-folder-permissions"
);
export const apiGetAttachments = contractOf("confluence::api::get-attachments");
export const apiGetAttachmentById = contractOf(
  "confluence::api::get-attachment-by-id"
);
export const apiDeleteAttachment = contractOf(
  "confluence::api::delete-attachment"
);
export const apiGetAttachmentLabels = contractOf(
  "confluence::api::get-attachment-labels"
);
export const apiGetAttachmentOperations = contractOf(
  "confluence::api::get-attachment-operations"
);
export const apiGetAttachmentContentProperties = contractOf(
  "confluence::api::get-attachment-content-properties"
);
export const apiCreateAttachmentProperty = contractOf(
  "confluence::api::create-attachment-property"
);
export const apiGetAttachmentContentPropertiesById = contractOf(
  "confluence::api::get-attachment-content-properties-by-id"
);
export const apiUpdateAttachmentPropertyById = contractOf(
  "confluence::api::update-attachment-property-by-id"
);
export const apiDeleteAttachmentPropertyById = contractOf(
  "confluence::api::delete-attachment-property-by-id"
);
export const apiGetAttachmentVersions = contractOf(
  "confluence::api::get-attachment-versions"
);
export const apiGetAttachmentVersionDetails = contractOf(
  "confluence::api::get-attachment-version-details"
);
export const apiGetAttachmentComments = contractOf(
  "confluence::api::get-attachment-comments"
);
export const apiGetBlogPosts = contractOf("confluence::api::get-blog-posts");
export const apiCreateBlogPost = contractOf(
  "confluence::api::create-blog-post"
);
export const apiGetBlogPostById = contractOf(
  "confluence::api::get-blog-post-by-id"
);
export const apiUpdateBlogPost = contractOf(
  "confluence::api::update-blog-post"
);
export const apiDeleteBlogPost = contractOf(
  "confluence::api::delete-blog-post"
);
export const apiGetBlogpostAttachments = contractOf(
  "confluence::api::get-blogpost-attachments"
);
export const apiGetCustomContentByTypeInBlogPost = contractOf(
  "confluence::api::get-custom-content-by-type-in-blog-post"
);
export const apiGetBlogPostLabels = contractOf(
  "confluence::api::get-blog-post-labels"
);
export const apiGetBlogPostLikeCount = contractOf(
  "confluence::api::get-blog-post-like-count"
);
export const apiGetBlogPostLikeUsers = contractOf(
  "confluence::api::get-blog-post-like-users"
);
export const apiGetBlogpostContentProperties = contractOf(
  "confluence::api::get-blogpost-content-properties"
);
export const apiCreateBlogpostProperty = contractOf(
  "confluence::api::create-blogpost-property"
);
export const apiGetBlogpostContentPropertiesById = contractOf(
  "confluence::api::get-blogpost-content-properties-by-id"
);
export const apiUpdateBlogpostPropertyById = contractOf(
  "confluence::api::update-blogpost-property-by-id"
);
export const apiDeleteBlogpostPropertyById = contractOf(
  "confluence::api::delete-blogpost-property-by-id"
);
export const apiGetBlogPostOperations = contractOf(
  "confluence::api::get-blog-post-operations"
);
export const apiGetBlogPostVersions = contractOf(
  "confluence::api::get-blog-post-versions"
);
export const apiGetBlogPostVersionDetails = contractOf(
  "confluence::api::get-blog-post-version-details"
);
export const apiConvertContentIdsToContentTypes = contractOf(
  "confluence::api::convert-content-ids-to-content-types"
);
export const apiGetCustomContentByType = contractOf(
  "confluence::api::get-custom-content-by-type"
);
export const apiCreateCustomContent = contractOf(
  "confluence::api::create-custom-content"
);
export const apiGetCustomContentById = contractOf(
  "confluence::api::get-custom-content-by-id"
);
export const apiUpdateCustomContent = contractOf(
  "confluence::api::update-custom-content"
);
export const apiDeleteCustomContent = contractOf(
  "confluence::api::delete-custom-content"
);
export const apiGetCustomContentAttachments = contractOf(
  "confluence::api::get-custom-content-attachments"
);
export const apiGetCustomContentComments = contractOf(
  "confluence::api::get-custom-content-comments"
);
export const apiGetCustomContentLabels = contractOf(
  "confluence::api::get-custom-content-labels"
);
export const apiGetCustomContentOperations = contractOf(
  "confluence::api::get-custom-content-operations"
);
export const apiGetCustomContentContentProperties = contractOf(
  "confluence::api::get-custom-content-content-properties"
);
export const apiCreateCustomContentProperty = contractOf(
  "confluence::api::create-custom-content-property"
);
export const apiGetCustomContentContentPropertiesById = contractOf(
  "confluence::api::get-custom-content-content-properties-by-id"
);
export const apiUpdateCustomContentPropertyById = contractOf(
  "confluence::api::update-custom-content-property-by-id"
);
export const apiDeleteCustomContentPropertyById = contractOf(
  "confluence::api::delete-custom-content-property-by-id"
);
export const apiGetLabels = contractOf("confluence::api::get-labels");
export const apiGetLabelAttachments = contractOf(
  "confluence::api::get-label-attachments"
);
export const apiGetLabelBlogPosts = contractOf(
  "confluence::api::get-label-blog-posts"
);
export const apiGetLabelPages = contractOf("confluence::api::get-label-pages");
export const apiGetPages = contractOf("confluence::api::get-pages");
export const apiCreatePage = contractOf("confluence::api::create-page");
export const apiGetPageById = contractOf("confluence::api::get-page-by-id");
export const apiUpdatePage = contractOf("confluence::api::update-page");
export const apiDeletePage = contractOf("confluence::api::delete-page");
export const apiGetPageAttachments = contractOf(
  "confluence::api::get-page-attachments"
);
export const apiGetCustomContentByTypeInPage = contractOf(
  "confluence::api::get-custom-content-by-type-in-page"
);
export const apiGetPageLabels = contractOf("confluence::api::get-page-labels");
export const apiGetPageLikeCount = contractOf(
  "confluence::api::get-page-like-count"
);
export const apiGetPageLikeUsers = contractOf(
  "confluence::api::get-page-like-users"
);
export const apiGetPageOperations = contractOf(
  "confluence::api::get-page-operations"
);
export const apiGetPageContentProperties = contractOf(
  "confluence::api::get-page-content-properties"
);
export const apiCreatePageProperty = contractOf(
  "confluence::api::create-page-property"
);
export const apiGetPageContentPropertiesById = contractOf(
  "confluence::api::get-page-content-properties-by-id"
);
export const apiUpdatePagePropertyById = contractOf(
  "confluence::api::update-page-property-by-id"
);
export const apiDeletePagePropertyById = contractOf(
  "confluence::api::delete-page-property-by-id"
);
export const apiPostRedactPage = contractOf(
  "confluence::api::post-redact-page"
);
export const apiPostRedactBlog = contractOf(
  "confluence::api::post-redact-blog"
);
export const apiUpdatePageTitle = contractOf(
  "confluence::api::update-page-title"
);
export const apiGetPageVersions = contractOf(
  "confluence::api::get-page-versions"
);
export const apiCreateWhiteboard = contractOf(
  "confluence::api::create-whiteboard"
);
export const apiGetWhiteboardById = contractOf(
  "confluence::api::get-whiteboard-by-id"
);
export const apiDeleteWhiteboard = contractOf(
  "confluence::api::delete-whiteboard"
);
export const apiGetWhiteboardContentProperties = contractOf(
  "confluence::api::get-whiteboard-content-properties"
);
export const apiCreateWhiteboardProperty = contractOf(
  "confluence::api::create-whiteboard-property"
);
export const apiGetWhiteboardContentPropertiesById = contractOf(
  "confluence::api::get-whiteboard-content-properties-by-id"
);
export const apiUpdateWhiteboardPropertyById = contractOf(
  "confluence::api::update-whiteboard-property-by-id"
);
export const apiDeleteWhiteboardPropertyById = contractOf(
  "confluence::api::delete-whiteboard-property-by-id"
);
export const apiGetWhiteboardOperations = contractOf(
  "confluence::api::get-whiteboard-operations"
);
export const apiGetWhiteboardDirectChildren = contractOf(
  "confluence::api::get-whiteboard-direct-children"
);
export const apiGetWhiteboardDescendants = contractOf(
  "confluence::api::get-whiteboard-descendants"
);
export const apiGetWhiteboardAncestors = contractOf(
  "confluence::api::get-whiteboard-ancestors"
);
export const apiCreateDatabase = contractOf("confluence::api::create-database");
export const apiGetDatabaseById = contractOf(
  "confluence::api::get-database-by-id"
);
export const apiDeleteDatabase = contractOf("confluence::api::delete-database");
export const apiGetDatabaseContentProperties = contractOf(
  "confluence::api::get-database-content-properties"
);
export const apiCreateDatabaseProperty = contractOf(
  "confluence::api::create-database-property"
);
export const apiGetDatabaseContentPropertiesById = contractOf(
  "confluence::api::get-database-content-properties-by-id"
);
export const apiUpdateDatabasePropertyById = contractOf(
  "confluence::api::update-database-property-by-id"
);
export const apiDeleteDatabasePropertyById = contractOf(
  "confluence::api::delete-database-property-by-id"
);
export const apiGetDatabaseOperations = contractOf(
  "confluence::api::get-database-operations"
);
export const apiGetDatabaseDirectChildren = contractOf(
  "confluence::api::get-database-direct-children"
);
export const apiGetDatabaseDescendants = contractOf(
  "confluence::api::get-database-descendants"
);
export const apiGetDatabaseAncestors = contractOf(
  "confluence::api::get-database-ancestors"
);
export const apiGetDatabaseFields = contractOf(
  "confluence::api::get-database-fields"
);
export const apiGetDatabaseViews = contractOf(
  "confluence::api::get-database-views"
);
export const apiGetDatabaseEntries = contractOf(
  "confluence::api::get-database-entries"
);
export const apiGetDatabaseEntryById = contractOf(
  "confluence::api::get-database-entry-by-id"
);
export const apiCreateSmartLink = contractOf(
  "confluence::api::create-smart-link"
);
export const apiGetSmartLinkById = contractOf(
  "confluence::api::get-smart-link-by-id"
);
export const apiDeleteSmartLink = contractOf(
  "confluence::api::delete-smart-link"
);
export const apiGetSmartLinkContentProperties = contractOf(
  "confluence::api::get-smart-link-content-properties"
);
export const apiCreateSmartLinkProperty = contractOf(
  "confluence::api::create-smart-link-property"
);
export const apiGetSmartLinkContentPropertiesById = contractOf(
  "confluence::api::get-smart-link-content-properties-by-id"
);
export const apiUpdateSmartLinkPropertyById = contractOf(
  "confluence::api::update-smart-link-property-by-id"
);
export const apiDeleteSmartLinkPropertyById = contractOf(
  "confluence::api::delete-smart-link-property-by-id"
);
export const apiGetSmartLinkOperations = contractOf(
  "confluence::api::get-smart-link-operations"
);
export const apiGetSmartLinkDirectChildren = contractOf(
  "confluence::api::get-smart-link-direct-children"
);
export const apiGetSmartLinkDescendants = contractOf(
  "confluence::api::get-smart-link-descendants"
);
export const apiGetSmartLinkAncestors = contractOf(
  "confluence::api::get-smart-link-ancestors"
);
export const apiCreateFolder = contractOf("confluence::api::create-folder");
export const apiGetFolderById = contractOf("confluence::api::get-folder-by-id");
export const apiDeleteFolder = contractOf("confluence::api::delete-folder");
export const apiGetFolderContentProperties = contractOf(
  "confluence::api::get-folder-content-properties"
);
export const apiCreateFolderProperty = contractOf(
  "confluence::api::create-folder-property"
);
export const apiGetFolderContentPropertiesById = contractOf(
  "confluence::api::get-folder-content-properties-by-id"
);
export const apiUpdateFolderPropertyById = contractOf(
  "confluence::api::update-folder-property-by-id"
);
export const apiDeleteFolderPropertyById = contractOf(
  "confluence::api::delete-folder-property-by-id"
);
export const apiGetFolderOperations = contractOf(
  "confluence::api::get-folder-operations"
);
export const apiGetFolderDirectChildren = contractOf(
  "confluence::api::get-folder-direct-children"
);
export const apiGetFolderDescendants = contractOf(
  "confluence::api::get-folder-descendants"
);
export const apiGetFolderAncestors = contractOf(
  "confluence::api::get-folder-ancestors"
);
export const apiGetPageVersionDetails = contractOf(
  "confluence::api::get-page-version-details"
);
export const apiGetCustomContentVersions = contractOf(
  "confluence::api::get-custom-content-versions"
);
export const apiGetCustomContentVersionDetails = contractOf(
  "confluence::api::get-custom-content-version-details"
);
export const apiGetSpaces = contractOf("confluence::api::get-spaces");
export const apiCreateSpace = contractOf("confluence::api::create-space");
export const apiGetSpaceById = contractOf("confluence::api::get-space-by-id");
export const apiGetBlogPostsInSpace = contractOf(
  "confluence::api::get-blog-posts-in-space"
);
export const apiGetSpaceLabels = contractOf(
  "confluence::api::get-space-labels"
);
export const apiGetSpaceContentLabels = contractOf(
  "confluence::api::get-space-content-labels"
);
export const apiGetCustomContentByTypeInSpace = contractOf(
  "confluence::api::get-custom-content-by-type-in-space"
);
export const apiGetSpaceOperations = contractOf(
  "confluence::api::get-space-operations"
);
export const apiGetPagesInSpace = contractOf(
  "confluence::api::get-pages-in-space"
);
export const apiGetSpaceProperties = contractOf(
  "confluence::api::get-space-properties"
);
export const apiCreateSpaceProperty = contractOf(
  "confluence::api::create-space-property"
);
export const apiGetSpacePropertyById = contractOf(
  "confluence::api::get-space-property-by-id"
);
export const apiUpdateSpacePropertyById = contractOf(
  "confluence::api::update-space-property-by-id"
);
export const apiDeleteSpacePropertyById = contractOf(
  "confluence::api::delete-space-property-by-id"
);
export const apiGetSpacePermissionsAssignments = contractOf(
  "confluence::api::get-space-permissions-assignments"
);
export const apiGetAvailableSpacePermissions = contractOf(
  "confluence::api::get-available-space-permissions"
);
export const apiListSpacePermissionCombinations = contractOf(
  "confluence::api::list-space-permission-combinations"
);
export const apiGenerateSpacePermissionCombinations = contractOf(
  "confluence::api::generate-space-permission-combinations"
);
export const apiBulkAssignSpacePermissionRoles = contractOf(
  "confluence::api::bulk-assign-space-permission-roles"
);
export const apiBulkRemoveSpacePermissionAccess = contractOf(
  "confluence::api::bulk-remove-space-permission-access"
);
export const apiGetSpacePermissionTransitionTaskStatus = contractOf(
  "confluence::api::get-space-permission-transition-task-status"
);
export const apiGetAvailableSpaceRoles = contractOf(
  "confluence::api::get-available-space-roles"
);
export const apiCreateSpaceRole = contractOf(
  "confluence::api::create-space-role"
);
export const apiGetSpaceRolesById = contractOf(
  "confluence::api::get-space-roles-by-id"
);
export const apiUpdateSpaceRole = contractOf(
  "confluence::api::update-space-role"
);
export const apiDeleteSpaceRole = contractOf(
  "confluence::api::delete-space-role"
);
export const apiGetSpaceRoleMode = contractOf(
  "confluence::api::get-space-role-mode"
);
export const apiGetSpaceRoleAssignments = contractOf(
  "confluence::api::get-space-role-assignments"
);
export const apiSetSpaceRoleAssignments = contractOf(
  "confluence::api::set-space-role-assignments"
);
export const apiGetPageFooterComments = contractOf(
  "confluence::api::get-page-footer-comments"
);
export const apiGetPageInlineComments = contractOf(
  "confluence::api::get-page-inline-comments"
);
export const apiGetBlogPostFooterComments = contractOf(
  "confluence::api::get-blog-post-footer-comments"
);
export const apiGetBlogPostInlineComments = contractOf(
  "confluence::api::get-blog-post-inline-comments"
);
export const apiGetFooterComments = contractOf(
  "confluence::api::get-footer-comments"
);
export const apiCreateFooterComment = contractOf(
  "confluence::api::create-footer-comment"
);
export const apiGetFooterCommentById = contractOf(
  "confluence::api::get-footer-comment-by-id"
);
export const apiUpdateFooterComment = contractOf(
  "confluence::api::update-footer-comment"
);
export const apiDeleteFooterComment = contractOf(
  "confluence::api::delete-footer-comment"
);
export const apiGetFooterCommentChildren = contractOf(
  "confluence::api::get-footer-comment-children"
);
export const apiGetFooterLikeCount = contractOf(
  "confluence::api::get-footer-like-count"
);
export const apiGetFooterLikeUsers = contractOf(
  "confluence::api::get-footer-like-users"
);
export const apiGetFooterCommentOperations = contractOf(
  "confluence::api::get-footer-comment-operations"
);
export const apiGetFooterCommentVersions = contractOf(
  "confluence::api::get-footer-comment-versions"
);
export const apiGetFooterCommentVersionDetails = contractOf(
  "confluence::api::get-footer-comment-version-details"
);
export const apiGetInlineComments = contractOf(
  "confluence::api::get-inline-comments"
);
export const apiCreateInlineComment = contractOf(
  "confluence::api::create-inline-comment"
);
export const apiGetInlineCommentById = contractOf(
  "confluence::api::get-inline-comment-by-id"
);
export const apiUpdateInlineComment = contractOf(
  "confluence::api::update-inline-comment"
);
export const apiDeleteInlineComment = contractOf(
  "confluence::api::delete-inline-comment"
);
export const apiGetInlineCommentChildren = contractOf(
  "confluence::api::get-inline-comment-children"
);
export const apiGetInlineLikeCount = contractOf(
  "confluence::api::get-inline-like-count"
);
export const apiGetInlineLikeUsers = contractOf(
  "confluence::api::get-inline-like-users"
);
export const apiGetInlineCommentOperations = contractOf(
  "confluence::api::get-inline-comment-operations"
);
export const apiGetInlineCommentVersions = contractOf(
  "confluence::api::get-inline-comment-versions"
);
export const apiGetInlineCommentVersionDetails = contractOf(
  "confluence::api::get-inline-comment-version-details"
);
export const apiGetCommentContentProperties = contractOf(
  "confluence::api::get-comment-content-properties"
);
export const apiCreateCommentProperty = contractOf(
  "confluence::api::create-comment-property"
);
export const apiGetCommentContentPropertiesById = contractOf(
  "confluence::api::get-comment-content-properties-by-id"
);
export const apiUpdateCommentPropertyById = contractOf(
  "confluence::api::update-comment-property-by-id"
);
export const apiDeleteCommentPropertyById = contractOf(
  "confluence::api::delete-comment-property-by-id"
);
export const apiGetTasks = contractOf("confluence::api::get-tasks");
export const apiGetTaskById = contractOf("confluence::api::get-task-by-id");
export const apiUpdateTask = contractOf("confluence::api::update-task");
export const apiGetChildPages = contractOf("confluence::api::get-child-pages");
export const apiGetChildCustomContent = contractOf(
  "confluence::api::get-child-custom-content"
);
export const apiGetPageDirectChildren = contractOf(
  "confluence::api::get-page-direct-children"
);
export const apiGetPageAncestors = contractOf(
  "confluence::api::get-page-ancestors"
);
export const apiGetPageDescendants = contractOf(
  "confluence::api::get-page-descendants"
);
export const apiCreateBulkUserLookup = contractOf(
  "confluence::api::create-bulk-user-lookup"
);
export const apiCheckAccessByEmail = contractOf(
  "confluence::api::check-access-by-email"
);
export const apiInviteByEmail = contractOf("confluence::api::invite-by-email");
export const apiGetDataPolicyMetadata = contractOf(
  "confluence::api::get-data-policy-metadata"
);
export const apiGetDataPolicySpaces = contractOf(
  "confluence::api::get-data-policy-spaces"
);
export const apiGetClassificationLevels = contractOf(
  "confluence::api::get-classification-levels"
);
export const apiGetSpaceDefaultClassificationLevel = contractOf(
  "confluence::api::get-space-default-classification-level"
);
export const apiPutSpaceDefaultClassificationLevel = contractOf(
  "confluence::api::put-space-default-classification-level"
);
export const apiDeleteSpaceDefaultClassificationLevel = contractOf(
  "confluence::api::delete-space-default-classification-level"
);
export const apiGetPageClassificationLevel = contractOf(
  "confluence::api::get-page-classification-level"
);
export const apiPutPageClassificationLevel = contractOf(
  "confluence::api::put-page-classification-level"
);
export const apiPostPageClassificationLevel = contractOf(
  "confluence::api::post-page-classification-level"
);
export const apiGetBlogPostClassificationLevel = contractOf(
  "confluence::api::get-blog-post-classification-level"
);
export const apiPutBlogPostClassificationLevel = contractOf(
  "confluence::api::put-blog-post-classification-level"
);
export const apiPostBlogPostClassificationLevel = contractOf(
  "confluence::api::post-blog-post-classification-level"
);
export const apiGetWhiteboardClassificationLevel = contractOf(
  "confluence::api::get-whiteboard-classification-level"
);
export const apiPutWhiteboardClassificationLevel = contractOf(
  "confluence::api::put-whiteboard-classification-level"
);
export const apiPostWhiteboardClassificationLevel = contractOf(
  "confluence::api::post-whiteboard-classification-level"
);
export const apiGetDatabaseClassificationLevel = contractOf(
  "confluence::api::get-database-classification-level"
);
export const apiPutDatabaseClassificationLevel = contractOf(
  "confluence::api::put-database-classification-level"
);
export const apiPostDatabaseClassificationLevel = contractOf(
  "confluence::api::post-database-classification-level"
);
export const apiGetAttachmentThumbnailById = contractOf(
  "confluence::api::get-attachment-thumbnail-by-id"
);
export const apiV1GetAuditRecords = contractOf(
  "confluence::api-v1::get-audit-records"
);
export const apiV1CreateAuditRecord = contractOf(
  "confluence::api-v1::create-audit-record"
);
export const apiV1ExportAuditRecords = contractOf(
  "confluence::api-v1::export-audit-records"
);
export const apiV1GetRetentionPeriod = contractOf(
  "confluence::api-v1::get-retention-period"
);
export const apiV1SetRetentionPeriod = contractOf(
  "confluence::api-v1::set-retention-period"
);
export const apiV1GetAuditRecordsForTimePeriod = contractOf(
  "confluence::api-v1::get-audit-records-for-time-period"
);
export const apiV1ArchivePages = contractOf(
  "confluence::api-v1::archive-pages"
);
export const apiV1PublishLegacyDraft = contractOf(
  "confluence::api-v1::publish-legacy-draft"
);
export const apiV1PublishSharedDraft = contractOf(
  "confluence::api-v1::publish-shared-draft"
);
export const apiV1SearchContentByCql = contractOf(
  "confluence::api-v1::search-content-by-cql"
);
export const apiV1DeletePageTree = contractOf(
  "confluence::api-v1::delete-page-tree"
);
export const apiV1MovePage = contractOf("confluence::api-v1::move-page");
export const apiV1CreateAttachment = contractOf(
  "confluence::api-v1::create-attachment"
);
export const apiV1CreateOrUpdateAttachments = contractOf(
  "confluence::api-v1::create-or-update-attachments"
);
export const apiV1UpdateAttachmentProperties = contractOf(
  "confluence::api-v1::update-attachment-properties"
);
export const apiV1UpdateAttachmentData = contractOf(
  "confluence::api-v1::update-attachment-data"
);
export const apiV1DownloadAttatchment = contractOf(
  "confluence::api-v1::download-attatchment"
);
export const apiV1GetContentDescendants = contractOf(
  "confluence::api-v1::get-content-descendants"
);
export const apiV1GetDescendantsOfType = contractOf(
  "confluence::api-v1::get-descendants-of-type"
);
export const apiV1GetMacroBodyByMacroId = contractOf(
  "confluence::api-v1::get-macro-body-by-macro-id"
);
export const apiV1GetAndConvertMacroBodyByMacroId = contractOf(
  "confluence::api-v1::get-and-convert-macro-body-by-macro-id"
);
export const apiV1GetAndAsyncConvertMacroBodyByMacroId = contractOf(
  "confluence::api-v1::get-and-async-convert-macro-body-by-macro-id"
);
export const apiV1AddLabelsToContent = contractOf(
  "confluence::api-v1::add-labels-to-content"
);
export const apiV1RemoveLabelFromContentUsingQueryParameter = contractOf(
  "confluence::api-v1::remove-label-from-content-using-query-parameter"
);
export const apiV1RemoveLabelFromContent = contractOf(
  "confluence::api-v1::remove-label-from-content"
);
export const apiV1GetWatchesForPage = contractOf(
  "confluence::api-v1::get-watches-for-page"
);
export const apiV1GetWatchesForSpace = contractOf(
  "confluence::api-v1::get-watches-for-space"
);
export const apiV1CopyPageHierarchy = contractOf(
  "confluence::api-v1::copy-page-hierarchy"
);
export const apiV1CopyPage = contractOf("confluence::api-v1::copy-page");
export const apiV1CheckContentPermission = contractOf(
  "confluence::api-v1::check-content-permission"
);
export const apiV1GetRestrictions = contractOf(
  "confluence::api-v1::get-restrictions"
);
export const apiV1AddRestrictions = contractOf(
  "confluence::api-v1::add-restrictions"
);
export const apiV1UpdateRestrictions = contractOf(
  "confluence::api-v1::update-restrictions"
);
export const apiV1DeleteRestrictions = contractOf(
  "confluence::api-v1::delete-restrictions"
);
export const apiV1GetRestrictionsByOperation = contractOf(
  "confluence::api-v1::get-restrictions-by-operation"
);
export const apiV1GetRestrictionsForOperation = contractOf(
  "confluence::api-v1::get-restrictions-for-operation"
);
export const apiV1GetIndividualGroupRestrictionStatusByGroupId = contractOf(
  "confluence::api-v1::get-individual-group-restriction-status-by-group-id"
);
export const apiV1AddGroupToContentRestrictionByGroupId = contractOf(
  "confluence::api-v1::add-group-to-content-restriction-by-group-id"
);
export const apiV1RemoveGroupFromContentRestriction = contractOf(
  "confluence::api-v1::remove-group-from-content-restriction"
);
export const apiV1GetContentRestrictionStatusForUser = contractOf(
  "confluence::api-v1::get-content-restriction-status-for-user"
);
export const apiV1AddUserToContentRestriction = contractOf(
  "confluence::api-v1::add-user-to-content-restriction"
);
export const apiV1RemoveUserFromContentRestriction = contractOf(
  "confluence::api-v1::remove-user-from-content-restriction"
);
export const apiV1GetContentState = contractOf(
  "confluence::api-v1::get-content-state"
);
export const apiV1SetContentState = contractOf(
  "confluence::api-v1::set-content-state"
);
export const apiV1RemoveContentState = contractOf(
  "confluence::api-v1::remove-content-state"
);
export const apiV1GetAvailableContentStates = contractOf(
  "confluence::api-v1::get-available-content-states"
);
export const apiV1RestoreContentVersion = contractOf(
  "confluence::api-v1::restore-content-version"
);
export const apiV1DeleteContentVersion = contractOf(
  "confluence::api-v1::delete-content-version"
);
export const apiV1GetCustomContentStates = contractOf(
  "confluence::api-v1::get-custom-content-states"
);
export const apiV1AsyncConvertContentBodyRequest = contractOf(
  "confluence::api-v1::async-convert-content-body-request"
);
export const apiV1AsyncConvertContentBodyResponse = contractOf(
  "confluence::api-v1::async-convert-content-body-response"
);
export const apiV1BulkAsyncConvertContentBodyResponse = contractOf(
  "confluence::api-v1::bulk-async-convert-content-body-response"
);
export const apiV1BulkAsyncConvertContentBodyRequest = contractOf(
  "confluence::api-v1::bulk-async-convert-content-body-request"
);
export const apiV1GetAllLabelContent = contractOf(
  "confluence::api-v1::get-all-label-content"
);
export const apiV1GetGroups = contractOf("confluence::api-v1::get-groups");
export const apiV1CreateGroup = contractOf("confluence::api-v1::create-group");
export const apiV1GetGroupByGroupId = contractOf(
  "confluence::api-v1::get-group-by-group-id"
);
export const apiV1RemoveGroupById = contractOf(
  "confluence::api-v1::remove-group-by-id"
);
export const apiV1SearchGroups = contractOf(
  "confluence::api-v1::search-groups"
);
export const apiV1GetGroupMembersByGroupId = contractOf(
  "confluence::api-v1::get-group-members-by-group-id"
);
export const apiV1AddUserToGroupByGroupId = contractOf(
  "confluence::api-v1::add-user-to-group-by-group-id"
);
export const apiV1RemoveMemberFromGroupByGroupId = contractOf(
  "confluence::api-v1::remove-member-from-group-by-group-id"
);
export const apiV1GetTasks = contractOf("confluence::api-v1::get-tasks");
export const apiV1GetTask = contractOf("confluence::api-v1::get-task");
export const apiV1FindTargetFromSource = contractOf(
  "confluence::api-v1::find-target-from-source"
);
export const apiV1GetRelationship = contractOf(
  "confluence::api-v1::get-relationship"
);
export const apiV1CreateRelationship = contractOf(
  "confluence::api-v1::create-relationship"
);
export const apiV1DeleteRelationship = contractOf(
  "confluence::api-v1::delete-relationship"
);
export const apiV1FindSourcesForTarget = contractOf(
  "confluence::api-v1::find-sources-for-target"
);
export const apiV1SearchByCql = contractOf("confluence::api-v1::search-by-cql");
export const apiV1SearchUser = contractOf("confluence::api-v1::search-user");
export const apiV1GetLookAndFeelSettings = contractOf(
  "confluence::api-v1::get-look-and-feel-settings"
);
export const apiV1UpdateLookAndFeel = contractOf(
  "confluence::api-v1::update-look-and-feel"
);
export const apiV1UpdateLookAndFeelSettings = contractOf(
  "confluence::api-v1::update-look-and-feel-settings"
);
export const apiV1ResetLookAndFeelSettings = contractOf(
  "confluence::api-v1::reset-look-and-feel-settings"
);
export const apiV1GetSystemInfo = contractOf(
  "confluence::api-v1::get-system-info"
);
export const apiV1GetThemes = contractOf("confluence::api-v1::get-themes");
export const apiV1GetGlobalTheme = contractOf(
  "confluence::api-v1::get-global-theme"
);
export const apiV1GetTheme = contractOf("confluence::api-v1::get-theme");
export const apiV1CreateSpace = contractOf("confluence::api-v1::create-space");
export const apiV1CreatePrivateSpace = contractOf(
  "confluence::api-v1::create-private-space"
);
export const apiV1UpdateSpace = contractOf("confluence::api-v1::update-space");
export const apiV1DeleteSpace = contractOf("confluence::api-v1::delete-space");
export const apiV1AddPermissionToSpace = contractOf(
  "confluence::api-v1::add-permission-to-space"
);
export const apiV1AddCustomContentPermissions = contractOf(
  "confluence::api-v1::add-custom-content-permissions"
);
export const apiV1RemovePermission = contractOf(
  "confluence::api-v1::remove-permission"
);
export const apiV1GetSpaceSettings = contractOf(
  "confluence::api-v1::get-space-settings"
);
export const apiV1UpdateSpaceSettings = contractOf(
  "confluence::api-v1::update-space-settings"
);
export const apiV1GetSpaceContentStates = contractOf(
  "confluence::api-v1::get-space-content-states"
);
export const apiV1GetContentStateSettings = contractOf(
  "confluence::api-v1::get-content-state-settings"
);
export const apiV1GetContentsWithState = contractOf(
  "confluence::api-v1::get-contents-with-state"
);
export const apiV1GetSpaceTheme = contractOf(
  "confluence::api-v1::get-space-theme"
);
export const apiV1SetSpaceTheme = contractOf(
  "confluence::api-v1::set-space-theme"
);
export const apiV1ResetSpaceTheme = contractOf(
  "confluence::api-v1::reset-space-theme"
);
export const apiV1GetWatchersForSpace = contractOf(
  "confluence::api-v1::get-watchers-for-space"
);
export const apiV1GetLabelsForSpace = contractOf(
  "confluence::api-v1::get-labels-for-space"
);
export const apiV1AddLabelsToSpace = contractOf(
  "confluence::api-v1::add-labels-to-space"
);
export const apiV1DeleteLabelFromSpace = contractOf(
  "confluence::api-v1::delete-label-from-space"
);
export const apiV1CreateContentTemplate = contractOf(
  "confluence::api-v1::create-content-template"
);
export const apiV1UpdateContentTemplate = contractOf(
  "confluence::api-v1::update-content-template"
);
export const apiV1GetBlueprintTemplates = contractOf(
  "confluence::api-v1::get-blueprint-templates"
);
export const apiV1GetContentTemplates = contractOf(
  "confluence::api-v1::get-content-templates"
);
export const apiV1GetContentTemplate = contractOf(
  "confluence::api-v1::get-content-template"
);
export const apiV1RemoveTemplate = contractOf(
  "confluence::api-v1::remove-template"
);
export const apiV1GetUser = contractOf("confluence::api-v1::get-user");
export const apiV1GetAnonymousUser = contractOf(
  "confluence::api-v1::get-anonymous-user"
);
export const apiV1GetCurrentUser = contractOf(
  "confluence::api-v1::get-current-user"
);
export const apiV1GetGroupMembershipsForUser = contractOf(
  "confluence::api-v1::get-group-memberships-for-user"
);
export const apiV1GetBulkUserLookup = contractOf(
  "confluence::api-v1::get-bulk-user-lookup"
);
export const apiV1GetContentWatchStatus = contractOf(
  "confluence::api-v1::get-content-watch-status"
);
export const apiV1AddContentWatcher = contractOf(
  "confluence::api-v1::add-content-watcher"
);
export const apiV1RemoveContentWatcher = contractOf(
  "confluence::api-v1::remove-content-watcher"
);
export const apiV1IsWatchingLabel = contractOf(
  "confluence::api-v1::is-watching-label"
);
export const apiV1AddLabelWatcher = contractOf(
  "confluence::api-v1::add-label-watcher"
);
export const apiV1RemoveLabelWatcher = contractOf(
  "confluence::api-v1::remove-label-watcher"
);
export const apiV1IsWatchingSpace = contractOf(
  "confluence::api-v1::is-watching-space"
);
export const apiV1AddSpaceWatcher = contractOf(
  "confluence::api-v1::add-space-watcher"
);
export const apiV1RemoveSpaceWatch = contractOf(
  "confluence::api-v1::remove-space-watch"
);
export const apiV1GetViews = contractOf("confluence::api-v1::get-views");
export const apiV1GetViewers = contractOf("confluence::api-v1::get-viewers");
export const apiV1GetUserProperties = contractOf(
  "confluence::api-v1::get-user-properties"
);
export const apiV1GetUserProperty = contractOf(
  "confluence::api-v1::get-user-property"
);
export const apiV1CreateUserProperty = contractOf(
  "confluence::api-v1::create-user-property"
);
export const apiV1UpdateUserProperty = contractOf(
  "confluence::api-v1::update-user-property"
);
export const apiV1DeleteUserProperty = contractOf(
  "confluence::api-v1::delete-user-property"
);
