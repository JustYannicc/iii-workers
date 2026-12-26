// What a change does or sets off, in words of each length. The words get fewer, and end in capitals the
// README explains, but every length says all of it: what follows is not in the call, and nothing in a
// line would show that some of it is missing. tests/phrases.test.ts holds each to its facts.
import type { Phrase } from "./words.ts";

/** What happens to its commits. Left out, the project, the target branch or the merge request decides. */
export const MAY_SQUASH: Phrase = { brief: "SQUASH?", full: "may squash" };
export const NOT_SQUASHED: Phrase = {
  brief: "NO SQUASH",
  full: "not squashed",
  spare: "no squash",
};
/** GitLab passes over it, and says nothing, where a rule of the target branch forbids it, which its API does not tell. */
export const SQUASHED: Phrase = {
  brief: "SQUASH ON?",
  full: "squashed unless a rule forbids it",
  small: "squash on?",
  spare: "squashed if allowed",
};
/** The same for one that is only opened: a rule of its target branch, which GitLab does not tell, goes first. */
export const TO_SQUASH: Phrase = {
  brief: "SQUASH ON?",
  full: "to be squashed unless a rule forbids it",
};
export const NOT_TO_SQUASH: Phrase = {
  brief: "SQUASH OFF?",
  full: "not to be squashed unless a rule says so",
};

/** GitLab puts the commits onto a target that is ahead before it merges them, and runs no pipeline again. */
export const MAY_REBASE: Phrase = {
  brief: "REBASE?",
  full: "GitLab may rebase it first",
  small: "rebase?",
  spare: "may rebase first",
};

/** What becomes of the branch of one that is only opened. */
export const THEN_DELETES: Phrase = {
  brief: "MERGE DELETES BRANCH",
  full: "once merged deletes its branch",
  spare: "merging deletes its branch",
};
export const THEN_KEEPS: Phrase = {
  brief: "KEEPS BRANCH",
  full: "once merged keeps its branch",
  spare: "keeps its branch",
};
/** What a change of a merge request's state or target does. */
export const STOPS: Phrase = {
  brief: "STOPS ENVS",
  full: "Stops its environments",
};
export const UNAPPROVES: Phrase = {
  brief: "REMOVES APPROVALS",
  full: "Removes its approvals",
};
export const RETARGETS: Phrase = {
  brief: "UNDOES SET MERGE+APPROVALS",
  full: "Cancels a set merge. May undo approvals",
};

/** Who can read an issue that is not confidential, which is what the word means. */
export const OPEN_TO_ALL: Phrase = {
  brief: "NOT CONFIDENTIAL",
  full: "not confidential: all who see the project read it",
  spare: "not confidential",
};
/** What an issue without a description gets, through the API as on its page. */
export const TEMPLATE: Phrase = {
  brief: "ADDS ANY TEMPLATE, MAY TELL PEOPLE, RUN COMMANDS",
  full: "Adds the project's own template, if any, which may tell people and run /commands",
  small: "Adds any template, may tell people, run /commands",
  spare: "Adds any project template, may tell people, run /commands",
};

/** What a deleted branch takes along. */
export const LOST: Phrase = {
  brief: "MRS FROM IT CLOSE, MRS INTO IT LOSE TARGET, STOPS ENVS",
  full: "MRs from it close, those into it lose their target, its environments stop",
};

/** A label put on something: GitLab makes one that does not exist yet. */
export const MADE: Phrase = {
  brief: " (NEW?)",
  full: " (made if missing)",
  small: " (new?)",
};

