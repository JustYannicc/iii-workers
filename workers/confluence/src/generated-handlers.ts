// Written by scripts/handlers.ts from src/marks.ts; do not edit. One handler per generated function
// that asks or always refuses. One that asks takes the person's approval of exactly this call
// first; `act` then holds the names it carries to what Atlassian says now, and sends it.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";

import { act, refusalOf } from "./api.ts";
import * as contracts from "./contracts/generated.ts";

export const generatedHandlers = [
  implement(contracts.apiSetPageRestrictionState, () =>
    requirePersonApproval(contracts.apiSetPageRestrictionState).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiSetBlogPostRestrictionState, () =>
    requirePersonApproval(contracts.apiSetBlogPostRestrictionState).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiSetDatabaseRestrictionState, () =>
    requirePersonApproval(contracts.apiSetDatabaseRestrictionState).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiSetWhiteboardRestrictionState, () =>
    requirePersonApproval(contracts.apiSetWhiteboardRestrictionState).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiSetFolderRestrictionState, () =>
    requirePersonApproval(contracts.apiSetFolderRestrictionState).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiSetSlideRestrictionState,
    refusing(
      contracts.apiSetSlideRestrictionState,
      refusalOf(contracts.apiSetSlideRestrictionState)
    )
  ),
  implement(contracts.apiAddPagePermissions, () =>
    requirePersonApproval(contracts.apiAddPagePermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiSetPagePermissions, () =>
    requirePersonApproval(contracts.apiSetPagePermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeletePagePermissions, () =>
    requirePersonApproval(contracts.apiDeletePagePermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiAddBlogPostPermissions, () =>
    requirePersonApproval(contracts.apiAddBlogPostPermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiSetBlogPostPermissions, () =>
    requirePersonApproval(contracts.apiSetBlogPostPermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteBlogPostPermissions, () =>
    requirePersonApproval(contracts.apiDeleteBlogPostPermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiAddDatabasePermissions, () =>
    requirePersonApproval(contracts.apiAddDatabasePermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiSetDatabasePermissions, () =>
    requirePersonApproval(contracts.apiSetDatabasePermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteDatabasePermissions, () =>
    requirePersonApproval(contracts.apiDeleteDatabasePermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiAddWhiteboardPermissions, () =>
    requirePersonApproval(contracts.apiAddWhiteboardPermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiSetWhiteboardPermissions, () =>
    requirePersonApproval(contracts.apiSetWhiteboardPermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteWhiteboardPermissions, () =>
    requirePersonApproval(contracts.apiDeleteWhiteboardPermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiAddFolderPermissions, () =>
    requirePersonApproval(contracts.apiAddFolderPermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiSetFolderPermissions, () =>
    requirePersonApproval(contracts.apiSetFolderPermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteFolderPermissions, () =>
    requirePersonApproval(contracts.apiDeleteFolderPermissions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiAddSlidePermissions,
    refusing(
      contracts.apiAddSlidePermissions,
      refusalOf(contracts.apiAddSlidePermissions)
    )
  ),
  implement(
    contracts.apiSetSlidePermissions,
    refusing(
      contracts.apiSetSlidePermissions,
      refusalOf(contracts.apiSetSlidePermissions)
    )
  ),
  implement(
    contracts.apiDeleteSlidePermissions,
    refusing(
      contracts.apiDeleteSlidePermissions,
      refusalOf(contracts.apiDeleteSlidePermissions)
    )
  ),
  implement(contracts.apiDeleteAttachment, () =>
    requirePersonApproval(contracts.apiDeleteAttachment).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiCreateAttachmentProperty,
    refusing(
      contracts.apiCreateAttachmentProperty,
      refusalOf(contracts.apiCreateAttachmentProperty)
    )
  ),
  implement(
    contracts.apiUpdateAttachmentPropertyById,
    refusing(
      contracts.apiUpdateAttachmentPropertyById,
      refusalOf(contracts.apiUpdateAttachmentPropertyById)
    )
  ),
  implement(
    contracts.apiDeleteAttachmentPropertyById,
    refusing(
      contracts.apiDeleteAttachmentPropertyById,
      refusalOf(contracts.apiDeleteAttachmentPropertyById)
    )
  ),
  implement(contracts.apiCreateBlogPost, () =>
    requirePersonApproval(contracts.apiCreateBlogPost).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiUpdateBlogPost, () =>
    requirePersonApproval(contracts.apiUpdateBlogPost).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiDeleteBlogPost, () =>
    requirePersonApproval(contracts.apiDeleteBlogPost).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiCreateBlogpostProperty, () =>
    requirePersonApproval(contracts.apiCreateBlogpostProperty).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiUpdateBlogpostPropertyById, () =>
    requirePersonApproval(contracts.apiUpdateBlogpostPropertyById).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteBlogpostPropertyById, () =>
    requirePersonApproval(contracts.apiDeleteBlogpostPropertyById).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiCreateCustomContent,
    refusing(
      contracts.apiCreateCustomContent,
      refusalOf(contracts.apiCreateCustomContent)
    )
  ),
  implement(
    contracts.apiUpdateCustomContent,
    refusing(
      contracts.apiUpdateCustomContent,
      refusalOf(contracts.apiUpdateCustomContent)
    )
  ),
  implement(
    contracts.apiDeleteCustomContent,
    refusing(
      contracts.apiDeleteCustomContent,
      refusalOf(contracts.apiDeleteCustomContent)
    )
  ),
  implement(
    contracts.apiCreateCustomContentProperty,
    refusing(
      contracts.apiCreateCustomContentProperty,
      refusalOf(contracts.apiCreateCustomContentProperty)
    )
  ),
  implement(
    contracts.apiUpdateCustomContentPropertyById,
    refusing(
      contracts.apiUpdateCustomContentPropertyById,
      refusalOf(contracts.apiUpdateCustomContentPropertyById)
    )
  ),
  implement(
    contracts.apiDeleteCustomContentPropertyById,
    refusing(
      contracts.apiDeleteCustomContentPropertyById,
      refusalOf(contracts.apiDeleteCustomContentPropertyById)
    )
  ),
  implement(contracts.apiCreatePage, () =>
    requirePersonApproval(contracts.apiCreatePage).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiUpdatePage, () =>
    requirePersonApproval(contracts.apiUpdatePage).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiDeletePage, () =>
    requirePersonApproval(contracts.apiDeletePage).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiCreatePageProperty, () =>
    requirePersonApproval(contracts.apiCreatePageProperty).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiUpdatePagePropertyById, () =>
    requirePersonApproval(contracts.apiUpdatePagePropertyById).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeletePagePropertyById, () =>
    requirePersonApproval(contracts.apiDeletePagePropertyById).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPostRedactPage, () =>
    requirePersonApproval(contracts.apiPostRedactPage).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiPostRedactBlog, () =>
    requirePersonApproval(contracts.apiPostRedactBlog).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiUpdatePageTitle, () =>
    requirePersonApproval(contracts.apiUpdatePageTitle).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiCreateWhiteboard, () =>
    requirePersonApproval(contracts.apiCreateWhiteboard).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteWhiteboard, () =>
    requirePersonApproval(contracts.apiDeleteWhiteboard).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiCreateWhiteboardProperty,
    refusing(
      contracts.apiCreateWhiteboardProperty,
      refusalOf(contracts.apiCreateWhiteboardProperty)
    )
  ),
  implement(
    contracts.apiUpdateWhiteboardPropertyById,
    refusing(
      contracts.apiUpdateWhiteboardPropertyById,
      refusalOf(contracts.apiUpdateWhiteboardPropertyById)
    )
  ),
  implement(
    contracts.apiDeleteWhiteboardPropertyById,
    refusing(
      contracts.apiDeleteWhiteboardPropertyById,
      refusalOf(contracts.apiDeleteWhiteboardPropertyById)
    )
  ),
  implement(contracts.apiCreateDatabase, () =>
    requirePersonApproval(contracts.apiCreateDatabase).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiDeleteDatabase, () =>
    requirePersonApproval(contracts.apiDeleteDatabase).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.apiCreateDatabaseProperty,
    refusing(
      contracts.apiCreateDatabaseProperty,
      refusalOf(contracts.apiCreateDatabaseProperty)
    )
  ),
  implement(
    contracts.apiUpdateDatabasePropertyById,
    refusing(
      contracts.apiUpdateDatabasePropertyById,
      refusalOf(contracts.apiUpdateDatabasePropertyById)
    )
  ),
  implement(
    contracts.apiDeleteDatabasePropertyById,
    refusing(
      contracts.apiDeleteDatabasePropertyById,
      refusalOf(contracts.apiDeleteDatabasePropertyById)
    )
  ),
  implement(contracts.apiCreateDatabaseEntries, () =>
    requirePersonApproval(contracts.apiCreateDatabaseEntries).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiUpdateDatabaseEntries, () =>
    requirePersonApproval(contracts.apiUpdateDatabaseEntries).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiCreateSmartLink, () =>
    requirePersonApproval(contracts.apiCreateSmartLink).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteSmartLink, () =>
    requirePersonApproval(contracts.apiDeleteSmartLink).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiCreateSmartLinkProperty,
    refusing(
      contracts.apiCreateSmartLinkProperty,
      refusalOf(contracts.apiCreateSmartLinkProperty)
    )
  ),
  implement(
    contracts.apiUpdateSmartLinkPropertyById,
    refusing(
      contracts.apiUpdateSmartLinkPropertyById,
      refusalOf(contracts.apiUpdateSmartLinkPropertyById)
    )
  ),
  implement(
    contracts.apiDeleteSmartLinkPropertyById,
    refusing(
      contracts.apiDeleteSmartLinkPropertyById,
      refusalOf(contracts.apiDeleteSmartLinkPropertyById)
    )
  ),
  implement(contracts.apiCreateFolder, () =>
    requirePersonApproval(contracts.apiCreateFolder).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiDeleteFolder, () =>
    requirePersonApproval(contracts.apiDeleteFolder).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.apiCreateFolderProperty,
    refusing(
      contracts.apiCreateFolderProperty,
      refusalOf(contracts.apiCreateFolderProperty)
    )
  ),
  implement(
    contracts.apiUpdateFolderPropertyById,
    refusing(
      contracts.apiUpdateFolderPropertyById,
      refusalOf(contracts.apiUpdateFolderPropertyById)
    )
  ),
  implement(
    contracts.apiDeleteFolderPropertyById,
    refusing(
      contracts.apiDeleteFolderPropertyById,
      refusalOf(contracts.apiDeleteFolderPropertyById)
    )
  ),
  implement(contracts.apiCreateSpace, () =>
    requirePersonApproval(contracts.apiCreateSpace).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.apiCreateSpaceProperty,
    refusing(
      contracts.apiCreateSpaceProperty,
      refusalOf(contracts.apiCreateSpaceProperty)
    )
  ),
  implement(
    contracts.apiUpdateSpacePropertyById,
    refusing(
      contracts.apiUpdateSpacePropertyById,
      refusalOf(contracts.apiUpdateSpacePropertyById)
    )
  ),
  implement(
    contracts.apiDeleteSpacePropertyById,
    refusing(
      contracts.apiDeleteSpacePropertyById,
      refusalOf(contracts.apiDeleteSpacePropertyById)
    )
  ),
  implement(
    contracts.apiGenerateSpacePermissionCombinations,
    refusing(
      contracts.apiGenerateSpacePermissionCombinations,
      refusalOf(contracts.apiGenerateSpacePermissionCombinations)
    )
  ),
  implement(
    contracts.apiBulkAssignSpacePermissionRoles,
    refusing(
      contracts.apiBulkAssignSpacePermissionRoles,
      refusalOf(contracts.apiBulkAssignSpacePermissionRoles)
    )
  ),
  implement(
    contracts.apiBulkRemoveSpacePermissionAccess,
    refusing(
      contracts.apiBulkRemoveSpacePermissionAccess,
      refusalOf(contracts.apiBulkRemoveSpacePermissionAccess)
    )
  ),
  implement(
    contracts.apiCreateSpaceRole,
    refusing(
      contracts.apiCreateSpaceRole,
      refusalOf(contracts.apiCreateSpaceRole)
    )
  ),
  implement(
    contracts.apiUpdateSpaceRole,
    refusing(
      contracts.apiUpdateSpaceRole,
      refusalOf(contracts.apiUpdateSpaceRole)
    )
  ),
  implement(
    contracts.apiDeleteSpaceRole,
    refusing(
      contracts.apiDeleteSpaceRole,
      refusalOf(contracts.apiDeleteSpaceRole)
    )
  ),
  implement(contracts.apiSetSpaceRoleAssignments, () =>
    requirePersonApproval(contracts.apiSetSpaceRoleAssignments).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiCreateFooterComment, () =>
    requirePersonApproval(contracts.apiCreateFooterComment).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiUpdateFooterComment, () =>
    requirePersonApproval(contracts.apiUpdateFooterComment).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteFooterComment, () =>
    requirePersonApproval(contracts.apiDeleteFooterComment).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiCreateInlineComment, () =>
    requirePersonApproval(contracts.apiCreateInlineComment).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiUpdateInlineComment, () =>
    requirePersonApproval(contracts.apiUpdateInlineComment).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteInlineComment, () =>
    requirePersonApproval(contracts.apiDeleteInlineComment).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiCreateCommentProperty,
    refusing(
      contracts.apiCreateCommentProperty,
      refusalOf(contracts.apiCreateCommentProperty)
    )
  ),
  implement(
    contracts.apiUpdateCommentPropertyById,
    refusing(
      contracts.apiUpdateCommentPropertyById,
      refusalOf(contracts.apiUpdateCommentPropertyById)
    )
  ),
  implement(
    contracts.apiDeleteCommentPropertyById,
    refusing(
      contracts.apiDeleteCommentPropertyById,
      refusalOf(contracts.apiDeleteCommentPropertyById)
    )
  ),
  implement(contracts.apiUpdateTask, () =>
    requirePersonApproval(contracts.apiUpdateTask).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiInviteByEmail, () =>
    requirePersonApproval(contracts.apiInviteByEmail).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiPutSpaceDefaultClassificationLevel, () =>
    requirePersonApproval(contracts.apiPutSpaceDefaultClassificationLevel).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteSpaceDefaultClassificationLevel, () =>
    requirePersonApproval(
      contracts.apiDeleteSpaceDefaultClassificationLevel
    ).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiPutPageClassificationLevel, () =>
    requirePersonApproval(contracts.apiPutPageClassificationLevel).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPostPageClassificationLevel, () =>
    requirePersonApproval(contracts.apiPostPageClassificationLevel).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPutBlogPostClassificationLevel, () =>
    requirePersonApproval(contracts.apiPutBlogPostClassificationLevel).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPostBlogPostClassificationLevel, () =>
    requirePersonApproval(contracts.apiPostBlogPostClassificationLevel).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPutWhiteboardClassificationLevel, () =>
    requirePersonApproval(contracts.apiPutWhiteboardClassificationLevel).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPostWhiteboardClassificationLevel, () =>
    requirePersonApproval(contracts.apiPostWhiteboardClassificationLevel).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPutDatabaseClassificationLevel, () =>
    requirePersonApproval(contracts.apiPutDatabaseClassificationLevel).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPostDatabaseClassificationLevel, () =>
    requirePersonApproval(contracts.apiPostDatabaseClassificationLevel).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiV1CreateAuditRecord,
    refusing(
      contracts.apiV1CreateAuditRecord,
      refusalOf(contracts.apiV1CreateAuditRecord)
    )
  ),
  implement(
    contracts.apiV1SetRetentionPeriod,
    refusing(
      contracts.apiV1SetRetentionPeriod,
      refusalOf(contracts.apiV1SetRetentionPeriod)
    )
  ),
  implement(contracts.apiV1ArchivePages, () =>
    requirePersonApproval(contracts.apiV1ArchivePages).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiV1PublishLegacyDraft, () =>
    requirePersonApproval(contracts.apiV1PublishLegacyDraft).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1PublishSharedDraft, () =>
    requirePersonApproval(contracts.apiV1PublishSharedDraft).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1DeletePageTree, () =>
    requirePersonApproval(contracts.apiV1DeletePageTree).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1MovePage, () =>
    requirePersonApproval(contracts.apiV1MovePage).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiV1CreateAttachment, () =>
    requirePersonApproval(contracts.apiV1CreateAttachment).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1CreateOrUpdateAttachments, () =>
    requirePersonApproval(contracts.apiV1CreateOrUpdateAttachments).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1UpdateAttachmentProperties, () =>
    requirePersonApproval(contracts.apiV1UpdateAttachmentProperties).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1UpdateAttachmentData, () =>
    requirePersonApproval(contracts.apiV1UpdateAttachmentData).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1AddLabelsToContent, () =>
    requirePersonApproval(contracts.apiV1AddLabelsToContent).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1RemoveLabelFromContentUsingQueryParameter, () =>
    requirePersonApproval(
      contracts.apiV1RemoveLabelFromContentUsingQueryParameter
    ).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiV1RemoveLabelFromContent, () =>
    requirePersonApproval(contracts.apiV1RemoveLabelFromContent).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1CopyPageHierarchy, () =>
    requirePersonApproval(contracts.apiV1CopyPageHierarchy).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1CopyPage, () =>
    requirePersonApproval(contracts.apiV1CopyPage).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiV1AddRestrictions, () =>
    requirePersonApproval(contracts.apiV1AddRestrictions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1UpdateRestrictions, () =>
    requirePersonApproval(contracts.apiV1UpdateRestrictions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1DeleteRestrictions, () =>
    requirePersonApproval(contracts.apiV1DeleteRestrictions).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1AddGroupToContentRestrictionByGroupId, () =>
    requirePersonApproval(
      contracts.apiV1AddGroupToContentRestrictionByGroupId
    ).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiV1RemoveGroupFromContentRestriction, () =>
    requirePersonApproval(
      contracts.apiV1RemoveGroupFromContentRestriction
    ).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiV1AddUserToContentRestriction, () =>
    requirePersonApproval(contracts.apiV1AddUserToContentRestriction).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1RemoveUserFromContentRestriction, () =>
    requirePersonApproval(contracts.apiV1RemoveUserFromContentRestriction).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1SetContentState, () =>
    requirePersonApproval(contracts.apiV1SetContentState).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1RemoveContentState, () =>
    requirePersonApproval(contracts.apiV1RemoveContentState).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1RestoreContentVersion, () =>
    requirePersonApproval(contracts.apiV1RestoreContentVersion).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1DeleteContentVersion, () =>
    requirePersonApproval(contracts.apiV1DeleteContentVersion).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiV1CreateGroup,
    refusing(contracts.apiV1CreateGroup, refusalOf(contracts.apiV1CreateGroup))
  ),
  implement(
    contracts.apiV1RemoveGroupById,
    refusing(
      contracts.apiV1RemoveGroupById,
      refusalOf(contracts.apiV1RemoveGroupById)
    )
  ),
  implement(
    contracts.apiV1AddUserToGroupByGroupId,
    refusing(
      contracts.apiV1AddUserToGroupByGroupId,
      refusalOf(contracts.apiV1AddUserToGroupByGroupId)
    )
  ),
  implement(
    contracts.apiV1RemoveMemberFromGroupByGroupId,
    refusing(
      contracts.apiV1RemoveMemberFromGroupByGroupId,
      refusalOf(contracts.apiV1RemoveMemberFromGroupByGroupId)
    )
  ),
  implement(
    contracts.apiV1UpdateLookAndFeel,
    refusing(
      contracts.apiV1UpdateLookAndFeel,
      refusalOf(contracts.apiV1UpdateLookAndFeel)
    )
  ),
  implement(
    contracts.apiV1UpdateLookAndFeelSettings,
    refusing(
      contracts.apiV1UpdateLookAndFeelSettings,
      refusalOf(contracts.apiV1UpdateLookAndFeelSettings)
    )
  ),
  implement(
    contracts.apiV1ResetLookAndFeelSettings,
    refusing(
      contracts.apiV1ResetLookAndFeelSettings,
      refusalOf(contracts.apiV1ResetLookAndFeelSettings)
    )
  ),
  implement(contracts.apiV1CreateSpace, () =>
    requirePersonApproval(contracts.apiV1CreateSpace).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiV1CreatePrivateSpace, () =>
    requirePersonApproval(contracts.apiV1CreatePrivateSpace).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1UpdateSpace, () =>
    requirePersonApproval(contracts.apiV1UpdateSpace).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiV1DeleteSpace, () =>
    requirePersonApproval(contracts.apiV1DeleteSpace).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiV1AddPermissionToSpace, () =>
    requirePersonApproval(contracts.apiV1AddPermissionToSpace).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiV1AddCustomContentPermissions,
    refusing(
      contracts.apiV1AddCustomContentPermissions,
      refusalOf(contracts.apiV1AddCustomContentPermissions)
    )
  ),
  implement(contracts.apiV1RemovePermission, () =>
    requirePersonApproval(contracts.apiV1RemovePermission).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1UpdateSpaceSettings, () =>
    requirePersonApproval(contracts.apiV1UpdateSpaceSettings).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1SetSpaceTheme, () =>
    requirePersonApproval(contracts.apiV1SetSpaceTheme).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1ResetSpaceTheme, () =>
    requirePersonApproval(contracts.apiV1ResetSpaceTheme).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1AddLabelsToSpace, () =>
    requirePersonApproval(contracts.apiV1AddLabelsToSpace).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1DeleteLabelFromSpace, () =>
    requirePersonApproval(contracts.apiV1DeleteLabelFromSpace).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1CreateContentTemplate, () =>
    requirePersonApproval(contracts.apiV1CreateContentTemplate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1UpdateContentTemplate, () =>
    requirePersonApproval(contracts.apiV1UpdateContentTemplate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1RemoveTemplate, () =>
    requirePersonApproval(contracts.apiV1RemoveTemplate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1AddContentWatcher, () =>
    requirePersonApproval(contracts.apiV1AddContentWatcher).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1RemoveContentWatcher, () =>
    requirePersonApproval(contracts.apiV1RemoveContentWatcher).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1AddLabelWatcher, () =>
    requirePersonApproval(contracts.apiV1AddLabelWatcher).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1RemoveLabelWatcher, () =>
    requirePersonApproval(contracts.apiV1RemoveLabelWatcher).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1AddSpaceWatcher, () =>
    requirePersonApproval(contracts.apiV1AddSpaceWatcher).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiV1RemoveSpaceWatch, () =>
    requirePersonApproval(contracts.apiV1RemoveSpaceWatch).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiV1CreateUserProperty,
    refusing(
      contracts.apiV1CreateUserProperty,
      refusalOf(contracts.apiV1CreateUserProperty)
    )
  ),
  implement(
    contracts.apiV1UpdateUserProperty,
    refusing(
      contracts.apiV1UpdateUserProperty,
      refusalOf(contracts.apiV1UpdateUserProperty)
    )
  ),
  implement(
    contracts.apiV1DeleteUserProperty,
    refusing(
      contracts.apiV1DeleteUserProperty,
      refusalOf(contracts.apiV1DeleteUserProperty)
    )
  ),
];
