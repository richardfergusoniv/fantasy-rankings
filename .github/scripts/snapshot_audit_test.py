"""Exercise the workflow entry point with synthetic data and no network."""
import io
import json
import os
import runpy
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("snapshot_audit.py")
PRIVATE = "::warning::private\n"


def sample(count=200):
    leagues = [dict(id=PRIVATE + str(i), waiverGrades=[]) for i in range(2)]
    leagues[0]["waiverGrades"] = [
        dict(playerId=PRIVATE + str(i), label="Watch", score=0) for i in range(2)]
    rankings = [dict(leagueId=league["id"], playerId=PRIVATE + str(i),
                     vegasProjection=0 if i < count else None, projectionSource="vegas")
                for league in leagues for i in range(count + 1)]
    defenses = [dict(leagueId=league["id"], team=PRIVATE + source, projectedPointsSource=source,
                     opponentProjectedPoints=points, pregameProjection=12)
                for league in leagues for source, points in [("unavailable", None), ("vegas", 0)]]
    return dict(ok=True, dashboard=dict(
        season=2026, week=17, asOf="2026-12-30T12:00:00.123Z", status="ok",
        sourceErrors=[], leagues=leagues, rankings=rankings, defenses=defenses,
        weeklyChartRankings=[dict(playerId=PRIVATE, vegasProjection=1)]))


class AuditTest(unittest.TestCase):
    def check(self, payload, outcome="schema_error", status=200, size=None, failure=None):
        body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        stdout, stderr = io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as temp, patch("http.client.HTTPSConnection") as https:
            summary = Path(temp) / "summary"
            connection = https.return_value
            connection.getresponse.side_effect = failure
            response = connection.getresponse.return_value
            response.status, response.length = status, size
            response.read.return_value = body
            with patch.dict(os.environ, {"CRON_SECRET": "synthetic-only",
                                         "GITHUB_STEP_SUMMARY": str(summary)}, clear=True), \
                    redirect_stdout(stdout), redirect_stderr(stderr), self.assertRaises(SystemExit) as exit:
                runpy.run_path(str(SCRIPT), run_name="__main__")
            self.assertEqual(exit.exception.code, int(outcome != "ok"))
            self.assertTrue(stderr.getvalue() == "")
            self.assertTrue(stdout.getvalue() == summary.read_text())
            self.assertTrue(len(stdout.getvalue()) < 400 and len(stdout.getvalue().splitlines()) == 1)
            self.assertTrue(all(word not in stdout.getvalue() for word in ("private", "synthetic", "Bearer")))
            https.assert_called_once_with("fantasy-rankings-ten.vercel.app", timeout=30)
            self.assertEqual(connection.request.call_count, 1)
            self.assertTrue(connection.request.call_args.args ==
                            ("GET", "/api/cron/jobs?job=read-dashboard-snapshot"))
            self.assertTrue(connection.request.call_args.kwargs ==
                            {"headers": {"Authorization": "Bearer synthetic-only"}})
            connection.close.assert_called_once()
            if status != 200:
                response.read.assert_not_called()
            elif not failure:
                response.read.assert_called_once_with(32 * 1024 * 1024 + 1)
            result = json.loads(stdout.getvalue())
            self.assertEqual(result["outcome"], outcome)
            return result

    def test_exact_contract_and_threshold(self):
        self.assertEqual(self.check(sample(), "ok"), dict(
            outcome="ok", snapshotOk=True, sourceErrorCount=0, season=2026, week=17,
            asOf="2026-12-30T12:00:00.123Z", vegasPlayers=200, gate200=True,
            defenseRows=4, missingOpponentPoints=2, leagues=2, leaguesWithGrades=1, grades=2))
        self.assertFalse(self.check(sample(199), "below_gate")["gate200"])

    def test_explicit_zero(self):
        data = sample(0)
        data["dashboard"]["leagues"][0]["waiverGrades"] = []
        result = self.check(data, "below_gate")
        self.assertEqual((result["vegasPlayers"], result["leaguesWithGrades"], result["grades"]), (0, 0, 0))

    def test_missing_or_inconsistent(self):
        for collection, key, metric in [
            ("rankings", "vegasProjection", "gate200"), ("rankings", "playerId", "vegasPlayers"),
            ("defenses", "opponentProjectedPoints", "missingOpponentPoints"),
            ("leagues", "waiverGrades", "grades")]:
            data = sample()
            del data["dashboard"][collection][0][key]
            self.assertIsNone(self.check(data)[metric])
        data = sample()
        data["dashboard"]["defenses"][0]["projectedPointsSource"] = "vegas"
        data["dashboard"]["rankings"][0]["vegasProjection"] = True
        data["dashboard"]["leagues"][0]["waiverGrades"] = [{}]
        result = self.check(data)
        for key in ("vegasPlayers", "gate200", "missingOpponentPoints", "leaguesWithGrades", "grades"):
            self.assertIsNone(result[key])

    def test_incomplete_cohort(self):
        for key in ("rankings", "leagues", "defenses"):
            data = sample()
            data["dashboard"][key] = []
            self.check(data)
        for key, metric in [("defenses", "defenseRows"), ("rankings", "vegasPlayers")]:
            data = sample()
            rows = data["dashboard"][key]
            rows.pop()
            self.assertIsNone(self.check(data)[metric])
            rows.append(rows[-1])
            self.assertIsNone(self.check(data)[metric])

    def test_metadata(self):
        for key, value in [("status", PRIVATE), ("week", True), ("week", 19), ("season", "2026"),
                           ("asOf", "2026-02-30T12:00:00Z"), ("asOf", PRIVATE), ("sourceErrors", {})]:
            data = sample()
            data["dashboard"][key] = value
            self.check(data)
            del data["dashboard"][key]
            self.check(data)
        data = sample()
        data["dashboard"].update(status="partial", sourceErrors=[PRIVATE])
        result = self.check(data, "source_error")
        self.assertEqual((result["snapshotOk"], result["sourceErrorCount"], result["grades"]), (False, 1, None))

    def test_source_failure(self):
        self.check(dict(sample(), ignored=float("nan")), "source_error")
        for status in (302, 307, 401, 500):
            self.check(sample(), "source_error", status=status)
        for payload in (dict(ok=False, error=PRIVATE), b"{", b'{"ok":false,"ok":true}', b" " * (32 * 1024 * 1024 + 1)):
            self.check(payload, "source_error")
        self.check(sample(), "source_error", size=999999)
        self.check(sample(), "source_error", failure=TimeoutError(PRIVATE))


if __name__ == "__main__":
    unittest.main()