/** Which branches' pipelines get a variable, what becomes of a $ in it, and who can read it in a log. */
export const PROTECTED: Phrase = {
  brief: "PROTECTED BRANCHES ONLY",
  full: "only for protected branches",
};
export const UNPROTECTED: Phrase = {
  brief: "FOR EVERY BRANCH",
  full: "NOT protected: every branch gets it",
};
export const KEPT: Phrase = { brief: "KEEPS $", full: "$ in it kept" };
export const EXPANDED: Phrase = {
  brief: "EXPANDS $",
  full: "$ in it expanded",
};
export const LOGGED: Phrase = {
  brief: "SHOWN IN LOGS",
  full: "shown in job logs",
};
export const REPLACED: Phrase = {
  brief: "; REPLACES A VALUE FOR GOOD",
  full: "; the value it REPLACES is gone for good",
};
export const USED: Phrase = {
  brief: "ALL NEXT PIPELINES USE IT",
  full: "Everyone's next pipelines use it",
};
/**
 * One of the same name for all environments, or a group's or the instance's, is used once this is gone.
 * https://docs.gitlab.com/ci/variables/#cicd-variable-precedence
 */
export const UNUSED: Phrase = {
  brief: "ALL NEXT PIPELINES TAKE ANOTHER OF THAT NAME, OR NONE",
  full: "Everyone's next pipelines do without it, or take another of that name",
};

/**
 * What somebody can do in a project in each role, the most of it that matters: who reads the code, who
 * changes it, who reads its secrets, who lets others in.
 * https://docs.gitlab.com/user/permissions/#project-permissions
 */
export const GUEST: Phrase = {
  brief: "SEES ISSUES",
  full: "They can see its issues and comment",
  spare: "Can see its issues, comment",
};
export const PLANNER: Phrase = {
  brief: "READS CODE+CONFIDENTIAL ISSUES, MANAGES ISSUES",
  full: "They can read its code and all its issues, confidential ones too, and change and delete issues and wiki pages",
  small: "Can read code, confidential issues, manage issues",
  spare: "Can read its code and confidential issues, change and delete issues",
};
export const REPORTER: Phrase = {
  brief: "READS CODE+CONFIDENTIAL ISSUES",
  full: "They can read all its code and issues, confidential ones too",
  small: "Can read code, confidential issues",
  spare: "Can read its code and confidential issues",
};
export const SECURITY_MANAGER: Phrase = {
  brief: "READS CODE+CONFIDENTIAL ISSUES, MANAGES SECURITY",
  full: "They can read all its code and issues, confidential ones too, and manage its security findings and scans",
  small: "Can read code, confidential issues, manage security",
  spare: "Can read its code and confidential issues, manage its security scans",
};
export const DEVELOPER: Phrase = {
  brief: "READS CODE+CONFIDENTIAL ISSUES, PUSHES, RUNS CI",
  full: "They can read all its code and issues, confidential ones too, push to unprotected branches, run pipelines",
  small: "Can read code, confidential issues, push, run CI",
  spare: "Can read its code and confidential issues, push, run pipelines",
};
export const MAINTAINER: Phrase = {
  brief: "LETS OTHERS IN, CI SECRETS, SETTINGS, ALL PUSHES",
  full: "They can let others in themselves, read and change its CI/CD variables, change its settings, push to protected branches",
  small: "Can let others in, read CI secrets, change settings, push anywhere",
  spare:
    "Can let others in, read its CI/CD variables, change settings, push to protected branches",
};
export const OWNER: Phrase = {
  brief: "LETS OTHERS IN, CI SECRETS, PUBLISHES+DELETES IT",
  full: "They can let others in themselves, read and change its CI/CD variables, make it public, move it and delete it",
  small: "Can let others in, read CI secrets, make it public, delete it",
  spare:
    "Can let others in, read its CI/CD variables, make it public, delete it",
};
/** Who may change members may change their own end date too. */
export const MOVES_END: Phrase = {
  brief: "MOVES THAT DATE",
  full: "They can move that date themselves",
  spare: "Can move that date",
};
/** A role lowered in the project leaves what a group invited to it gives. */
export const GROUP_MORE: Phrase = {
  brief: "A GROUP MAY GIVE MORE",
  full: "A group may still give them more",
  spare: "A group may give more",
};
/** What a seat costs, and whether one is taken, GitLab does not say beforehand. */
export const SEAT: Phrase = {
  brief: "MAY TAKE A PAID SEAT",
  full: "May take a paid seat",
};
/** Not to who turned such mails off. */
export const MAILS_THEM: Phrase = {
  brief: "MAY MAIL THEM",
  full: "GitLab may mail them",
  spare: "May mail them",
};

