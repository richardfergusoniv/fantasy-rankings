#!/usr/bin/env python3
"""Serialized props and PFN history checks for schedules and opt-in dispatches."""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from datetime import datetime, time, timedelta, timezone
from time import sleep
from typing import TextIO
from urllib.parse import quote, urlencode
from zoneinfo import ZoneInfo

PACIFIC = ZoneInfo("America/Los_Angeles")
# Scheduled runs at or after this Pacific clock do not pull.
SCHEDULED_PULL_CUTOFF = time(9, 0)
# Last successful validation — not the data pull — is the retry key.
VERIFY_STEP_NAME = "Verify stored dashboard snapshot against staged files"
WORKFLOW_FILE = "props-daily.yml"
PER_PAGE = 50
MAX_PAGES = 5
MAX_EARLIER_ATTEMPTS = 20  # Across all run IDs per history scan.
REPO_RE = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
TIME_RE = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")

Fetch = Callable[[str, str], dict]


class GuardError(Exception):
    """The Actions API could not answer whether today's pull succeeded."""


def parse_time(value: str) -> datetime | None:
    if not TIME_RE.fullmatch(value or ""):
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def pacific_date(instant: datetime) -> str:
    return instant.astimezone(PACIFIC).date().isoformat()


def pacific_midnight(instant: datetime) -> datetime:
    local = instant.astimezone(PACIFIC)
    return local.replace(hour=0, minute=0, second=0, microsecond=0)


def at_or_after_cutoff(instant: datetime) -> bool:
    local = instant.astimezone(PACIFIC)
    clock = local.timetz().replace(tzinfo=None)
    return clock >= SCHEDULED_PULL_CUTOFF


def cutoff_label() -> str:
    clock = SCHEDULED_PULL_CUTOFF
    hour = clock.hour % 12 or 12
    suffix = "AM" if clock.hour < 12 else "PM"
    return f"{hour}:{clock.minute:02d} {suffix} Pacific"


def scrub(text: str, secret: str) -> str:
    cleaned = text.replace("\r", " ").replace("\n", " ")
    if secret:
        cleaned = cleaned.replace(secret, "[redacted]")
    return cleaned[:300]


class Ambiguous(GuardError):
    """The previous job may still be settling in Actions history."""


def window_start(moment: datetime, pfn: bool) -> datetime:
    midnight = pacific_midnight(moment)
    # Local calendar arithmetic keeps Wednesday midnight fixed across DST.
    return midnight - timedelta(days=(midnight.weekday() - 2) % 7) if pfn else midnight


# Only workflow-owned evidence steps determine the result. Runner setup
# and cleanup may vary, but cannot substitute for work in another job.
PULL_STEPS = ("Pull providers and build projections", "Push projections to Vercel", VERIFY_STEP_NAME)
SCRAPE_STEPS = (
    "Scrape PFN tables",
    "Confirm unchanged PFN tables",
    "Push PFN tables to Vercel (only when changed)",
    "Upload refreshed PFN data for commit job",
)
COMMIT_STEPS = ("Download refreshed PFN data", "Commit and push changed PFN state")
EVIDENCE = {*PULL_STEPS, *SCRAPE_STEPS, *COMMIT_STEPS, "Commit refreshed PFN state back to the repo"}


def job_evidence(job: dict, expected: tuple[str, ...]) -> tuple[str, ...]:
    if job.get("status") != "completed" or not isinstance(job.get("steps"), list):
        raise Ambiguous("Unverified job history.")
    # Only commit-state can be skipped, in which case Actions returns [].
    if job.get("conclusion") == "skipped" and job["name"] == "commit-state" and job["steps"] == []:
        return ()
    if job.get("conclusion") != "success":
        raise Ambiguous("Unverified job conclusion.")
    steps = {}
    for step in job["steps"]:
        if not isinstance(step, dict):
            raise Ambiguous("Unverified step history.")
        name = step.get("name")
        if (not isinstance(name, str) or not name or name in steps or step.get("status") != "completed"
                or step.get("conclusion") not in ("success", "skipped")):
            raise Ambiguous("Unverified step metadata.")
        steps[name] = step["conclusion"]
    if tuple(name for name in steps if name in EVIDENCE) != expected:
        raise Ambiguous(f"Unverified or legacy history for {job['name']}.")
    return tuple(steps[name] for name in expected)


