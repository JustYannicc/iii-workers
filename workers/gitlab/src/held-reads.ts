// Reads whose answers hold what a job's reports are held back for (HELD_REPORTS): what tests printed, and
// what a security scan sent and got. Judged from the path alone, before anything is sent. Pure.
import type { Plan } from "./contracts/planned.ts";
import { segmentsOf } from "./paths.ts";

/**
 * A pipeline's tests with what each printed (system_output, stack_trace), as its JUnit reports have it.
 * test_report_summary has only counts, and why a report could not be read. GitLab takes any ending for a
 * format and drops it.
 * https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/serializers/test_case_entity.rb
 */
const TESTS = /^pipelines(?:\.[^/]*)?\/[^/]+\/test_report(?:[./]|$)/su;

/**
 * A project's findings and vulnerabilities, and one vulnerability with its finding. What the scan sent and
 * got has no one place there: a finding is its database row, with the scanner's whole entry as text in
 * raw_metadata, its description, details and location beside it (a location's param can be a header's
 * value). So nothing is taken out, the read is refused. The issues linked to one are read.
 * https://gitlab.com/gitlab-org/gitlab/-/blob/master/ee/lib/api/entities/vulnerability.rb
 * https://gitlab.com/gitlab-org/gitlab/-/blob/master/ee/app/serializers/vulnerabilities/finding_entity.rb
 */
const FINDINGS = /^vulnerabilit(?:ies|y_findings)(?:[./]|$)/su;
const ONE_FINDING = /^vulnerabilities(?:\.[^/]*)?\/[^/]+$/su;
/** The same as a file, archived ones too: it has each one's description and location. */
const EXPORTED =
  /^security(?:\.[^/]*)?\/vulnerability_(?:archive_)?exports(?:\.[^/]*)?\/[^/]+\/download(?:[./]|$)/su;

const PLACES = new Set(["groups", "projects"]);

/** Why a read is not offered, or nothing for any other path. */
export const heldRead = (path: string): Plan | undefined => {
  const [first = "", ...rest] = segmentsOf(path) ?? [];
  const whole = [first, ...rest].join("/");
  const below = PLACES.has(first) ? rest.slice(1).join("/") : "";
  if (TESTS.test(below)) {
    return {
      capability: "Reading a pipeline's test report",
      reason:
        "it has what the tests printed, where a masked variable stands in clear, and a secret never reaches an agent.",
      route:
        "gitlab::job::log has what the tests printed, with masked variables replaced; test_report_summary in place of test_report has the counts.",
    };
  }
  return FINDINGS.test(below) || ONE_FINDING.test(whole) || EXPORTED.test(whole)
    ? {
        capability: "Reading what a security scan found",
        reason:
          "it can hold the scan's requests and answers, or a secret that was found, in more than one field, and a secret never reaches an agent.",
        route:
          "a person opens the vulnerability report in GitLab. The issues linked to one are under /vulnerabilities/{id}/issue_links.",
      }
    : undefined;
};
