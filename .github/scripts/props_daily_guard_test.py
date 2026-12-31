#!/usr/bin/env python3
"""Dry run of the props-daily guard with mocked dates and Actions responses.

Run from the repo root:

    python3 .github/scripts/props_daily_guard_test.py
"""

from __future__ import annotations

from copy import deepcopy
import importlib.util
import io
import tempfile
import subprocess
import textwrap
from unittest.mock import patch
import unittest
import urllib.error
from datetime import datetime, time, timezone
from email.message import Message
from pathlib import Path
from urllib.parse import parse_qs, urlparse

SCRIPT = Path(__file__).with_name("props_daily_guard.py")
SPEC = importlib.util.spec_from_file_location("props_daily_guard", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("could not load props_daily_guard")
guard = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guard)

REPO = "richardfergusoniv/fantasy-rankings"
# 17:37 UTC on Oct 7 is 10:37 AM Pacific (PDT). Run 37660524386 started then
# and finished green while the pull step was skipped.
LATE_MORNING = datetime(2026, 10, 7, 17, 37, 37, tzinfo=timezone.utc)
# 15:30 UTC is 8:30 AM PDT, before the 9:00 AM cutoff. 16:00 UTC is 9:00 AM.
BEFORE_CUTOFF = datetime(2026, 10, 7, 15, 30, tzinfo=timezone.utc)
AT_CUTOFF = datetime(2026, 10, 7, 16, 0, tzinfo=timezone.utc)
SKIPPED_RUN_ID = 37660524386
CRON_SECRET = "cron-secret-value"


def run_record(
    run_id: int,
    started: str,
    event: str = "schedule",
    conclusion: str = "success",
) -> dict:
    return {
        "id": run_id,
        "run_attempt": 1,
        "event": event,
        "status": "completed",
        "conclusion": conclusion,
        "run_started_at": started,
        "created_at": started,
        "html_url": f"https://github.com/{REPO}/actions/runs/{run_id}",
    }


def jobs(verify_conclusion: str, pull_conclusion: str | None = None) -> dict:
    pull = pull_conclusion if pull_conclusion is not None else verify_conclusion
    return {
        "total_count": 1,
        "jobs": [
            {
                "id": 163944857218,
                "name": "pull",
                "conclusion": "success",
                "status": "completed",
                "steps": [
                    {"status": "completed", "name": "Skip if today's pull already succeeded", "conclusion": "success"},
                    {"status": "completed", "name": "Pull providers and build projections", "conclusion": pull},
                    {"status": "completed", "name": "Push projections to Vercel", "conclusion": pull},
                    {"status": "completed", "name": guard.VERIFY_STEP_NAME, "conclusion": verify_conclusion},
                ],
            }
        ]
    }


def current_run(started):
    return {"id": 999, "run_attempt": 1, "status": "in_progress", "conclusion": None,
            "run_started_at": started}


class Fetch:
    def __init__(self, pages: dict[int, list], job_map: dict[int, dict]):
        self.pages = pages
        records = [run for batch in pages.values() for run in batch]
        self.current = current_run(None)
        if not any(run["id"] == 999 for run in records):
            pages.setdefault(max(pages, default=1), []).append(self.current)
        self.job_map = job_map
        self.attempts = {}
        self.urls: list[str] = []
        self.tokens: list[str] = []

    def __call__(self, url: str, token: str) -> dict:
        self.urls.append(url)
        self.tokens.append(token)
        path = urlparse(url).path
        if "/attempts/" in path:
            run_id = int(path.split("/runs/")[1].split("/")[0])
            attempt = int(path.split("/attempts/")[1].split("/")[0])
            if not path.endswith("/jobs"):
                return self.attempts[run_id, attempt]
            result = deepcopy(self.job_map[run_id])
            for job in result.get("jobs", []):
                job.setdefault("run_id", run_id)
                job.setdefault("run_attempt", attempt)
            return result
        page = int(parse_qs(urlparse(url).query)["page"][0])
        return {"workflow_runs": self.pages.get(page, []), "total_count": sum(map(len, self.pages.values()))}