def verified(jobs: list, pfn: bool) -> bool:
    roles = {"scrape": SCRAPE_STEPS, "commit-state": COMMIT_STEPS} if pfn else {"pull": PULL_STEPS}
    evidence = {}
    job_ids = set()
    for job in jobs:
        job_id = job.get("id") if isinstance(job, dict) else None
        if type(job_id) is not int or job_id <= 0 or job_id in job_ids:
            raise Ambiguous("Invalid or duplicate job ID in attempt history.")
        job_ids.add(job_id)
        name = job.get("name")
        if not isinstance(name, str) or name not in roles or name in evidence:
            raise Ambiguous("Unverified or duplicate workflow job.")
        evidence[name] = job_evidence(job, roles[name])
    if evidence.keys() != roles.keys():
        raise Ambiguous("Unverified workflow job graph.")

    if not pfn:
        pull, push, verify = evidence["pull"]
        if (push == "success" and pull != "success") or (verify == "success" and push != "success"):
            raise Ambiguous("Unverified props pull sequence.")
        return verify == "success"

    # The only accepted PFN paths are no-op, explicit unchanged, and
    # changed with push + upload followed by a separate download + commit.
    match evidence["scrape"], evidence["commit-state"]:
        case ("skipped", "skipped", "skipped", "skipped"), ():
            return False
        case ("success", "success", "skipped", "skipped"), ():
            return True
        case ("success", "skipped", "success", "success"), ("success", "success"):
            return True
        case _:
            raise Ambiguous("Unverified PFN job sequence.")


def runs_url(api: str, repo: str, since: datetime, page: int, pfn: bool = False) -> str:
    workflow = "pfn-weekly.yml" if pfn else WORKFLOW_FILE
    query = urlencode(
        {
            "per_page": str(PER_PAGE),
            "page": str(page),
            "created": ">=" + since.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        },
        quote_via=quote,
    )
    return f"{api}/repos/{repo}/actions/workflows/{workflow}/runs?{query}"


def attempt_verified(
    fetch: Fetch, url: str, token: str, record: dict, moment: datetime, pfn: bool
) -> bool:
    if record.get("status") != "completed":
        raise Ambiguous("Another run attempt has not settled.")
    started = parse_time(str(record.get("run_started_at")))
    if started is None or started > moment:
        raise Ambiguous("Missing or future attempt start time.")
    conclusion = record.get("conclusion")
    if conclusion in ("failure", "cancelled", "timed_out", "skipped", "startup_failure", "stale"):
        return False
    if conclusion != "success":
        raise Ambiguous("Unknown attempt conclusion.")

    if window_start(started, pfn) != window_start(moment, pfn):
        return False

    # Pin jobs to the attempt even for the latest result. A rerun can
    # change what the unqualified /jobs endpoint returns between requests.
    result = fetch(f"{url}/jobs?per_page=20", token)
    jobs = result.get("jobs")
    if (not isinstance(jobs, list) or not jobs or len(jobs) > 20
            or type(result.get("total_count")) is not int or result["total_count"] != len(jobs)):
        raise Ambiguous("Incomplete attempt job history.")
    for job in jobs:
        if (not isinstance(job, dict) or type(job.get("run_id")) is not int
                or type(job.get("run_attempt")) is not int or job["run_id"] != record["id"]
                or job["run_attempt"] != record["run_attempt"]):
            raise Ambiguous("Jobs do not match the requested run attempt.")
    return verified(jobs, pfn)


