// Written by scripts/handlers.ts from src/marks.ts; do not edit. One handler per generated function
// that asks or always refuses. One that asks takes the person's approval of exactly this call
// first; `act` then holds the names it carries to what Atlassian says now, and sends it.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { refusing, requirePersonApproval } from "person-approval";

import { act, refusalOf } from "./api.ts";
import * as contracts from "./contracts/generated.ts";

export const generatedHandlers = [
  implement(contracts.apiCreateCustomer, () =>
    requirePersonApproval(contracts.apiCreateCustomer).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiRevokePortalOnlyAccessForUser, () =>
    requirePersonApproval(contracts.apiRevokePortalOnlyAccessForUser).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiCreateOrganization, () =>
    requirePersonApproval(contracts.apiCreateOrganization).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteOrganization, () =>
    requirePersonApproval(contracts.apiDeleteOrganization).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiSetProperty,
    refusing(contracts.apiSetProperty, refusalOf(contracts.apiSetProperty))
  ),
  implement(
    contracts.apiDeleteProperty,
    refusing(
      contracts.apiDeleteProperty,
      refusalOf(contracts.apiDeleteProperty)
    )
  ),
  implement(contracts.apiAddUsersToOrganization, () =>
    requirePersonApproval(contracts.apiAddUsersToOrganization).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiRemoveUsersFromOrganization, () =>
    requirePersonApproval(contracts.apiRemoveUsersFromOrganization).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiCreateCustomerRequest, () =>
    requirePersonApproval(contracts.apiCreateCustomerRequest).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiAnswerApproval, () =>
    requirePersonApproval(contracts.apiAnswerApproval).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.apiCreateCommentWithAttachment,
    refusing(
      contracts.apiCreateCommentWithAttachment,
      refusalOf(contracts.apiCreateCommentWithAttachment)
    )
  ),
  implement(contracts.apiCreateRequestComment, () =>
    requirePersonApproval(contracts.apiCreateRequestComment).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiAddRequestParticipants, () =>
    requirePersonApproval(contracts.apiAddRequestParticipants).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiRemoveRequestParticipants, () =>
    requirePersonApproval(contracts.apiRemoveRequestParticipants).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPerformCustomerTransition, () =>
    requirePersonApproval(contracts.apiPerformCustomerTransition).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiPostFeedback, () =>
    requirePersonApproval(contracts.apiPostFeedback).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiDeleteFeedback, () =>
    requirePersonApproval(contracts.apiDeleteFeedback).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiAddCustomers, () =>
    requirePersonApproval(contracts.apiAddCustomers).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiRemoveCustomers, () =>
    requirePersonApproval(contracts.apiRemoveCustomers).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiInviteCustomer, () =>
    requirePersonApproval(contracts.apiInviteCustomer).pipe(Effect.flatMap(act))
  ),
  implement(contracts.apiAddOrganization, () =>
    requirePersonApproval(contracts.apiAddOrganization).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiRemoveOrganization, () =>
    requirePersonApproval(contracts.apiRemoveOrganization).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiCreateRequestType, () =>
    requirePersonApproval(contracts.apiCreateRequestType).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.apiDeleteRequestType, () =>
    requirePersonApproval(contracts.apiDeleteRequestType).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.apiServicedeskSetProperty,
    refusing(
      contracts.apiServicedeskSetProperty,
      refusalOf(contracts.apiServicedeskSetProperty)
    )
  ),
  implement(
    contracts.apiServicedeskDeleteProperty,
    refusing(
      contracts.apiServicedeskDeleteProperty,
      refusalOf(contracts.apiServicedeskDeleteProperty)
    )
  ),
  implement(
    contracts.assetsImportStart,
    refusing(
      contracts.assetsImportStart,
      refusalOf(contracts.assetsImportStart)
    )
  ),
  implement(
    contracts.assetsSubmitSchemaAndMappingConfiguration,
    refusing(
      contracts.assetsSubmitSchemaAndMappingConfiguration,
      refusalOf(contracts.assetsSubmitSchemaAndMappingConfiguration)
    )
  ),
  implement(
    contracts.assetsUpdateSchemaAndMappingConfiguration,
    refusing(
      contracts.assetsUpdateSchemaAndMappingConfiguration,
      refusalOf(contracts.assetsUpdateSchemaAndMappingConfiguration)
    )
  ),
  implement(
    contracts.assetsStartDataIngestion,
    refusing(
      contracts.assetsStartDataIngestion,
      refusalOf(contracts.assetsStartDataIngestion)
    )
  ),
  implement(contracts.assetsCancelImport, () =>
    requirePersonApproval(contracts.assetsCancelImport).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.assetsSubmitProgress,
    refusing(
      contracts.assetsSubmitProgress,
      refusalOf(contracts.assetsSubmitProgress)
    )
  ),
  implement(
    contracts.assetsSubmitDataForIngestion,
    refusing(
      contracts.assetsSubmitDataForIngestion,
      refusalOf(contracts.assetsSubmitDataForIngestion)
    )
  ),
  implement(
    contracts.assetsCreateFailedImportHistory,
    refusing(
      contracts.assetsCreateFailedImportHistory,
      refusalOf(contracts.assetsCreateFailedImportHistory)
    )
  ),
  implement(
    contracts.assetsGenerateBearerToken,
    refusing(
      contracts.assetsGenerateBearerToken,
      refusalOf(contracts.assetsGenerateBearerToken)
    )
  ),
  implement(contracts.assetsObjectUpdate, () =>
    requirePersonApproval(contracts.assetsObjectUpdate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.assetsObjectDelete, () =>
    requirePersonApproval(contracts.assetsObjectDelete).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.assetsObjectCreate, () =>
    requirePersonApproval(contracts.assetsObjectCreate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.assetsSchemaCreate, () =>
    requirePersonApproval(contracts.assetsSchemaCreate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.assetsSchemaUpdate, () =>
    requirePersonApproval(contracts.assetsSchemaUpdate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.assetsSchemaDelete,
    refusing(
      contracts.assetsSchemaDelete,
      refusalOf(contracts.assetsSchemaDelete)
    )
  ),
  implement(contracts.assetsObjectTypeUpdate, () =>
    requirePersonApproval(contracts.assetsObjectTypeUpdate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.assetsObjectTypeDelete,
    refusing(
      contracts.assetsObjectTypeDelete,
      refusalOf(contracts.assetsObjectTypeDelete)
    )
  ),
  implement(contracts.assetsObjectTypeChangePosition, () =>
    requirePersonApproval(contracts.assetsObjectTypeChangePosition).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.assetsObjectTypeCreate, () =>
    requirePersonApproval(contracts.assetsObjectTypeCreate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.assetsObjectTypeAttributeCreate,
    refusing(
      contracts.assetsObjectTypeAttributeCreate,
      refusalOf(contracts.assetsObjectTypeAttributeCreate)
    )
  ),
  implement(
    contracts.assetsObjectTypeAttributeUpdate,
    refusing(
      contracts.assetsObjectTypeAttributeUpdate,
      refusalOf(contracts.assetsObjectTypeAttributeUpdate)
    )
  ),
  implement(
    contracts.assetsObjectTypeAttributeDelete,
    refusing(
      contracts.assetsObjectTypeAttributeDelete,
      refusalOf(contracts.assetsObjectTypeAttributeDelete)
    )
  ),
  implement(contracts.assetsStatusCreate, () =>
    requirePersonApproval(contracts.assetsStatusCreate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.assetsStatusUpdate, () =>
    requirePersonApproval(contracts.assetsStatusUpdate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.assetsStatusDelete,
    refusing(
      contracts.assetsStatusDelete,
      refusalOf(contracts.assetsStatusDelete)
    )
  ),
  implement(contracts.assetsReferenceTypeCreate, () =>
    requirePersonApproval(contracts.assetsReferenceTypeCreate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.assetsGeneralConfigurationUpdate,
    refusing(
      contracts.assetsGeneralConfigurationUpdate,
      refusalOf(contracts.assetsGeneralConfigurationUpdate)
    )
  ),
  implement(
    contracts.assetsCreateImportSchedule,
    refusing(
      contracts.assetsCreateImportSchedule,
      refusalOf(contracts.assetsCreateImportSchedule)
    )
  ),
  implement(
    contracts.assetsUpdateImportSchedule,
    refusing(
      contracts.assetsUpdateImportSchedule,
      refusalOf(contracts.assetsUpdateImportSchedule)
    )
  ),
  implement(contracts.assetsDeleteImportSchedule, () =>
    requirePersonApproval(contracts.assetsDeleteImportSchedule).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsCreateSchedule, () =>
    requirePersonApproval(contracts.opsCreateSchedule).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsUpdateSchedule, () =>
    requirePersonApproval(contracts.opsUpdateSchedule).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsDeleteSchedule,
    refusing(
      contracts.opsDeleteSchedule,
      refusalOf(contracts.opsDeleteSchedule)
    )
  ),
  implement(contracts.opsCreateRotation, () =>
    requirePersonApproval(contracts.opsCreateRotation).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsUpdateRotation, () =>
    requirePersonApproval(contracts.opsUpdateRotation).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsDeleteRotation,
    refusing(
      contracts.opsDeleteRotation,
      refusalOf(contracts.opsDeleteRotation)
    )
  ),
  implement(contracts.opsCreateOverride, () =>
    requirePersonApproval(contracts.opsCreateOverride).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsUpdateOverride, () =>
    requirePersonApproval(contracts.opsUpdateOverride).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsDeleteOverride,
    refusing(
      contracts.opsDeleteOverride,
      refusalOf(contracts.opsDeleteOverride)
    )
  ),
  implement(contracts.opsCreateGlobalEscalation, () =>
    requirePersonApproval(contracts.opsCreateGlobalEscalation).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsCreateEscalation, () =>
    requirePersonApproval(contracts.opsCreateEscalation).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateEscalation, () =>
    requirePersonApproval(contracts.opsUpdateEscalation).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsDeleteEscalation,
    refusing(
      contracts.opsDeleteEscalation,
      refusalOf(contracts.opsDeleteEscalation)
    )
  ),
  implement(contracts.opsCreateGlobalMaintenance, () =>
    requirePersonApproval(contracts.opsCreateGlobalMaintenance).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateGlobalMaintenance, () =>
    requirePersonApproval(contracts.opsUpdateGlobalMaintenance).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsDeleteGlobalMaintenance, () =>
    requirePersonApproval(contracts.opsDeleteGlobalMaintenance).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsCancelGlobalMaintenance, () =>
    requirePersonApproval(contracts.opsCancelGlobalMaintenance).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsCreateTeamMaintenance, () =>
    requirePersonApproval(contracts.opsCreateTeamMaintenance).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateTeamMaintenance, () =>
    requirePersonApproval(contracts.opsUpdateTeamMaintenance).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsDeleteTeamMaintenance,
    refusing(
      contracts.opsDeleteTeamMaintenance,
      refusalOf(contracts.opsDeleteTeamMaintenance)
    )
  ),
  implement(contracts.opsCancelTeamMaintenance, () =>
    requirePersonApproval(contracts.opsCancelTeamMaintenance).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsCreateNotificationRuleStep, () =>
    requirePersonApproval(contracts.opsCreateNotificationRuleStep).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateNotificationRuleStep, () =>
    requirePersonApproval(contracts.opsUpdateNotificationRuleStep).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsDeleteNotificationRuleStep,
    refusing(
      contracts.opsDeleteNotificationRuleStep,
      refusalOf(contracts.opsDeleteNotificationRuleStep)
    )
  ),
  implement(
    contracts.opsUpdate,
    refusing(contracts.opsUpdate, refusalOf(contracts.opsUpdate))
  ),
  implement(
    contracts.opsDelete,
    refusing(contracts.opsDelete, refusalOf(contracts.opsDelete))
  ),
  implement(
    contracts.opsCreate,
    refusing(contracts.opsCreate, refusalOf(contracts.opsCreate))
  ),
  implement(
    contracts.opsCustomUserRolesUpdate,
    refusing(
      contracts.opsCustomUserRolesUpdate,
      refusalOf(contracts.opsCustomUserRolesUpdate)
    )
  ),
  implement(
    contracts.opsCustomUserRolesDelete,
    refusing(
      contracts.opsCustomUserRolesDelete,
      refusalOf(contracts.opsCustomUserRolesDelete)
    )
  ),
  implement(contracts.opsAssignCustomRole, () =>
    requirePersonApproval(contracts.opsAssignCustomRole).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsCreateCustomRole,
    refusing(
      contracts.opsCreateCustomRole,
      refusalOf(contracts.opsCreateCustomRole)
    )
  ),
  implement(contracts.opsContactsCreate, () =>
    requirePersonApproval(contracts.opsContactsCreate).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsActivate, () =>
    requirePersonApproval(contracts.opsActivate).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsDeactivate, () =>
    requirePersonApproval(contracts.opsDeactivate).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsUpdate1, () =>
    requirePersonApproval(contracts.opsUpdate1).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsDelete1,
    refusing(contracts.opsDelete1, refusalOf(contracts.opsDelete1))
  ),
  implement(
    contracts.opsIntegrationsCreate,
    refusing(
      contracts.opsIntegrationsCreate,
      refusalOf(contracts.opsIntegrationsCreate)
    )
  ),
  implement(
    contracts.opsCreate1,
    refusing(contracts.opsCreate1, refusalOf(contracts.opsCreate1))
  ),
  implement(contracts.opsIntegrationOutgoingFiltersUpdate, () =>
    requirePersonApproval(contracts.opsIntegrationOutgoingFiltersUpdate).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsIntegrationActionsUpdate1,
    refusing(
      contracts.opsIntegrationActionsUpdate1,
      refusalOf(contracts.opsIntegrationActionsUpdate1)
    )
  ),
  implement(
    contracts.opsIntegrationActionsDelete,
    refusing(
      contracts.opsIntegrationActionsDelete,
      refusalOf(contracts.opsIntegrationActionsDelete)
    )
  ),
  implement(contracts.opsReorder, () =>
    requirePersonApproval(contracts.opsReorder).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsUpdate2, () =>
    requirePersonApproval(contracts.opsUpdate2).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsIntegrationsDelete1,
    refusing(
      contracts.opsIntegrationsDelete1,
      refusalOf(contracts.opsIntegrationsDelete1)
    )
  ),
  implement(contracts.opsCreateForwarding, () =>
    requirePersonApproval(contracts.opsCreateForwarding).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateForwarding, () =>
    requirePersonApproval(contracts.opsUpdateForwarding).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsDeleteForwarding,
    refusing(
      contracts.opsDeleteForwarding,
      refusalOf(contracts.opsDeleteForwarding)
    )
  ),
  implement(contracts.opsCreateHeartbeat, () =>
    requirePersonApproval(contracts.opsCreateHeartbeat).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateHeartbeat, () =>
    requirePersonApproval(contracts.opsUpdateHeartbeat).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsDeleteHeartbeat,
    refusing(
      contracts.opsDeleteHeartbeat,
      refusalOf(contracts.opsDeleteHeartbeat)
    )
  ),
  implement(contracts.opsPingHeartbeat, () =>
    requirePersonApproval(contracts.opsPingHeartbeat).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsPingHeartbeatWithPost, () =>
    requirePersonApproval(contracts.opsPingHeartbeatWithPost).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsPingHeartbeatWithPut, () =>
    requirePersonApproval(contracts.opsPingHeartbeatWithPut).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsPingHeartbeatWithPatch, () =>
    requirePersonApproval(contracts.opsPingHeartbeatWithPatch).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsCreateNotificationRule, () =>
    requirePersonApproval(contracts.opsCreateNotificationRule).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateNotificationRule, () =>
    requirePersonApproval(contracts.opsUpdateNotificationRule).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsDeleteNotificationRule,
    refusing(
      contracts.opsDeleteNotificationRule,
      refusalOf(contracts.opsDeleteNotificationRule)
    )
  ),
  implement(contracts.opsCreateRoutingRule, () =>
    requirePersonApproval(contracts.opsCreateRoutingRule).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateRoutingRule, () =>
    requirePersonApproval(contracts.opsUpdateRoutingRule).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsDeleteRoutingRule,
    refusing(
      contracts.opsDeleteRoutingRule,
      refusalOf(contracts.opsDeleteRoutingRule)
    )
  ),
  implement(contracts.opsChangeRoutingRuleOrder, () =>
    requirePersonApproval(contracts.opsChangeRoutingRuleOrder).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsCreateAlert, () =>
    requirePersonApproval(contracts.opsCreateAlert).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsDeleteAlert,
    refusing(contracts.opsDeleteAlert, refusalOf(contracts.opsDeleteAlert))
  ),
  implement(contracts.opsAckAlert, () =>
    requirePersonApproval(contracts.opsAckAlert).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsAssignAlert, () =>
    requirePersonApproval(contracts.opsAssignAlert).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsAddResponder, () =>
    requirePersonApproval(contracts.opsAddResponder).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsAddExtraPropertyToAlert, () =>
    requirePersonApproval(contracts.opsAddExtraPropertyToAlert).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsDeleteExtraPropertyFromAlert,
    refusing(
      contracts.opsDeleteExtraPropertyFromAlert,
      refusalOf(contracts.opsDeleteExtraPropertyFromAlert)
    )
  ),
  implement(contracts.opsAddTags, () =>
    requirePersonApproval(contracts.opsAddTags).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsDeleteTags,
    refusing(contracts.opsDeleteTags, refusalOf(contracts.opsDeleteTags))
  ),
  implement(
    contracts.opsAddServices,
    refusing(contracts.opsAddServices, refusalOf(contracts.opsAddServices))
  ),
  implement(
    contracts.opsRemoveServices,
    refusing(
      contracts.opsRemoveServices,
      refusalOf(contracts.opsRemoveServices)
    )
  ),
  implement(contracts.opsCloseAlert, () =>
    requirePersonApproval(contracts.opsCloseAlert).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsEscalateAlert, () =>
    requirePersonApproval(contracts.opsEscalateAlert).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsExecuteAlertAction, () =>
    requirePersonApproval(contracts.opsExecuteAlertAction).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsSnoozeAlert, () =>
    requirePersonApproval(contracts.opsSnoozeAlert).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsUnackAlert, () =>
    requirePersonApproval(contracts.opsUnackAlert).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsAddAlertNote, () =>
    requirePersonApproval(contracts.opsAddAlertNote).pipe(Effect.flatMap(act))
  ),
  implement(contracts.opsUpdateAlertNote, () =>
    requirePersonApproval(contracts.opsUpdateAlertNote).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsDeleteAlertNote,
    refusing(
      contracts.opsDeleteAlertNote,
      refusalOf(contracts.opsDeleteAlertNote)
    )
  ),
  implement(contracts.opsUpdateAlertPriority, () =>
    requirePersonApproval(contracts.opsUpdateAlertPriority).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateAlertMessage, () =>
    requirePersonApproval(contracts.opsUpdateAlertMessage).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsUpdateAlertDescription, () =>
    requirePersonApproval(contracts.opsUpdateAlertDescription).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsCreateSync,
    refusing(contracts.opsCreateSync, refusalOf(contracts.opsCreateSync))
  ),
  implement(contracts.opsUpdateSync, () =>
    requirePersonApproval(contracts.opsUpdateSync).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsDeleteSync,
    refusing(contracts.opsDeleteSync, refusalOf(contracts.opsDeleteSync))
  ),
  implement(
    contracts.opsSyncActionsCreate,
    refusing(
      contracts.opsSyncActionsCreate,
      refusalOf(contracts.opsSyncActionsCreate)
    )
  ),
  implement(
    contracts.opsSyncActionsUpdate,
    refusing(
      contracts.opsSyncActionsUpdate,
      refusalOf(contracts.opsSyncActionsUpdate)
    )
  ),
  implement(
    contracts.opsSyncActionsDelete,
    refusing(
      contracts.opsSyncActionsDelete,
      refusalOf(contracts.opsSyncActionsDelete)
    )
  ),
  implement(contracts.opsSyncActionsReorder, () =>
    requirePersonApproval(contracts.opsSyncActionsReorder).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsSyncActionGroupsCreate1,
    refusing(
      contracts.opsSyncActionGroupsCreate1,
      refusalOf(contracts.opsSyncActionGroupsCreate1)
    )
  ),
  implement(
    contracts.opsSyncActionGroupsUpdate1,
    refusing(
      contracts.opsSyncActionGroupsUpdate1,
      refusalOf(contracts.opsSyncActionGroupsUpdate1)
    )
  ),
  implement(
    contracts.opsSyncActionGroupsDelete1,
    refusing(
      contracts.opsSyncActionGroupsDelete1,
      refusalOf(contracts.opsSyncActionGroupsDelete1)
    )
  ),
  implement(contracts.opsReorder1, () =>
    requirePersonApproval(contracts.opsReorder1).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsCreateGlobalPolicy,
    refusing(
      contracts.opsCreateGlobalPolicy,
      refusalOf(contracts.opsCreateGlobalPolicy)
    )
  ),
  implement(
    contracts.opsPutGlobalPolicies,
    refusing(
      contracts.opsPutGlobalPolicies,
      refusalOf(contracts.opsPutGlobalPolicies)
    )
  ),
  implement(contracts.opsDeleteGlobalPolicies, () =>
    requirePersonApproval(contracts.opsDeleteGlobalPolicies).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsPoliciesCreateGlobalPolicy, () =>
    requirePersonApproval(contracts.opsPoliciesCreateGlobalPolicy).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsEnableGlobalPolicy, () =>
    requirePersonApproval(contracts.opsEnableGlobalPolicy).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsDisableGlobalPolicy, () =>
    requirePersonApproval(contracts.opsDisableGlobalPolicy).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsPutTeamPolicies,
    refusing(
      contracts.opsPutTeamPolicies,
      refusalOf(contracts.opsPutTeamPolicies)
    )
  ),
  implement(
    contracts.opsTeamPoliciesPutTeamPolicies,
    refusing(
      contracts.opsTeamPoliciesPutTeamPolicies,
      refusalOf(contracts.opsTeamPoliciesPutTeamPolicies)
    )
  ),
  implement(
    contracts.opsTeamPoliciesDeleteGlobalPolicies,
    refusing(
      contracts.opsTeamPoliciesDeleteGlobalPolicies,
      refusalOf(contracts.opsTeamPoliciesDeleteGlobalPolicies)
    )
  ),
  implement(contracts.opsTeamPoliciesCreateGlobalPolicy, () =>
    requirePersonApproval(contracts.opsTeamPoliciesCreateGlobalPolicy).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsTeamPoliciesEnableGlobalPolicy, () =>
    requirePersonApproval(contracts.opsTeamPoliciesEnableGlobalPolicy).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsTeamPoliciesDisableGlobalPolicy, () =>
    requirePersonApproval(contracts.opsTeamPoliciesDisableGlobalPolicy).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(contracts.opsEnableOperations, () =>
    requirePersonApproval(contracts.opsEnableOperations).pipe(
      Effect.flatMap(act)
    )
  ),
  implement(
    contracts.opsCreateJecChannel,
    refusing(
      contracts.opsCreateJecChannel,
      refusalOf(contracts.opsCreateJecChannel)
    )
  ),
  implement(
    contracts.opsDeleteJecChannel,
    refusing(
      contracts.opsDeleteJecChannel,
      refusalOf(contracts.opsDeleteJecChannel)
    )
  ),
  implement(contracts.opsAddAttachment, () =>
    requirePersonApproval(contracts.opsAddAttachment).pipe(Effect.flatMap(act))
  ),
  implement(
    contracts.opsDeleteAttachment,
    refusing(
      contracts.opsDeleteAttachment,
      refusalOf(contracts.opsDeleteAttachment)
    )
  ),
  implement(
    contracts.opsSendJecAction,
    refusing(contracts.opsSendJecAction, refusalOf(contracts.opsSendJecAction))
  ),
  implement(
    contracts.opsUpdateStakeholderCommsPage,
    refusing(
      contracts.opsUpdateStakeholderCommsPage,
      refusalOf(contracts.opsUpdateStakeholderCommsPage)
    )
  ),
  implement(
    contracts.opsSoftDeleteStakeholderCommsPage,
    refusing(
      contracts.opsSoftDeleteStakeholderCommsPage,
      refusalOf(contracts.opsSoftDeleteStakeholderCommsPage)
    )
  ),
  implement(
    contracts.opsCreateStakeholderCommsPage,
    refusing(
      contracts.opsCreateStakeholderCommsPage,
      refusalOf(contracts.opsCreateStakeholderCommsPage)
    )
  ),
  implement(
    contracts.opsPermanentDeleteStakeholderCommsPage,
    refusing(
      contracts.opsPermanentDeleteStakeholderCommsPage,
      refusalOf(contracts.opsPermanentDeleteStakeholderCommsPage)
    )
  ),
  implement(
    contracts.opsDeleteStakeholderCommsPage,
    refusing(
      contracts.opsDeleteStakeholderCommsPage,
      refusalOf(contracts.opsDeleteStakeholderCommsPage)
    )
  ),
  implement(
    contracts.opsDeleteStakeholderCommsPagePermanentlyAlias,
    refusing(
      contracts.opsDeleteStakeholderCommsPagePermanentlyAlias,
      refusalOf(contracts.opsDeleteStakeholderCommsPagePermanentlyAlias)
    )
  ),
  implement(
    contracts.opsRecoverStakeholderCommsPage,
    refusing(
      contracts.opsRecoverStakeholderCommsPage,
      refusalOf(contracts.opsRecoverStakeholderCommsPage)
    )
  ),
  implement(
    contracts.opsRecoverDeletedStakeholderCommsPage,
    refusing(
      contracts.opsRecoverDeletedStakeholderCommsPage,
      refusalOf(contracts.opsRecoverDeletedStakeholderCommsPage)
    )
  ),
  implement(
    contracts.opsUnpublishStakeholderCommsPage,
    refusing(
      contracts.opsUnpublishStakeholderCommsPage,
      refusalOf(contracts.opsUnpublishStakeholderCommsPage)
    )
  ),
  implement(
    contracts.opsCreateStakeholderCommsDraftPage,
    refusing(
      contracts.opsCreateStakeholderCommsDraftPage,
      refusalOf(contracts.opsCreateStakeholderCommsDraftPage)
    )
  ),
  implement(
    contracts.opsUpdateStakeholderCommsDraftPage,
    refusing(
      contracts.opsUpdateStakeholderCommsDraftPage,
      refusalOf(contracts.opsUpdateStakeholderCommsDraftPage)
    )
  ),
  implement(
    contracts.opsDeleteStakeholderCommsDraftPage,
    refusing(
      contracts.opsDeleteStakeholderCommsDraftPage,
      refusalOf(contracts.opsDeleteStakeholderCommsDraftPage)
    )
  ),
  implement(
    contracts.opsPublishStakeholderCommsDraftPage,
    refusing(
      contracts.opsPublishStakeholderCommsDraftPage,
      refusalOf(contracts.opsPublishStakeholderCommsDraftPage)
    )
  ),
  implement(
    contracts.opsBatchProcessStakeholderCommsComponents,
    refusing(
      contracts.opsBatchProcessStakeholderCommsComponents,
      refusalOf(contracts.opsBatchProcessStakeholderCommsComponents)
    )
  ),
  implement(
    contracts.opsCreateStakeholderCommsIncident,
    refusing(
      contracts.opsCreateStakeholderCommsIncident,
      refusalOf(contracts.opsCreateStakeholderCommsIncident)
    )
  ),
  implement(
    contracts.opsUpdateStakeholderCommsIncident,
    refusing(
      contracts.opsUpdateStakeholderCommsIncident,
      refusalOf(contracts.opsUpdateStakeholderCommsIncident)
    )
  ),
  implement(
    contracts.opsCreateStakeholderCommsStakeholder,
    refusing(
      contracts.opsCreateStakeholderCommsStakeholder,
      refusalOf(contracts.opsCreateStakeholderCommsStakeholder)
    )
  ),
  implement(
    contracts.opsUpdateStakeholderCommsStakeholder,
    refusing(
      contracts.opsUpdateStakeholderCommsStakeholder,
      refusalOf(contracts.opsUpdateStakeholderCommsStakeholder)
    )
  ),
  implement(
    contracts.opsDeleteStakeholderCommsStakeholder,
    refusing(
      contracts.opsDeleteStakeholderCommsStakeholder,
      refusalOf(contracts.opsDeleteStakeholderCommsStakeholder)
    )
  ),
  implement(
    contracts.opsBulkCreateStakeholderCommsStakeholders,
    refusing(
      contracts.opsBulkCreateStakeholderCommsStakeholders,
      refusalOf(contracts.opsBulkCreateStakeholderCommsStakeholders)
    )
  ),
  implement(
    contracts.opsBulkDeleteStakeholderCommsStakeholders,
    refusing(
      contracts.opsBulkDeleteStakeholderCommsStakeholders,
      refusalOf(contracts.opsBulkDeleteStakeholderCommsStakeholders)
    )
  ),
  implement(
    contracts.opsResendStakeholderCommsStakeholderInvite,
    refusing(
      contracts.opsResendStakeholderCommsStakeholderInvite,
      refusalOf(contracts.opsResendStakeholderCommsStakeholderInvite)
    )
  ),
  implement(
    contracts.opsRemoveStakeholderCommsStakeholderAssignment,
    refusing(
      contracts.opsRemoveStakeholderCommsStakeholderAssignment,
      refusalOf(contracts.opsRemoveStakeholderCommsStakeholderAssignment)
    )
  ),
  implement(
    contracts.opsCreateStakeholderCommsSubscriber,
    refusing(
      contracts.opsCreateStakeholderCommsSubscriber,
      refusalOf(contracts.opsCreateStakeholderCommsSubscriber)
    )
  ),
  implement(
    contracts.opsUnsubscribeStakeholderCommsSubscriber,
    refusing(
      contracts.opsUnsubscribeStakeholderCommsSubscriber,
      refusalOf(contracts.opsUnsubscribeStakeholderCommsSubscriber)
    )
  ),
  implement(
    contracts.opsCreateStakeholderCommsGroup,
    refusing(
      contracts.opsCreateStakeholderCommsGroup,
      refusalOf(contracts.opsCreateStakeholderCommsGroup)
    )
  ),
  implement(
    contracts.opsUpdateStakeholderCommsGroup,
    refusing(
      contracts.opsUpdateStakeholderCommsGroup,
      refusalOf(contracts.opsUpdateStakeholderCommsGroup)
    )
  ),
  implement(
    contracts.opsDeleteStakeholderCommsGroup,
    refusing(
      contracts.opsDeleteStakeholderCommsGroup,
      refusalOf(contracts.opsDeleteStakeholderCommsGroup)
    )
  ),
  implement(
    contracts.opsAddStakeholderCommsGroupMembers,
    refusing(
      contracts.opsAddStakeholderCommsGroupMembers,
      refusalOf(contracts.opsAddStakeholderCommsGroupMembers)
    )
  ),
  implement(
    contracts.opsRemoveStakeholderCommsGroupMembers,
    refusing(
      contracts.opsRemoveStakeholderCommsGroupMembers,
      refusalOf(contracts.opsRemoveStakeholderCommsGroupMembers)
    )
  ),
  implement(
    contracts.opsBulkDeleteStakeholderCommsGroups,
    refusing(
      contracts.opsBulkDeleteStakeholderCommsGroups,
      refusalOf(contracts.opsBulkDeleteStakeholderCommsGroups)
    )
  ),
  implement(
    contracts.opsDeleteStakeholderCommsSubscribers,
    refusing(
      contracts.opsDeleteStakeholderCommsSubscribers,
      refusalOf(contracts.opsDeleteStakeholderCommsSubscribers)
    )
  ),
];