/** Whether somebody removed still gets in, which only a group or an open project lets them. */
export const SHUT_OUT: Phrase = {
  brief: "NO LONGER IN AS A MEMBER",
  full: "As a member they can no longer open it: no group lets them in",
  spare: "As a member they can no longer open it",
};
/** The same of somebody GitLab had not let in yet. */
export const STAYS_OUT: Phrase = {
  brief: "STAYS OUT AS A MEMBER",
  full: "As a member they stay out: no group lets them in",
  spare: "As a member they stay out",
};
export const MAY_STAY: Phrase = {
  brief: "A GROUP MAY LET THEM IN",
  full: "A group may still let them in",
};
export const STILL_PUBLIC: Phrase = {
  brief: "STILL READ IT: PUBLIC",
  full: "It is public: they can still read it, as anybody can",
  spare: "They can still read it: it is public",
};
export const STILL_INTERNAL: Phrase = {
  brief: "MAY STILL READ IT: INTERNAL",
  full: "It is internal: they may still read it, as others signed in can",
  spare: "They may still read it: it is internal",
};
/** What goes with somebody removed. On-call rotations and escalation rules are on paid plans. */
export const ENDS_THEIRS: Phrase = {
  brief: "ENDS INVITATIONS THEY SENT+ON-CALL+ESCALATIONS",
  full: "Ends invitations they sent, their on-call shifts and escalation rules that call them",
  spare: "Ends invitations they sent, on-call shifts, escalations to them",
};

/**
 * Who gets in by an invitation: GitLab asks nobody who opens its link whether it was sent to them. And what
 * it does to who has an account of that address: it writes the role and the end over what they have.
 */
export const BY_LINK: Phrase = {
  brief: "LINK LETS ANYBODY IN, RESETS THAT ADDRESS'S ROLE+END",
  full: "Whoever opens the link in that mail gets in. An account with that address gets this role and end at once, in place of its own",
  small: "Its link lets anybody in. Resets that address's role and end",
  spare:
    "Its link lets anybody in. An account of that address gets this role and end instead of its own",
};
export const LINK_ENDS: Phrase = {
  brief: "ITS LINK ENDS",
  full: "The link in its mail stops working",
  spare: "Its link stops working",
};
/** Of an invitation taken back GitLab sends no mail. */
export const UNTOLD: Phrase = {
  brief: "NOT TOLD",
  full: "GitLab does not tell them",
  spare: "They are not told",
};
export const ASK_AGAIN: Phrase = {
  brief: "CAN ASK AGAIN",
  full: "They can ask again",
};