def find_prior(
    fetch: Fetch, api: str, repo: str, token: str, moment: datetime, current: str, attempt: str, pfn: bool
) -> dict | None:
    # Include reruns of older workflow runs. A success-only filter can hide
    # the serialized predecessor while Actions is publishing its conclusion.
    start = window_start(moment, pfn)
    since = start - timedelta(days=31)
    prior = None
    remaining = MAX_EARLIER_ATTEMPTS
    seen = set()
    uncertain = None
    total = None
    for page in range(1, MAX_PAGES + 1):
        payload = fetch(runs_url(api, repo, since, page, pfn), token)
        batch = payload.get("workflow_runs")
        count = payload.get("total_count")
        if not isinstance(batch, list) or type(count) is not int or count < 0:
            raise Ambiguous("Incomplete workflow run history.")
        if total is not None and total != count:
            raise Ambiguous("Workflow history changed during pagination.")
        total = count
        for record in batch:
            if not isinstance(record, dict) or type(record.get("id")) is not int or record["id"] < 1:
                raise Ambiguous("Malformed workflow run.")
            run_id = str(record["id"])
            if run_id in seen:
                raise Ambiguous("Duplicate history page entry.")
            seen.add(run_id)
            if run_id == current:
                # Reruns retain the run ID. Require the active attempt's start,
                # the same timestamp used when this run is replayed as history.
                started = parse_time(str(record.get("run_started_at")))
                if (
                    record.get("status") != "in_progress"
                    or "conclusion" not in record or record["conclusion"] is not None
                    or type(record.get("run_attempt")) is not int
                    or str(record["run_attempt"]) != attempt
                    or started is None or started > moment
                ):
                    raise Ambiguous("Cannot verify current run attempt and start time.")
                if window_start(started, pfn) != start:
                    raise GuardError("Current run started in a different Pacific period.")
            if prior is not None:
                continue

            # The list contains only the latest attempt per ID. A new
            # attempt, even a queued or failed one, can hide a success.
            latest = record.get("run_attempt")
            if type(latest) is not int or latest < 1:
                raise Ambiguous("Missing or invalid run attempt number.")
            remaining -= latest - 1
            if remaining < 0:
                raise GuardError("Earlier attempt history exceeds the verification limit.")
            pending = record.get("status") in ("queued", "pending", "waiting", "requested")
            if pending:
                # A later contender can be waiting on this very run. Ignore
                # only its unfinished attempt, never a terminal result.
                if "conclusion" not in record or record["conclusion"] is not None:
                    raise Ambiguous("Waiting run has inconsistent conclusion metadata.")
                if record.get("run_started_at") is not None:
                    timestamp = parse_time(str(record["run_started_at"]))
                    if timestamp is None or timestamp > moment:
                        raise Ambiguous("Invalid waiting run timestamp.")
            first = latest - 1 if run_id == current or pending else latest
            for number in range(first, 0, -1):
                url = f"{api}/repos/{repo}/actions/runs/{run_id}/attempts/{number}"
                candidate = record if number == latest else fetch(url, token)
                if (type(candidate.get("id")) is not int or candidate["id"] != record["id"]
                        or type(candidate.get("run_attempt")) is not int or candidate["run_attempt"] != number):
                    raise Ambiguous("Missing or mismatched run attempt history.")
                try:
                    if attempt_verified(fetch, url, token, candidate, moment, pfn):
                        prior = candidate
                        break
                except Ambiguous as exc:
                    # A separate verified success still suffices to skip.
                    uncertain = exc
        if len(seen) == total:
            if current not in seen:
                raise Ambiguous("Current run not yet visible in Actions history.")
            if uncertain and prior is None:
                raise uncertain
            return prior
        if len(batch) != PER_PAGE:
            break
    raise Ambiguous("Truncated workflow run history.")


def public_run_bits(run: dict) -> tuple[str, str, str, str]:
    run_id = str(run.get("id", ""))
    if not run_id.isdigit():
        run_id = "unknown"
    event = str(run.get("event") or "")
    if not re.fullmatch(r"[A-Za-z0-9_]+", event):
        event = "workflow"
    started = str(run.get("run_started_at") or run.get("created_at") or "")
    if parse_time(started) is None:
        started = ""
    url = str(run.get("html_url") or "")
    if not url.startswith("https://github.com/"):
        url = ""
    return run_id, event, started, url


def skip_message(run: dict, today: str) -> str:
    run_id, event, started, url = public_run_bits(run)
    when = f", started {started}" if started else ""
    text = (
        "Props daily pull skipped: a previous run already completed "
        f'"{VERIFY_STEP_NAME}" on Pacific date {today} '
        f"({event} run {run_id}{when})."
    )
    if url:
        text = f"{text} {url}"
    return text


def missing_data_message() -> str:
    return (
        "Props daily pull skipped: today's validated pull is missing and this scheduled run "
        f"is at or after {cutoff_label()}. A manual workflow_dispatch can force the pull."
    )


def workflow_command(kind: str, message: str) -> str:
    escaped = message.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    return f"::{kind}::{escaped}"


def append_file(path: str | None, text: str) -> None:
    if not path:
        return
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(text)


def fail(env: Mapping[str, str], out: TextIO, label: str, message: str) -> int:
    print(message, file=out)
    print(workflow_command("error", message), file=out)
    append_file(env.get("GITHUB_STEP_SUMMARY"), f"### {label} pull guard failed\n\n" + message + "\n")
    return 1


