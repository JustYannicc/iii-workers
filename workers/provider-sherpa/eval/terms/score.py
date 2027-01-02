"""Compare paired transcripts. The verdict never changes the process exit status."""

import re

from corpus import LONG, PROJECTS


def words(text):
    return re.findall(r"[^\W_]+", text)


def contains(sentence, term):
    return re.search(r"(?<!\w)" + re.escape(term) + r"(?!\w)", sentence) is not None


def rest_errors(row, heard):
    """Align the whole sentence, then count edits outside the reference target."""
    ref, hyp = words(row["text"].lower()), words(heard.lower())
    start = stop = -1
    if row["target"]:
        before, _, _ = row["text"].partition(row["target"])
        start = len(words(before))
        stop = start + len(words(row["target"]))
    # Each cell holds (total edits, edits outside target). Resolve alignment ties
    # in favour of matching the surrounding words. Insertions inside a phrase
    # belong to it, those before or after it count against the rest.
    costs = [(j, j) for j in range(len(hyp) + 1)]
    for i, reference in enumerate(ref):
        outside = int(not start <= i < stop)
        insert = int(not start < i + 1 < stop)
        previous, costs = costs, [(i + 1, costs[0][1] + outside)]
        for j, actual in enumerate(hyp):
            diff = int(reference != actual)
            costs.append(min(
                (previous[j][0] + diff, previous[j][1] + diff * outside),
                (previous[j + 1][0] + 1, previous[j + 1][1] + outside),
                (costs[j][0] + 1, costs[j][1] + insert),
            ))
    return costs[-1][1], len(ref) - (stop - start)


def score(rows, transcripts, baseline):
    projects = skills = invented = changed = errors = total = 0
    for row, text, plain in zip(rows, transcripts, baseline, strict=True):
        target = row["target"]
        if target:
            if contains(text, target):
                if target in PROJECTS:
                    projects += 1
                else:
                    skills += 1
        else:
            changed += text != plain
            invented += any(contains(text.lower(), term.lower()) for term in LONG)
        mistakes, count = rest_errors(row, text)
        errors += mistakes
        total += count
    return dict(right=projects + skills, projects=projects, skills=skills,
                invented=invented, changed=changed, errors=errors, words=total,
                wer=100 * errors / total)


def passes(result, plain):
    return (result["right"] >= plain["right"] + 4 and result["changed"] <= 1
            and result["seconds_per_minute"] <= 2 * plain["seconds_per_minute"])


def report(rows, results):
    plain = results[0]
    lines = [
        "## Parakeet Ultra with per-stream terms",
        "",
        "40 targets and 40 controls, half English and half German, voices F1 and M1.",
        "Each condition reads the same recordings. Times exclude one cold reading.",
        "",
        "| Terms | Right /40 | Projects /32 | Skills /8 | Invented /40 | Changed controls /40 "
        "| Rest WER | s/min | Peak MiB | Cold first s | Mark |",
        "|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for result in results:
        result.update(score(rows, result["texts"], plain["texts"]))
        result["mark"] = "baseline" if result is plain else (
            "PASS" if passes(result, plain) else "FAIL")
        lines.append(
            "| {count} | {right} | {projects} | {skills} | {invented} | {changed} "
            "| {wer:.2f}% | {seconds_per_minute:.2f} | {peak_mib:.0f} | {cold:.2f} | {mark} |"
            .format(**result))
    mark = "PASS" if all(r["mark"] == "PASS" for r in results[1:]) else "FAIL"
    lines.extend([
        "",
        "Right requires the exact spelling and case in whole words. Invented counts controls "
        "containing any listed term regardless of case. Changed compares the entire control "
        "transcript with greedy decoding, including punctuation. Rest WER excludes target words.",
        "",
        "First reading after changing decoder, including reload (time and process peak so far)",
        "",
        *(f"- {r['count']} to {0 if r['count'] else 18} terms took {r['switch_seconds']:.2f} s, "
          f"{r['switch_peak_mib']:.0f} MiB peak" for r in results),
        "",
        "Both lists must gain at least 4 correct targets, change at most 1 control and take "
        "at most twice the baseline time per minute.",
        "",
        mark,
    ])
    return "\n".join(lines) + "\n"
