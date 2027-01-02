// Every function the worker serves, in one layer the worker and the tests share. It needs the
// two doors (`Public`, `Session`), the pace and the settings; index.ts gives the real ones.
import { Layer } from "effect";
import { serve } from "iii-effect";

import * as accountFunctions from "./account.ts";
import * as describe from "./describe.ts";
import * as follows from "./follows.ts";
import { lessonWatching } from "./lesson-watch.ts";
import * as member from "./member.ts";
import * as refused from "./refused.ts";
import * as timetable from "./timetable.ts";
import * as watch from "./watch.ts";

export const functions = Layer.mergeAll(
  serve(
    timetable.searchLessonsLive,
    timetable.listFiltersLive,
    timetable.getLessonLive,
    timetable.nextLessonsLive,
    member.listEnrolmentsLive,
    member.getEnrolmentLive,
    member.enrolLive,
    member.withdrawLive,
    member.listMembershipsLive,
    member.listRegistrationsLive,
    accountFunctions.getProfileLive,
    accountFunctions.updateProfileLive,
    accountFunctions.profilePictureLive,
    accountFunctions.getLivestreamLive,
    accountFunctions.listWaitlistLive,
    accountFunctions.leaveWaitlistLive,
    accountFunctions.requestInsuranceConfirmationLive,
    describe.describeEnrolLive,
    describe.describeWithdrawLive,
    describe.describeProfileUpdateLive,
    describe.describeLeaveWaitlistLive,
    describe.describeInsuranceConfirmationLive,
    describe.describePictureLive,
    describe.describeCourseLive,
    describe.describeRenewalLive,
    refused.registerForCourseLive,
    refused.renewMembershipLive,
    refused.showCardLive,
    follows.followLive,
    follows.listFollowsLive,
    follows.unfollowLive,
    watch.onEnrolmentOpeningLive,
    watch.onPlaceFreedLive,
    watch.onLessonCancelledLive,
    watch.onLessonMovedLive
  ),
  lessonWatching.layer,
  watch.checkJob.layer
);