def github_get(url: str, token: str, opener: Callable = urllib.request.urlopen) -> dict:
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "props-daily-guard",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    try:
        with opener(request, timeout=30) as response:
            payload = json.load(response)
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:180].replace("\n", " ")
        raise GuardError(f"GitHub API HTTP {exc.code}: {detail}") from exc
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
        raise GuardError(f"GitHub API request failed: {exc}") from exc
    if not isinstance(payload, dict):
        raise GuardError("GitHub API returned a non-object response.")
    return payload


def emit(out: TextIO, kind: str, message: str) -> None:
    print(message, file=out)
    print(workflow_command(kind, message), file=out)


def write_summary(env: Mapping[str, str], heading: str, lines: list[str]) -> None:
    body = "\n".join(lines)
    append_file(env.get("GITHUB_STEP_SUMMARY"), f"### {heading}\n\n{body}\n")


def skip(env: Mapping[str, str], out: TextIO, label: str, kind: str, lines: list[str]) -> int:
    for line in lines[:-1]:
        emit(out, "warning", line)
    emit(out, kind, lines[-1])
    write_summary(env, f"{label} pull skipped", lines)
    append_file(env.get("GITHUB_OUTPUT"), "go=false\n")
    return 0


def run(
    env: Mapping[str, str],
    fetch: Fetch,
    now: datetime | None = None,
    stdout: TextIO | None = None,
    pfn: bool = False,
) -> int:
    out = stdout or sys.stdout
    event = env.get("GITHUB_EVENT_NAME") or ""
    label = "PFN weekly" if pfn else "Props daily"
    scheduled = event == "schedule"
    automated = env.get("AUTOMATED", "")
    if automated not in ("", "false", "true") or event not in ("schedule", "workflow_dispatch"):
        return fail(env, out, label, "Invalid dispatch mode.")
    if not scheduled and automated != "true":
        print("Proceeding: intentional workflow_dispatch bypasses history.", file=out)
        append_file(env.get("GITHUB_OUTPUT"), "go=true\n")
        return 0
    if automated == "true" and env.get("FORCE_FALLBACK") == "true":
        return fail(env, out, label, "automated and force_fallback cannot both be enabled.")

    moment = now or datetime.now(timezone.utc)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    start = window_start(moment, pfn)
    day = pacific_date(start)
    late = scheduled and not pfn and at_or_after_cutoff(moment)
    token = env.get("GITHUB_TOKEN") or ""
    repo = env.get("GITHUB_REPOSITORY") or ""
    api = (env.get("GITHUB_API_URL") or "https://api.github.com").rstrip("/")
    current = env.get("GITHUB_RUN_ID", "")
    attempt = env.get("GITHUB_RUN_ATTEMPT", "")
    try:
        if not token or not REPO_RE.fullmatch(repo) or not current.isdigit():
            raise GuardError("Guard needs GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID.")
        if not re.fullmatch(r"[1-9][0-9]*", attempt):
            raise GuardError("Guard needs GITHUB_RUN_ATTEMPT.")
        try:
            prior = find_prior(fetch, api, repo, token, moment, current, attempt, pfn)
        except Ambiguous:
            print("Rechecking unsettled Actions history once.", file=out)
            sleep(5)
            prior = find_prior(fetch, api, repo, token, moment, current, attempt, pfn)
    except (GuardError, urllib.error.URLError, ValueError) as exc:
        error = f"Actions run check failed: {scrub(str(exc), token)}"
        if late:
            return skip(env, out, label, "warning", [error, missing_data_message()])
        return fail(env, out, label, error)

    if prior is not None:
        message = (f"PFN already verified for Pacific week starting {day} by run {prior['id']}."
                   if pfn else skip_message(prior, day))
        return skip(env, out, label, "notice", [message])
    # Pagination or the bounded recheck can itself straddle midnight.
    admission = moment if now is not None else datetime.now(timezone.utc)
    if window_start(admission, pfn) != start:
        return fail(env, out, label, "Pacific period changed while checking history.")
    if late or (scheduled and not pfn and at_or_after_cutoff(admission)):
        return skip(env, out, label, "warning", [missing_data_message()])

    print(f"Proceeding: no validated PFN scrape for Pacific week starting {day}." if pfn else
          f"Proceeding: no validated props pull for Pacific date {day}.", file=out)
    append_file(env.get("GITHUB_OUTPUT"), "go=true\n")
    return 0


def main() -> int:
    return run(os.environ, github_get, pfn=sys.argv[1:] == ["--pfn"])


if __name__ == "__main__":
    sys.exit(main())