/** What a rule of its own does to a branch besides: its pipelines are trusted with more. */
export const GETS_VARIABLES: Phrase = {
  brief: "CI GETS PROTECTED VARIABLES",
  full: "Its pipelines get the protected CI/CD variables",
  spare: "Its CI gets the protected variables",
};
export const LOSES_VARIABLES: Phrase = {
  brief: "CI LOSES PROTECTED VARIABLES",
  full: "Its pipelines no longer get the protected CI/CD variables",
  small: "CI loses protected variables",
  spare: "Its CI loses the protected variables",
};
export const FORCE: Phrase = {
  brief: "FORCE PUSH TOO",
  full: "Who may push may also force push, over others' commits",
  small: "Force push too",
  spare: "Who may push may force push",
};
export const NO_FORCE: Phrase = {
  brief: "NO FORCE PUSH",
  full: "No force push",
};
/** What a branch without a rule is open to. */
export const OPENS: Phrase = {
  brief: "DEVELOPERS+ PUSH, FORCE PUSH, DELETE",
  full: "Every Developer and up can then push to it, force push over others' commits and delete it",
  small: "Developers+ can then push, force push, delete",
  spare: "Every Developer and up can then push, force push and delete it",
};
/** The same for the default branch, which GitLab lets nobody delete. */
export const OPENS_DEFAULT: Phrase = {
  brief: "DEVELOPERS+ PUSH, FORCE PUSH",
  full: "Every Developer and up can then push to it and force push over others' commits",
  small: "Developers+ can then push, force push",
  spare: "Every Developer and up can then push and force push",
};
/** The same for a pattern with the default branch in it, which is open to all but being deleted. */
export const OPENS_MOST: Phrase = {
  brief: "DEVELOPERS+ PUSH+FORCE PUSH ALL, DELETE ALL BUT DEFAULT",
  full: "Every Developer and up can then push to all of them, the default branch too, force push over others' commits, and delete all but the default",
  small: "Developers+ can push, force push all, delete all but the default",
  spare:
    "Every Developer and up can then push and force push all of them, delete all but the default",
};
/**
 * An approval rule or a status check that names branches loses this one, and one left without any counts
 * for all: https://gitlab.com/gitlab-org/gitlab/-/blob/master/ee/app/models/approval_project_rule.rb
 */
export const SPREADS: Phrase = {
  brief: "ANY APPROVAL RULES SPREAD",
  full: "Any approval rules and checks for it alone then count for every branch",
  spare: "Any approval rules for it alone spread to every branch",
};
/** The same where nothing protects it any more, which those for all protected branches ask for. */
export const FREED: Phrase = {
  brief: "ANY APPROVAL RULES END/SPREAD",
  full: "Any approval rules for protected branches then skip it, those for it alone count for every branch",
  small: "Any approval rules end or spread",
  spare: "Any approval rules end, or spread to every branch",
};

/** Who can open a project made in a group. */
export const GROUP_OPENS: Phrase = {
  brief: "THE WHOLE GROUP CAN OPEN IT",
  full: "Everybody with access to the group can open it at once, each in their role there",
  spare: "Everybody with access to the group can open it",
};
/** What archiving does to who works in it. */
export const READ_ONLY: Phrase = {
  brief: "NOBODY CAN CHANGE IT",
  full: "Nobody can push, comment or change anything in it until it is brought back",
  spare: "Nobody can change anything in it until it is brought back",
};
/**
 * What archiving ends, and bringing back does not undo:
 * https://docs.gitlab.com/user/project/working_with_projects/#archive-a-project
 */
export const ARCHIVES: Phrase = {
  brief:
    "ENDS WEBSITE+DOMAINS+FORK MRS, TELLS THOSE IN THEM, MAYBE FORK LINKS FOR GOOD, STOPS SCHEDULES+MIRRORS",
  full: "Any website goes with its domains, and open MRs from and to forks close, telling who is in them. Its fork links may end for good. Schedules and pull mirrors stop",
  spare:
    "Ends any website, domains, MRs with forks (tells those in them), maybe its fork links for good. Stops schedules, mirrors",
};
/** What goes on by itself once a project is back. */
export const MOVES_AGAIN: Phrase = {
  brief: "ALL CAN CHANGE IT, SCHEDULES+MIRRORS RUN",
  full: "Whoever works in it can change it again. Its schedules and pull mirrors run again by themselves",
  small: "It can be changed again, schedules and mirrors run",
  spare:
    "It can be changed again. Its schedules and pull mirrors run by themselves",
};
export const NOT_BACK: Phrase = {
  brief: "WEBSITE+DOMAINS STAY GONE",
  full: "Its website stays gone until a pipeline makes it, its domains for good",
  spare: "Its website and domains stay gone",
};
/**
 * What becomes of a project marked for deletion. Its administrator sets the days, 1 to 90:
 * https://docs.gitlab.com/administration/settings/visibility_and_access_controls/#retention-period
 */
