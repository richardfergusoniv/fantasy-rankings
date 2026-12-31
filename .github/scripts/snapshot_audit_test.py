"""Exercise the workflow entry point with synthetic data and no network."""
import io
import json
import os
import runpy
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("snapshot_audit.py")
ROOT = SCRIPT.resolve().parents[2]
PRIVATE = "::warning::private\n"


def sample(count=200):
    leagues = [dict(id=PRIVATE + str(i), waiverGrades=[]) for i in range(2)]
    leagues[0]["waiverGrades"] = [
        dict(playerId=PRIVATE + str(i), label="Watch", score=0) for i in range(2)]
    rankings = [dict(leagueId=league["id"], playerId=PRIVATE + str(i),
                     vegasProjection=0 if i < count else None, projectionSource="vegas")
                for league in leagues for i in range(count + 1)]
    defenses = [dict(leagueId=league["id"], team=PRIVATE + source,
                     opponent=PRIVATE + ("vegas" if points is None else "unavailable"),
                     isAway=points is None, projectedPointsSource=source,
                     opponentProjectedPoints=points, pregameProjection=12)
                for league in leagues for source, points in [("unavailable", None), ("vegas", 0)]]
    schedule = {r["team"]: [dict(week=17, opponent=r["opponent"], isAway=r["isAway"])]
                for r in defenses}
    return dict(ok=True, dashboard=dict(upcomingGames=schedule,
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

    def test_grade_uniqueness_is_per_league(self):
        data = sample()
        first, second = data["dashboard"]["leagues"]
        grade = first["waiverGrades"][0]
        second["waiverGrades"].append(grade)
        result = self.check(data, "ok")
        self.assertEqual((result["leaguesWithGrades"], result["grades"]), (2, 3))
        first["waiverGrades"].append(dict(grade, score=1))
        result = self.check(data)
        self.assertIsNone(result["grades"])
        self.assertIsNone(result["leaguesWithGrades"])
        self.assertEqual(result["defenseRows"], 4)

    def test_reciprocal_schedule(self):
        for defect in ("one_side", "self", "same_side", "reversed", "unknown"):
            data = sample()
            rows = data["dashboard"]["defenses"]
            if defect == "one_side":
                del rows[::2]
            elif defect == "self":
                for row in rows:
                    row["opponent"] = row["team"]
            elif defect == "same_side":
                for row in rows:
                    row["isAway"] = False
            elif defect == "reversed":
                for row in rows[2:]:
                    row["isAway"] = not row["isAway"]
            else:
                rows[0]["opponent"] = PRIVATE + "unknown"
            result = self.check(data)
            self.assertIsNone(result["defenseRows"])
            self.assertIsNone(result["missingOpponentPoints"])
            self.assertEqual(result["grades"], 2)

    def round_trip(self, data):
        # The real cache parser validates individual rows, not relationships between them.
        script = """
            import {baseDashboard} from "./api/_lib/test-fixtures.ts";
            import {parseUsableDashboard, serializeDashboardForCache} from "./api/_lib/dashboard-schemas.ts";
            import {readFileSync} from "node:fs";
            const base = baseDashboard();
            const d = JSON.parse(readFileSync(0, "utf8")).dashboard;
            d.rankings = d.rankings.map(r => ({...base.rankings[0], ...r}));
            d.leagues = d.leagues.map(l => ({...base.leagues[0], ...l, waiverGrades:
                l.waiverGrades.map(g => ({name:"", position:"QB", team:null, projection:null,
                    dropCandidate:null, bid:null, ...g}))}));
            d.defenses = d.defenses.map(r => ({displayProjection:null, projectionSource:null,
                actualScore:null, gamePhase:null, gameTime:null, components:null, rank:null, ...r}));
            const dashboard = parseUsableDashboard(serializeDashboardForCache({...base, ...d}));
            if (!dashboard) process.exit(1);
            process.stdout.write(JSON.stringify({ok:true, dashboard}));
        """
        return subprocess.run(["node", "--import", "tsx", "--input-type=module", "-e", script],
                              cwd=ROOT, input=json.dumps(data).encode(), capture_output=True,
                              timeout=20, check=True).stdout

    @unittest.skipUnless((ROOT / "node_modules/tsx").exists(), "cache round trip requires npm ci")
    def test_cache_round_trip(self):
        for defect in (None, "duplicate", "one_side"):
            data = sample()
            d = data["dashboard"]
            grades = d["leagues"][0]["waiverGrades"]
            d["leagues"][1]["waiverGrades"].append(grades[0])
            if defect == "duplicate":
                grades.append(grades[0])
            elif defect == "one_side":
                del d["defenses"][::2]
            result = self.check(self.round_trip(data), "schema_error" if defect else "ok")
            self.assertEqual(result["grades"], None if defect == "duplicate" else 3)
            self.assertEqual(result["leaguesWithGrades"], None if defect == "duplicate" else 2)
            self.assertEqual(result["defenseRows"], None if defect == "one_side" else 4)
            self.assertEqual(result["missingOpponentPoints"], None if defect == "one_side" else 2)

    def test_missing_current_schedule(self):
        for defect in ("legacy", "empty", "future", "duplicate", "partial"):
            data = sample()
            d = data["dashboard"]
            games = d["upcomingGames"]
            first = next(iter(games.values()))
            if defect == "legacy":
                del d["upcomingGames"]
            elif defect == "empty":
                games.clear()
            elif defect == "future":
                for entries in games.values():
                    entries[0]["week"] += 1
            elif defect == "duplicate":
                first.append(first[0])
            else:
                first.clear()
            result = self.check(data)
            self.assertIsNone(result["defenseRows"])
            self.assertIsNone(result["missingOpponentPoints"])
            self.assertEqual(result["vegasPlayers"], 200)

    @unittest.skipUnless((ROOT / "node_modules/tsx").exists(), "cache round trip requires npm ci")
    def test_stored_schedule_and_shared_totals(self):
        for defect in (None, "lost_game", "orientation", "availability", "value"):
            with self.subTest(defect=defect):
                data = sample()
                d = data["dashboard"]
                rows = d["defenses"]
                games = d["upcomingGames"]
                for row in rows:
                    row.update(projectedPointsSource="unavailable", opponentProjectedPoints=None)
                # A second game with a valid zero and a nonzero total.
                for row in rows[:]:
                    other = dict(row, team=row["team"] + "2", opponent=row["opponent"] + "2",
                                 projectedPointsSource="vegas", opponentProjectedPoints=0 if row["isAway"] else 20.5)
                    rows.append(other)
                    games[other["team"]] = [dict(week=17, opponent=other["opponent"], isAway=other["isAway"])]
                # Two teams on bye now meet next week. Neither belongs in current DEF rows.
                for side in (0, 1):
                    games[PRIVATE + str(side)] = [
                        dict(week=17, opponent=None, isAway=False),
                        dict(week=18, opponent=PRIVATE + str(1 - side), isAway=bool(side))]
                if defect == "lost_game":
                    del rows[:4]
                elif defect == "orientation":
                    for row in rows:
                        row["isAway"] = not row["isAway"]
                elif defect == "availability":
                    rows[0].update(projectedPointsSource="vegas", opponentProjectedPoints=0)
                elif defect == "value":
                    rows[-1]["opponentProjectedPoints"] += 1
                result = self.check(self.round_trip(data), "schema_error" if defect else "ok")
                self.assertEqual(result["defenseRows"], None if defect else 8)
                self.assertEqual(result["missingOpponentPoints"], None if defect else 4)
                self.assertEqual(result["grades"], 2)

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