class GuardTests(unittest.TestCase):
    def execute(self, env: dict, fetch: Fetch, now: datetime = LATE_MORNING, pfn=False):
        if isinstance(fetch, Fetch) and now is not None:
            fetch.current["run_started_at"] = now.strftime("%Y-%m-%dT%H:%M:%SZ")
        output = tempfile.NamedTemporaryFile(delete=False)
        summary = tempfile.NamedTemporaryFile(delete=False)
        output.close()
        summary.close()

        env = {
            "GITHUB_REPOSITORY": REPO,
            "GITHUB_API_URL": "https://api.github.com",
            "GITHUB_RUN_ID": "999",
            "GITHUB_RUN_ATTEMPT": "1",
            "GITHUB_TOKEN": "secret-token",
            "GITHUB_OUTPUT": output.name,
            "GITHUB_STEP_SUMMARY": summary.name,
            "APP_BASE_URL": "https://fantasy-rankings-ten.vercel.app",
            "CRON_SECRET": CRON_SECRET,
            **env,
        }
        stdout = io.StringIO()
        code = guard.run(
            env,
            fetch,
            now=now,
            stdout=stdout,
            pfn=pfn,
        )
        text = stdout.getvalue()
        summary_text = Path(summary.name).read_text(encoding="utf-8")
        self.assertNotIn(CRON_SECRET, text)
        self.assertNotIn(CRON_SECRET, summary_text)
        return {
            "code": code,
            "stdout": text,
            "output": Path(output.name).read_text(encoding="utf-8"),
            "summary": summary_text,
            "fetch": fetch,
        }

    def test_pacific_date_follows_daylight_saving(self):
        # October is PDT (UTC-7): 06:30Z is still the previous evening.
        self.assertEqual(guard.pacific_date(datetime(2026, 10, 8, 6, 30, tzinfo=timezone.utc)), "2026-10-07")
        self.assertEqual(guard.pacific_date(datetime(2026, 10, 8, 7, 30, tzinfo=timezone.utc)), "2026-10-08")
        # December is PST (UTC-8).
        self.assertEqual(guard.pacific_date(datetime(2026, 12, 8, 7, 30, tzinfo=timezone.utc)), "2026-12-07")
        self.assertEqual(guard.pacific_date(datetime(2026, 12, 8, 8, 30, tzinfo=timezone.utc)), "2026-12-08")

    def test_before_cutoff_runs_when_only_green_skips_exist(self):
        fetch = Fetch(
            pages={1: [run_record(SKIPPED_RUN_ID, "2026-10-07T15:20:00Z")]},
            job_map={SKIPPED_RUN_ID: jobs("skipped")},
        )
        result = self.execute({"GITHUB_EVENT_NAME": "schedule"}, fetch, now=BEFORE_CUTOFF)
        self.assertEqual(result["code"], 0)
        self.assertEqual(result["output"], "go=true\n")
        self.assertIn("Pacific date 2026-10-07", result["stdout"])
        self.assertNotIn("::notice::", result["stdout"])
        self.assertNotIn("::warning::", result["stdout"])
        self.assertEqual(result["summary"], "")
        self.assertTrue(any("/jobs?" in url for url in fetch.urls))

    def test_late_scheduled_run_warns_when_today_is_missing(self):
        fetch = Fetch(
            pages={1: [run_record(SKIPPED_RUN_ID, "2026-10-07T17:37:37Z")]},
            job_map={SKIPPED_RUN_ID: jobs("skipped")},
        )
        result = self.execute({"GITHUB_EVENT_NAME": "schedule"}, fetch, now=LATE_MORNING)
        self.assertEqual(result["code"], 0)
        self.assertEqual(result["output"], "go=false\n")
        self.assertIn("::warning::", result["stdout"])
        self.assertIn("today's validated pull is missing", result["stdout"])
        self.assertIn("workflow_dispatch", result["stdout"])
        self.assertIn(guard.cutoff_label(), result["summary"])
        self.assertNotIn(str(SKIPPED_RUN_ID), result["stdout"])
        self.assertNotIn("::notice::", result["stdout"])

    def test_schedule_skips_after_verify_step_succeeded_today(self):
        pull_id = 42
        fetch = Fetch(
            pages={
                1: [
                    run_record(SKIPPED_RUN_ID, "2026-10-07T17:37:37Z"),
                    run_record(pull_id, "2026-10-07T16:00:00Z", event="workflow_dispatch"),
                ]
            },
            job_map={
                SKIPPED_RUN_ID: jobs("skipped"),
                pull_id: jobs("success"),
            },
        )
        result = self.execute({"GITHUB_EVENT_NAME": "schedule"}, fetch)
        self.assertEqual(result["code"], 0)
        self.assertEqual(result["output"], "go=false\n")
        self.assertIn("::notice::", result["stdout"])
        self.assertIn("Pacific date 2026-10-07", result["stdout"])
        self.assertIn("workflow_dispatch run 42", result["stdout"])
        self.assertIn(guard.VERIFY_STEP_NAME, result["summary"])
        self.assertIn("### Props daily pull skipped", result["summary"])
        self.assertIn(f"https://github.com/{REPO}/actions/runs/42", result["summary"])
        self.assertNotIn("secret-token", result["stdout"])
        self.assertNotIn("secret-token", result["summary"])

    def test_pull_success_without_verify_does_not_skip(self):
        # A run that pulled but never validated must not block a retry.
        pull_id = 42
        fetch = Fetch(
            pages={1: [run_record(pull_id, "2026-10-07T15:00:00Z")]},
            job_map={pull_id: jobs("skipped", pull_conclusion="success")},
        )
        result = self.execute({"GITHUB_EVENT_NAME": "schedule"}, fetch, now=BEFORE_CUTOFF)
        self.assertEqual(result["output"], "go=true\n")
        self.assertNotIn("::notice::", result["stdout"])
        self.assertTrue(any("/jobs?" in url for url in fetch.urls))

    def test_previous_pacific_date_does_not_count(self):
        yesterday = 7
        fetch = Fetch(
            pages={1: [run_record(yesterday, "2026-10-06T18:00:00Z")]},
            job_map={yesterday: jobs("success")},
        )
        result = self.execute({"GITHUB_EVENT_NAME": "schedule"}, fetch, now=BEFORE_CUTOFF)
        self.assertEqual(result["output"], "go=true\n")
        self.assertFalse(any("/jobs?" in url for url in fetch.urls))

    def test_current_run_and_failed_conclusion_do_not_count(self):
        fetch = Fetch(
            pages={
                1: [
                    current_run("2026-10-07T15:00:00Z"),
                    run_record(8, "2026-10-07T15:20:00Z", conclusion="failure"),
                ]
            },
            job_map={},
        )
        result = self.execute({"GITHUB_EVENT_NAME": "schedule", "GITHUB_RUN_ID": "999"}, fetch, now=BEFORE_CUTOFF)
        self.assertEqual(result["output"], "go=true\n")
        self.assertFalse(any("/jobs?" in url for url in fetch.urls))

    def test_dispatch_always_runs_without_calling_the_api(self):
        fetch = Fetch(pages={1: [run_record(42, "2026-10-07T16:00:00Z")]}, job_map={42: jobs("success")})
        result = self.execute({"GITHUB_EVENT_NAME": "workflow_dispatch"}, fetch, now=LATE_MORNING)
        self.assertEqual(result["code"], 0)
        self.assertEqual(result["output"], "go=true\n")
        self.assertIn("workflow_dispatch", result["stdout"])
        self.assertEqual(fetch.urls, [])
        self.assertEqual(result["summary"], "")

    def test_api_error_fails_instead_of_a_green_skip(self):
        def fetch(url: str, token: str) -> dict:
            raise urllib.error.URLError("timed out")

        result = self.execute({"GITHUB_EVENT_NAME": "schedule"}, fetch, now=BEFORE_CUTOFF)
        self.assertEqual(result["code"], 1)
        self.assertEqual(result["output"], "")
        self.assertIn("::error::", result["stdout"])
        self.assertIn("Actions run check failed", result["summary"])
        self.assertNotIn("go=false", result["output"])
        self.assertNotIn("secret-token", result["stdout"])

    def test_missing_token_fails(self):
        fetch = Fetch(pages={}, job_map={})
        result = self.execute({"GITHUB_EVENT_NAME": "schedule", "GITHUB_TOKEN": ""}, fetch, now=BEFORE_CUTOFF)
        self.assertEqual(result["code"], 1)
        self.assertEqual(fetch.urls, [])
        self.assertIn("GITHUB_TOKEN", result["summary"])

    def test_pages_through_lookback_until_today_pull(self):
        original = guard.PER_PAGE
        guard.PER_PAGE = 2
        try:
            older = [run_record(1, "2026-10-06T18:00:00Z"), run_record(2, "2026-10-06T17:00:00Z")]
            today = [run_record(3, "2026-10-07T15:00:00Z")]
            fetch = Fetch(pages={1: older, 2: today}, job_map={3: jobs("success")})
            result = self.execute({"GITHUB_EVENT_NAME": "schedule"}, fetch)
        finally:
            guard.PER_PAGE = original
        self.assertEqual(result["output"], "go=false\n")
        self.assertTrue(any("page=2" in url for url in fetch.urls))
        self.assertTrue(any("/runs/3/attempts/1/jobs" in url for url in fetch.urls))
        self.assertFalse(any("/runs/1/attempts/1/jobs" in url for url in fetch.urls))

    def test_runs_url_asks_for_all_runs_of_this_workflow(self):
        since = datetime(2026, 10, 8, 1, 0, tzinfo=timezone.utc)
        url = guard.runs_url("https://api.github.com", REPO, since, 1)
        self.assertIn("/repos/richardfergusoniv/fantasy-rankings/actions/workflows/props-daily.yml/runs?", url)
        self.assertNotIn("status=", url)
        self.assertIn("created=%3E%3D2026-10-08T01%3A00%3A00Z", url)

    def test_cutoff_constant_blocks_scheduled_runs_from_nine_am(self):
        self.assertEqual(guard.SCHEDULED_PULL_CUTOFF, time(9, 0))
        three_am = datetime(2026, 10, 7, 10, 0, tzinfo=timezone.utc)
        eight_fifty_nine = datetime(2026, 10, 7, 15, 59, tzinfo=timezone.utc)
        early = self.execute({"GITHUB_EVENT_NAME": "schedule"}, Fetch(pages={1: []}, job_map={}), now=three_am)
        just_before = self.execute(
            {"GITHUB_EVENT_NAME": "schedule"},
            Fetch(pages={1: []}, job_map={}),
            now=eight_fifty_nine,
        )
        at_cutoff = self.execute({"GITHUB_EVENT_NAME": "schedule"}, Fetch(pages={1: []}, job_map={}), now=AT_CUTOFF)
        self.assertEqual(early["output"], "go=true\n")
        self.assertEqual(just_before["output"], "go=true\n")
        self.assertEqual(at_cutoff["output"], "go=false\n")
        self.assertIn("::warning::", at_cutoff["stdout"])
        self.assertIn("today's validated pull is missing", at_cutoff["summary"])
        self.assertIn("manual workflow_dispatch", at_cutoff["summary"])

    def test_github_get_error_omits_the_token(self):
        def opener(request, timeout=30):
            self.assertEqual(timeout, 30)
            self.assertEqual(request.get_header("Authorization"), "Bearer secret-token")
            raise urllib.error.HTTPError(
                request.full_url,
                503,
                "unavailable",
                Message(),
                io.BytesIO(b"unavailable"),
            )

        with self.assertRaises(guard.GuardError) as caught:
            guard.github_get("https://api.github.com/repos/o/r/actions/workflows/props-daily.yml/runs", "secret-token", opener)
        self.assertIn("HTTP 503", str(caught.exception))
        self.assertNotIn("secret-token", str(caught.exception))

    def test_notice_escapes_workflow_command_characters(self):
        self.assertEqual(guard.workflow_command("notice", "100%\nnext"), "::notice::100%25%0Anext")


    def test_dispatch_modes_and_verified_order(self):
        manual = {"GITHUB_EVENT_NAME": "workflow_dispatch"}
        automated = dict(manual, AUTOMATED="true")
        schedule = {"GITHUB_EVENT_NAME": "schedule"}
        for pfn in (False, True):
            for env, prior in [(schedule, "workflow_dispatch"), (automated, "schedule"),
                               (automated, "workflow_dispatch")]:
                for changed in (True, False):
                    evidence = pfn_jobs(changed) if pfn else jobs("success")
                    history = Fetch({1: [run_record(1, "2026-10-07T14:00:00Z", prior)]}, {1: evidence})
                    result = self.execute(env, history, BEFORE_CUTOFF, pfn)
                    self.assertEqual(result["output"], "go=false\n")
                    self.assertIn("::notice::", result["stdout"])
                    self.assertEqual("pfn-weekly.yml" in history.urls[0], pfn)
            empty = Fetch({}, {})
            self.assertEqual(self.execute(manual, empty, pfn=pfn)["output"], "go=true\n")
            self.assertFalse(empty.urls)
            self.assertEqual(self.execute(automated, empty, pfn=pfn)["output"], "go=true\n")
        forced = dict(manual, FORCE_FALLBACK="true")
        self.assertEqual(self.execute(forced, None)["output"], "go=true\n")
        self.assertEqual(self.execute(dict(forced, AUTOMATED="true"), None)["code"], 1)

    def test_protected_retry_after_failed_or_skipped_work(self):
        for pfn in (False, True):
            evidence = pfn_jobs(False) if pfn else jobs("skipped")
            if pfn:
                for step in evidence["jobs"][0]["steps"]:
                    step["conclusion"] = "skipped"
            history = Fetch({1: [run_record(1, "2026-10-07T14:00:00Z"),
                                 run_record(2, "2026-10-07T15:00:00Z", conclusion="failure"),
                                 {"id": 1000, "status": "pending", "conclusion": None, "run_attempt": 1}]}, {1: evidence})
            result = self.execute(AUTO, history, pfn=pfn)
            self.assertEqual(result["output"], "go=true\n")
            self.assertEqual(len(history.urls), 2)

    @patch.object(guard, "sleep")
    def test_ambiguous_history_is_bounded(self, sleep):
        for pfn in (False, True):
            record = run_record(1, "2026-10-07T14:00:00Z")
            history = Fetch({1: [dict(record, status="in_progress")]}, {})
            self.assertEqual(self.execute(AUTO, history, pfn=pfn)["code"], 1)
            self.assertEqual(len(history.urls), 2)
            history.job_map[1] = pfn_jobs(True) if pfn else jobs("success")
            sleep.side_effect = lambda _: history.pages[1].__setitem__(0, record)
            self.assertEqual(self.execute(AUTO, history, pfn=pfn)["output"], "go=false\n")
            sleep.side_effect = None
            for payload in [{}, {"workflow_runs": [], "total_count": 0},
                            {"workflow_runs": [{"id": 999}], "total_count": 100}]:
                result = self.execute(AUTO, lambda *_: payload, pfn=pfn)
                self.assertEqual((result["code"], result["output"]), (1, ""))
            for evidence in [{"jobs": [], "total_count": 0}, jobs("unknown"), {"jobs": [{}]}]:
                history.job_map[1] = evidence
                self.assertEqual(self.execute(AUTO, history, pfn=pfn)["code"], 1)

    @patch.object(guard, "sleep")
    def test_unverified_pfn_history(self, sleep):
        for index, status in [(1, None), (2, "failure"), (3, "skipped"), (3, "failure"), (3, None)]:
            evidence = pfn_jobs(True)
            steps = evidence["jobs"][0]["steps"]
            if index == 3:
                steps = evidence["jobs"][1]["steps"]
                index = 1
            if status:
                steps[index]["conclusion"] = status
            else:
                del steps[index]
            history = Fetch({1: [run_record(1, "2026-10-07T14:00:00Z")]}, {1: evidence})
            result = self.execute(AUTO, history, pfn=True)
            self.assertEqual(result["code"], 1)
            self.assertIn("Unverified", result["summary"])

    @patch.object(guard, "sleep")
    def test_current_period_must_match_admission_and_replay(self, sleep):
        # Wednesday PST/PDT boundaries and midnight on both DST transition days.
        for boundary, weekly in [("2026-12-30T08:00:00Z", True), ("2026-07-01T07:00:00Z", True),
                                 ("2026-03-08T08:00:00Z", False), ("2026-11-01T07:00:00Z", False)]:
            midnight = guard.parse_time(boundary)
            before = (midnight - guard.timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
            for pfn in ([False, True] if weekly else [False]):
                proof = pfn_jobs(True) if pfn else jobs("success")
                now = midnight + guard.timedelta(seconds=4)
                for previous in [[], [run_record(1, before)]]:
                    history = Fetch({1: previous + [current_run(before)]}, {1: proof})
                    for env in (AUTO, {"GITHUB_EVENT_NAME": "schedule"}):
                        blocked = self.execute(env, history, now, pfn)
                        self.assertEqual((blocked["code"], blocked["output"]), (1, ""))
                # First attempt wholly in the new period may recover, then counts.
                retry = Fetch({1: [run_record(1, before, conclusion="failure")]}, {})
                self.assertEqual(self.execute(AUTO, retry, now, pfn)["output"], "go=true\n")
                later = Fetch({1: [run_record(2, boundary)]}, {2: proof})
                result = self.execute(AUTO, later, now + guard.timedelta(minutes=5), pfn)
                self.assertEqual(result["output"], "go=false\n")
        sleep.assert_not_called()

    def test_period_changes_during_history_lookup(self):
        for pfn in (False, True):
            before = "2026-12-30T07:59:59Z"
            history = Fetch({1: [current_run(before)]}, {})
            with patch.object(guard, "datetime", wraps=datetime) as clock:
                clock.now.side_effect = [guard.parse_time(before), guard.parse_time("2026-12-30T08:00:04Z")]
                result = self.execute(AUTO, history, now=None, pfn=pfn)
            self.assertEqual((result["code"], result["output"]), (1, ""))
            self.assertIn("period changed", result["summary"])

    @patch.object(guard, "sleep")
    def test_current_attempt_metadata(self, sleep):
        for pfn in (False, True):
            current = current_run("2026-10-07T15:00:00Z")
            previous = run_record(1, "2026-10-07T14:00:00Z")
            proof = pfn_jobs(False) if pfn else jobs("success")
            for defect in [dict(run_started_at=None), dict(run_started_at="bad"), dict(status="queued"),
                           dict(conclusion="failure"), dict(run_attempt=None), dict(run_attempt=2),
                           dict(run_started_at="2026-10-07T23:59:59Z")]:
                for prior in ([], [previous]):
                    history = Fetch({1: prior + [dict(current, **defect)]}, {1: proof})
                    result = self.execute(AUTO, history, pfn=pfn)
                    self.assertEqual((result["code"], result["output"]), (1, ""))
            rerun = dict(current, created_at="2026-10-01T14:00:00Z", run_attempt=2)
            env = dict(AUTO, GITHUB_RUN_ATTEMPT="2")
            history = Fetch({1: [rerun]}, {})
            history.attempts[999, 1] = run_record(999, rerun["created_at"], conclusion="failure")
            self.assertEqual(self.execute(env, history, pfn=pfn)["output"], "go=true\n")
            stale = self.execute(env, Fetch({1: [current]}, {}), pfn=pfn)
            self.assertEqual(stale["code"], 1)
            replay = dict(previous, run_attempt=2, created_at=rerun["created_at"])
            self.assertEqual(self.execute(AUTO, Fetch({1: [replay]}, {1: proof}), pfn=pfn)["output"], "go=false\n")

    @patch.object(guard, "sleep")
    def test_pfn_skipped_scrape_requires_consistent_downstream_history(self, sleep):
        for defect in ("push", "commit", "unchanged", "missing marker", "missing push", "missing job",
                       "unknown", "legacy commit", "changed"):
            evidence = pfn_jobs(False)
            steps = evidence["jobs"][0]["steps"]
            for step in steps:
                step["conclusion"] = "skipped"
            if defect in ("push", "changed"):
                steps[2]["conclusion"] = "success"
            if defect in ("commit", "changed", "legacy commit"):
                evidence["jobs"][1] = pfn_jobs(True)["jobs"][1]
                if defect == "legacy commit":
                    evidence["jobs"][1]["steps"][1]["name"] = "Commit refreshed PFN state back to the repo"
            if defect == "unchanged":
                steps[1]["conclusion"] = "success"
            if defect == "missing marker":
                del steps[1]
            if defect == "missing push":
                del steps[2]
            if defect == "missing job":
                evidence["jobs"].pop()
                evidence["total_count"] = 1
            if defect == "unknown":
                steps[2]["conclusion"] = None
            history = Fetch({1: [run_record(1, "2026-10-07T14:00:00Z")]}, {1: evidence})
            with self.subTest(defect=defect):
                result = self.execute(AUTO, history, pfn=True)
                self.assertEqual((result["code"], result["output"]), (1, ""))

    def test_prior_attempts_of_active_and_failed_reruns(self):
        for pfn in (False, True):
            for event in (AUTO, {"GITHUB_EVENT_NAME": "schedule"}):
                for active in (True, False):
                    run_id = 999 if active else 1
                    first = run_record(run_id, "2026-10-07T13:00:00Z")
                    latest = (current_run("2026-10-07T15:00:00Z") if active else
                              run_record(1, "2026-10-07T15:00:00Z", conclusion="failure"))
                    latest["run_attempt"] = 2
                    env = dict(event, GITHUB_RUN_ATTEMPT="2" if active else "1")
                    for outcome in ("verified", "failed", "skipped", "previous period"):
                        older = first.copy()
                        proof = pfn_jobs(True) if pfn else jobs("success")
                        if outcome == "failed":
                            older["conclusion"] = "failure"
                        if outcome == "skipped":
                            proof = pfn_jobs(False) if pfn else jobs("skipped")
                            for step in proof["jobs"][0]["steps"]:
                                step["conclusion"] = "skipped"
                        if outcome == "previous period":
                            older["run_started_at"] = "2026-10-07T06:59:59Z"
                        history = Fetch({1: [latest]}, {run_id: proof})
                        history.attempts[run_id, 1] = older
                        with self.subTest(pfn=pfn, event=event, active=active, outcome=outcome):
                            result = self.execute(env, history, BEFORE_CUTOFF, pfn)
                            expected = "go=false\n" if outcome == "verified" else "go=true\n"
                            self.assertEqual(result["output"], expected)
                            self.assertFalse(any("/attempts/2/jobs" in url for url in history.urls))
                            if outcome == "verified":
                                self.assertTrue(any(f"/runs/{run_id}/attempts/1/jobs?" in u for u in history.urls))

    def test_queued_third_attempt_only_checks_completed_predecessors(self):
        pending = {"id": 1, "status": "pending", "conclusion": None, "run_attempt": 3}
        history = Fetch({1: [pending]}, {1: jobs("success")})
        history.attempts[1, 2] = dict(run_record(1, "2026-10-07T14:00:00Z", conclusion="failure"),
                                      run_attempt=2)
        history.attempts[1, 1] = run_record(1, "2026-10-07T13:00:00Z")
        result = self.execute(AUTO, history)
        self.assertEqual(result["output"], "go=false\n")
        self.assertFalse(any("/attempts/3" in url for url in history.urls))
        self.assertEqual(len(history.urls), 4)

    @patch.object(guard, "sleep")
    def test_unverified_or_excessive_attempt_history(self, sleep):
        latest = dict(run_record(1, "2026-10-07T14:00:00Z", conclusion="failure"), run_attempt=2)
        earlier = run_record(1, "2026-10-07T13:00:00Z")
        for defect in ("missing", "wrong id", "wrong attempt", "no time", "active", "truncated",
                       "wrong job", "stale job", "limit", "no attempt"):
            history = Fetch({1: [latest.copy()]}, {1: jobs("skipped")})
            history.attempts[1, 1] = {
                "missing": {}, "wrong id": dict(earlier, id=7), "wrong attempt": dict(earlier, run_attempt=3),
                "no time": dict(earlier, run_started_at=None), "active": dict(earlier, status="in_progress")
            }.get(defect, earlier)
            if defect == "truncated":
                history.job_map[1]["total_count"] = 2
            if defect == "wrong job":
                history.job_map[1]["jobs"][0]["run_id"] = 7
            if defect == "stale job":
                history.job_map[1]["jobs"][0]["run_attempt"] = 2
            if defect == "limit":
                history.pages[1][0]["run_attempt"] = 1000
            if defect == "no attempt":
                del history.pages[1][0]["run_attempt"]
            with self.subTest(defect=defect):
                result = self.execute(AUTO, history, BEFORE_CUTOFF)
                self.assertEqual((result["code"], result["output"]), (1, ""))
                self.assertLessEqual(len(history.urls), 6)

    @patch.object(guard, "sleep")
    def test_pfn_upload_and_commit_job_shape(self, sleep):
        for defect in ("upload after skip", "upload after unchanged", "missing upload",
                       "changed without upload", "object steps", "null steps", "missing steps"):
            evidence = pfn_jobs(defect in ("missing upload", "changed without upload"))
            steps = evidence["jobs"][0]["steps"]
            if defect not in ("upload after unchanged", "missing upload", "changed without upload"):
                for step in steps:
                    step["conclusion"] = "skipped"
            if defect.startswith("upload after"):
                steps[-1]["conclusion"] = "success"
            if defect == "missing upload":
                steps.pop()
            if defect == "changed without upload":
                steps[-1]["conclusion"] = "skipped"
            if defect in ("object steps", "null steps"):
                evidence["jobs"][1]["steps"] = {} if defect == "object steps" else None
            if defect == "missing steps":
                del evidence["jobs"][1]["steps"]
            history = Fetch({1: [run_record(1, "2026-10-07T14:00:00Z")]}, {1: evidence})
            with self.subTest(defect=defect):
                result = self.execute(AUTO, history, pfn=True)
                self.assertEqual((result["code"], result["output"]), (1, ""))

    @patch.object(guard, "sleep")
    def test_attempt_job_ids(self, sleep):
        noop = pfn_jobs(False)
        for step in noop["jobs"][0]["steps"]:
            step["conclusion"] = "skipped"
        for state, evidence in (("changed", pfn_jobs(True)), ("unchanged", pfn_jobs(False)),
                                ("noop", noop), ("props", jobs("success"))):
            def check(payload):
                history = Fetch({1: [run_record(1, "2026-10-07T14:00:00Z")]}, {1: payload})
                result = self.execute(AUTO, history, BEFORE_CUTOFF, pfn=state != "props")
                return result["code"], result["output"]

            self.assertEqual(check(evidence), (0, "go=true\n" if state == "noop" else "go=false\n"))
            for index, job in enumerate(evidence["jobs"]):
                invalid = ["missing", None, 0, -1, "invalid", str(job["id"]), True, False, 1.5]
                if state != "props":
                    invalid.append(evidence["jobs"][1 - index]["id"])
                for value in invalid:
                    with self.subTest(state=state, job=job["name"], value=value):
                        broken = deepcopy(evidence)
                        if value == "missing":
                            del broken["jobs"][index]["id"]
                        else:
                            broken["jobs"][index]["id"] = value
                        self.assertEqual(check(broken), (1, ""))

    @patch.object(guard, "sleep")
    def test_workflow_job_graph(self, sleep):
        def outcome(payload, pfn=True):
            payload["total_count"] = len(payload["jobs"])
            history = Fetch({1: [run_record(1, "2026-10-07T14:00:00Z")]}, {1: payload})
            result = self.execute(AUTO, history, BEFORE_CUTOFF, pfn)
            return result["code"], result["output"]

        noop = pfn_jobs(False)
        for step in noop["jobs"][0]["steps"]:
            step["conclusion"] = "skipped"
        changed = pfn_jobs(True)
        unchanged = pfn_jobs(False)
        for payload, expected in [(noop, "true"), (unchanged, "false"), (changed, "false")]:
            for order in (payload["jobs"], payload["jobs"][::-1]):
                self.assertEqual(outcome({"jobs": order}), (0, f"go={expected}\n"))

        for defect in ("skipped work successful commit", "empty successful commit", "unchanged with successful commit", "merged roles",
                       "misplaced download", "missing download", "skipped download", "reversed commit",
                       "swapped roles", "duplicate commit", "missing commit", "extra job", "unknown scrape",
                       "duplicate step", "duplicate download across roles", "running job", "failed commit"):
            payload = deepcopy(noop if defect in ("skipped work successful commit", "empty successful commit") else
                               unchanged if defect == "unchanged with successful commit" else changed)
            scrape, commit = payload["jobs"]
            if defect in ("empty successful commit", "unchanged with successful commit"):
                commit["conclusion"] = "success"
            elif defect == "skipped work successful commit":
                commit["conclusion"] = "success"
                commit["steps"] = deepcopy(changed["jobs"][1]["steps"])
                for step in commit["steps"]:
                    step["conclusion"] = "skipped"
            elif defect == "merged roles":
                scrape["steps"].extend(payload["jobs"].pop()["steps"])
            elif defect == "misplaced download":
                scrape["steps"].append(commit["steps"].pop(0))
            elif defect == "missing download":
                commit["steps"].pop(0)
            elif defect == "skipped download":
                commit["steps"][0]["conclusion"] = "skipped"
            elif defect == "reversed commit":
                commit["steps"].reverse()
            elif defect == "swapped roles":
                scrape["name"], commit["name"] = commit["name"], scrape["name"]
            elif defect == "duplicate commit":
                payload["jobs"].append(commit)
            elif defect == "missing commit":
                payload["jobs"].pop()
            elif defect == "extra job":
                payload["jobs"].append(dict(commit, name="other", steps=[]))
            elif defect == "unknown scrape":
                scrape["name"] = "other"
            elif defect == "duplicate step":
                scrape["steps"].append(scrape["steps"][0])
            elif defect == "duplicate download across roles":
                scrape["steps"].append(commit["steps"][0])
            elif defect == "running job":
                scrape["status"] = "in_progress"
            elif defect == "failed commit":
                commit["conclusion"] = "failure"
            with self.subTest(defect=defect):
                self.assertEqual(outcome(payload), (1, ""))
        for state in ("success", "skipped"):
            wrong = jobs(state)
            wrong["jobs"][0]["name"] = "other"
            self.assertEqual(outcome(wrong, False), (1, ""))

    @patch.object(guard, "sleep")
    def test_run_state_combinations(self, sleep):
        for pfn in (False, True):
            for status in ("queued", "pending", "requested", "waiting"):
                for conclusion in (None, "success", "failure", "skipped", "unknown", "missing"):
                    record = dict(run_record(1, "2026-10-07T14:00:00Z"), status=status, conclusion=conclusion)
                    if conclusion == "missing":
                        del record["conclusion"]
                    history = Fetch({1: [record]}, {})
                    with self.subTest(pfn=pfn, status=status, conclusion=conclusion):
                        result = self.execute(AUTO, history, BEFORE_CUTOFF, pfn)
                        expected = (0, "go=true\n") if conclusion is None else (1, "")
                        self.assertEqual((result["code"], result["output"]), expected)
                        self.assertEqual(len(history.urls), 1 if conclusion is None else 2)
            for defect in (dict(status="in_progress", conclusion=None), dict(status="unknown"),
                           dict(conclusion=None), dict(conclusion="unknown"), dict(id=-1),
                           dict(run_started_at="2026-10-08T14:00:00Z"), dict(run_started_at="invalid")):
                record = dict(run_record(1, "2026-10-07T14:00:00Z", conclusion="failure"), **defect)
                result = self.execute(AUTO, Fetch({1: [record]}, {}), BEFORE_CUTOFF, pfn)
                self.assertEqual((result["code"], result["output"]), (1, ""))

    def test_weekly_midnight_and_delayed_schedule(self):
        for boundary, late in [("2026-03-04T08:00:00Z", "2026-03-11T06:59:59Z"),
                               ("2026-10-28T07:00:00Z", "2026-11-04T07:59:59Z")]:
            now = guard.parse_time(late)
            for delta, expected in [(0, "false"), (1, "true")]:
                prior = guard.parse_time(boundary) - guard.timedelta(seconds=delta)
                history = Fetch({1: [run_record(1, prior.strftime("%Y-%m-%dT%H:%M:%SZ"))]}, {1: pfn_jobs(False)})
                result = self.execute({"GITHUB_EVENT_NAME": "schedule"}, history, now, True)
                self.assertEqual(result["output"], f"go={expected}\n")

    def test_three_arrivals_default_pending_replacement(self):
        # Model GitHub's single pending slot, not a live scheduler test.
        # A replaced recovery never reaches the guard. Keep this limitation
        # explicit until queue: max is supported by the workflow linter.
        for pfn, group in [(True, "pfn-weekly"), (False, "props-daily")]:
            workflow = (SCRIPT.parents[1] / "workflows" / f"{group}.yml").read_text()
            concurrency = workflow.split("concurrency:", 1)[1].split("jobs:", 1)[0]
            self.assertNotIn("queue:", concurrency)
            recovery = {"GITHUB_EVENT_NAME": "workflow_dispatch"}
            for contender in (AUTO, {"GITHUB_EVENT_NAME": "schedule"}):
                pending = [recovery]
                replaced = pending.pop()
                pending.append(contender)
                self.assertIs(replaced, recovery)
                # The running pull finishes successfully before admission.
                history = Fetch({1: [run_record(1, "2026-10-07T14:00:00Z")]},
                                {1: pfn_jobs(True) if pfn else jobs("success")})
                result = self.execute(pending.pop(), history, pfn=pfn)
                self.assertEqual(result["output"], "go=false\n")
                # Today's no-input Muse call has the same contract as recovery.
                self.assertEqual(self.execute(recovery, None, pfn=pfn)["output"], "go=true\n")

    def test_workflow_wiring_and_scrape_shell(self):
        for group, work in [("props-daily", "Pull providers"), ("pfn-weekly", "Scrape PFN tables")]:
            workflow = (SCRIPT.parents[1] / "workflows" / f"{group}.yml").read_text()
            self.assertIn(f"group: {group}\n  cancel-in-progress: false", workflow)
            self.assertIn("AUTOMATED: ${{ inputs.automated }}", workflow)
            step = workflow.split(f"- name: {work}", 1)[1].split("run: |", 1)[0]
            self.assertIn("if: steps.guard.outputs.go == 'true'", step)
            self.assertLess(workflow.index("id: guard"), workflow.index(f"- name: {work}"))
        shell = workflow.split("id: scrape", 1)[1].split("run: |", 1)[1].split("      - name:", 1)[0]
        with tempfile.TemporaryDirectory() as directory:
            script = Path(directory, "pipeline/pfn/scrape.py")
            script.parent.mkdir(parents=True)
            output = Path(directory, "output")
            for status, expected in [("status: changed", "true"), ("status: unchanged", "false"),
                                     ("status: changed?", ""), ("", ""), ("status: unknown", ""),
                                     ("status: changed\nstatus: unchanged", ""), ("failure", "")]:
                output.write_text("")
                script.write_text("raise SystemExit(2)" if status == "failure" else f"print({status!r})")
                result = subprocess.run(["bash", "-ec", textwrap.dedent(shell).replace("/tmp/", "./")],
                                        cwd=directory, env={"GITHUB_OUTPUT": str(output)}, capture_output=True)
                self.assertEqual(result.returncode == 0, bool(expected))
                self.assertEqual(output.read_text(), f"changed={expected}\n" if expected else "")


AUTO = {"GITHUB_EVENT_NAME": "workflow_dispatch", "AUTOMATED": "true"}


def pfn_jobs(changed):
    records = [{"id": 163365521500, "name": "scrape", "status": "completed", "conclusion": "success", "steps": [
        {"status": "completed", "name": name, "conclusion": "success" if ran else "skipped"}
        for name, ran in [("Scrape PFN tables", True), ("Confirm unchanged PFN tables", not changed),
                          ("Push PFN tables to Vercel (only when changed)", changed),
                          ("Upload refreshed PFN data for commit job", changed),
                          ("Commit and push changed PFN state", changed)]
    ]}]
    commit = records[0]["steps"].pop()
    download = {"name": "Download refreshed PFN data", "status": "completed", "conclusion": "success"}
    records.append({"id": 163365748201, "name": "commit-state", "status": "completed",
                    "conclusion": "success" if changed else "skipped", "steps": [download, commit] if changed else []})
    return {"total_count": len(records), "jobs": records}


if __name__ == "__main__":
    unittest.main()