export const GONE_LATER: Phrase = {
  brief:
    "GONE FOR GOOD IN 1-90 DAYS (GITLAB.COM: 30), OWNERS CAN UNDO TILL THEN",
  full: "In some days (30 on GitLab.com, elsewhere 1 to 90) all that is in it is gone for good; until then its owners can bring it back",
  small:
    "Gone for good in 1-90 days (GitLab.com: 30), till then owners can undo it",
  spare:
    "In some days (30 on GitLab.com, else 1 to 90) all in it is gone for good; till then owners can bring it back",
};
/**
 * What marking it does at once: GitLab renames it, and leads links, clones and pushes on from the old
 * address, but neither the CI files other projects include from it nor the names of its images.
 */
export const STOPS_NOW: Phrase = {
  brief: "NOW READ-ONLY, NO SCHEDULES, NEW PATH BREAKS OTHERS' CI+IMAGES",
  full: "At once nobody can change anything in it, its schedules stop, and it gets a new address: CI files that others include from it and images they pull from it break",
  small:
    "Now read-only, no schedules; new address breaks others' CI and images",
  spare:
    "At once: read-only, no schedules, new address: others' CI includes, images from it break",
};
/** Whom GitLab mails about it: before 19.0 maintainers too, since it has a new address. */
export const TELLS_OWNERS: Phrase = {
  brief: "TELLS OWNERS/MAINTAINERS",
  full: "GitLab mails its owners, before 19.0 its maintainers too",
  small: "Tells owners, maybe maintainers",
  spare: "Tells its owners, maybe its maintainers",
};
/** Whom it mails about the address a project gets again. */
export const TELLS_MAINTAINERS: Phrase = {
  brief: "TELLS OWNERS+MAINTAINERS",
  full: "GitLab mails its owners and maintainers",
  spare: "Tells its owners, maintainers",
};
/**
 * What a new address breaks at once: GitLab leads nothing on that names the project by its path. A website
 * may have an address of its own, and a cloud's trust in the project's jobs may go by its number.
 * https://docs.gitlab.com/user/project/repository/#repository-path-changes and
 * https://docs.gitlab.com/ci/secrets/id_token_authentication/#token-payload
 */
export const BREAKS_BY_PATH: Phrase = {
  brief: "BREAKS OTHERS' CI+IMAGES, MAYBE WEBSITE LINKS+CLOUD LOGINS",
  full: "At once it breaks CI files that others include from it, images they pull from it, and maybe links to its website and its jobs' logins to a cloud",
  small: "Now breaks others' CI and images, maybe website links, cloud logins",
  spare:
    "Breaks others' CI includes and images at once, maybe links to its website and its jobs' cloud logins",
};
/** The same beside an address another project had, whose cloud logins are said on their own. */
export const BREAKS_LINKS: Phrase = {
  brief: "BREAKS OTHERS' CI+IMAGES, MAYBE WEBSITE LINKS",
  full: "At once it breaks CI files that others include from it, images they pull from it, and maybe links to its website",
  small: "Now breaks others' CI and images, maybe website links",
  spare:
    "Breaks others' CI includes and images at once, maybe links to its website",
};
/** What the old address still does. */
export const LED_ON: Phrase = {
  brief: "OLD LINKS+CLONES WORK TILL IT IS TAKEN",
  full: "Links, clones and pushes are led on from the old address until another project takes it",
  small: "Old links and clones work till another project takes it",
  spare:
    "Old links, clones and pushes work until another project takes the old one",
};
/** A merge needs less than before. */
export const LOOSENS_MERGES: Phrase = {
  brief: "LOOSENS MERGING",
  full: "This LOOSENS what a merge needs",
};
/** The same of the method: only a merge commit takes a branch that is behind, untested on what is new. */
export const MERGES_BEHIND: Phrase = {
  brief: "MRS BEHIND MERGE TOO",
  full: "Merge requests behind their target can then merge too",
};
/** A setting merges nothing by itself, but what is set to merge is looked at again with the next event. */
export const SET_MERGES: Phrase = {
  brief: "A SET MERGE MAY FOLLOW",
  full: "One set to merge by itself may then go through with the next thing that happens to it",
  small: "A set merge may follow",
  spare: "One set to merge by itself may then go through",
};
export const SKIPS_CI: Phrase = {
  brief: "MERGES MAY START NO CI",
  full: "Merges may then start no pipeline",
};
export const CI_AGAIN: Phrase = {
  brief: "MERGES MAY START CI AGAIN",
  full: "Merges may then start pipelines again",
};
/** https://docs.gitlab.com/user/project/merge_requests/auto_merge/#require-a-successful-pipeline-for-merge */
export const NO_PIPELINE_NO_MERGE: Phrase = {
  brief: "NO PIPELINE, NO MERGE",
  full: "Where no pipeline runs, nothing can be merged",
};
/** https://docs.gitlab.com/user/project/merge_requests/methods/ */
export const NEEDS_REBASE: Phrase = {
  brief: "MRS BEHIND NEED A REBASE",
  full: "A merge request behind its target then needs a rebase first, by hand or by GitLab",
  spare: "Merge requests behind their target need a rebase first",
};
export const ALL_MERGES: Phrase = {
  brief: "FOR ALL IN IT",
  full: "It holds for everybody who works in it",
};
/** What opening a part of a project to others than its members shows them. */
export const OUTSIDERS_READ: Phrase = {
  brief: "OUTSIDERS READ WHAT IS THERE ALREADY",
  full: "People outside the project can then read what is there already too",
};
/**
 * What goes with the code: app/policies/project_policy.rb, `repository_disabled`. Packages have a setting of
 * their own there, and so have container images.
 */
export const GO_WITH_CODE: Phrase = {
  brief: "MRS+CI GO WITH THE CODE, PACKAGES+IMAGES STAY",
  full: "Merge requests and CI/CD are off with the code, packages and container images are not",
};
export const CI_OFF: Phrase = {
  brief: "NO PIPELINES, SCHEDULES NEITHER",
  full: "No pipeline runs then, those of schedules neither",
  spare: "No pipelines then, schedules neither",
};
export const CI_ON: Phrase = {
  brief: "PUSHES+SCHEDULES START PIPELINES",
  full: "Pushes and schedules start pipelines again",
};
/**
 * A website is kept to some only where an administrator has turned access control on, which GitLab does not
 * tell: https://docs.gitlab.com/user/project/pages/pages_access_control/
 */
export const SITE_MAY_BE_OPEN: Phrase = {
  brief: "WEBSITE OPEN TO ALL IF THIS GITLAB HAS NO ACCESS CONTROL",
  full: "The website is open to anybody if this GitLab has no access control for websites",
  spare:
    "It is open to anybody if this GitLab has no access control for websites",
};
/** What opening CI/CD shows besides: a job's log has whatever it printed. */
export const JOB_LOGS: Phrase = {
  brief: "JOB LOGS+ARTIFACTS FROM BEFORE TOO",
  full: "That is job logs and artifacts from before too, with whatever a job printed",
  spare: "Job logs and artifacts from before too",
};
/** With CI/CD off GitLab still shows a pipeline by its number, for CI systems outside it. */
export const PIPELINES_SHOW: Phrase = {
  brief: "OLD PIPELINES CAN BE LOOKED UP",
  full: "Old pipelines can still be looked up one by one, by whoever can open the project",
  spare: "Old pipelines can still be looked up one by one",
};
/** A new name leaves the address. */
export const SAME_ADDRESS: Phrase = {
  brief: "SAME ADDRESS",
  full: "Its address stays",
};
