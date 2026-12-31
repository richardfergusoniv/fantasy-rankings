"""Exercise the workflow script as __main__ with synthetic HTTPS responses."""
import io
import json
import os
import runpy
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import Mock, call, patch

SCRIPT = Path(__file__).with_name("snapshot_week.py")
STATE = {"season_type": "regular", "season": "2026", "week": 17}
STAMP = "2026-12-30T11:13:25.000Z"
DATA = {"season": 2026, "week": 17, "asOf": STAMP, "extra": "PRIVATE"}


def response(data, status=200):
    body = data if isinstance(data, bytes) else json.dumps(data).encode()
    return Mock(status=status, read=Mock(return_value=body))


def snapshot(**changes):
    return response({"ok": True, "dashboard": DATA | changes})


class Watchdog(unittest.TestCase):
    def run_check(self, replies, code, expected, token="synthetic"):
        stdout, stderr = io.StringIO(), io.StringIO()
        with tempfile.TemporaryDirectory() as folder, patch("http.client.HTTPSConnection") as https:
            summary = Path(folder) / "summary"
            env = {"GITHUB_STEP_SUMMARY": str(summary), "CRON_SECRET": token}
            connection = https.return_value
            connection.getresponse.side_effect = replies
            with patch.dict(os.environ, env, clear=True), redirect_stdout(stdout), redirect_stderr(stderr):
                with self.assertRaises(SystemExit) as exit_info:
                    runpy.run_path(str(SCRIPT), run_name="__main__")
            self.assertEqual(stdout.getvalue(), expected)
            self.assertEqual(stderr.getvalue(), "")
            self.assertEqual(exit_info.exception.code, code)
            self.assertEqual(summary.read_text() if summary.exists() else "", expected)
            hosts = [call("api.sleeper.app", timeout=30)]
            requests = [call("GET", "/v1/state/nfl", headers={})]
            if len(replies) == 2:
                hosts.append(call("fantasy-rankings-ten.vercel.app", timeout=30))
                requests.append(call("GET", "/api/cron/jobs?job=read-dashboard-snapshot",
                                     headers={"Authorization": "Bearer synthetic"}))
            self.assertEqual(https.call_args_list, hosts)
            self.assertEqual(connection.request.call_args_list, requests)

    def test_regular(self):
        for week, code, status in [(16, 1, "STALE"), (17, 0, "OK"), (18, 0, "OK")]:
            self.run_check([response(STATE), snapshot(week=week)], code,
                           f"{status} snapshot week {week}, Sleeper week 17, asOf {STAMP}\n")

    def test_skip_without_reading_snapshot(self):
        for phase in ("post", "postseason", "pre", "off"):
            self.run_check([response({"season_type": phase})], 0, "", token="")

    def test_sleeper_failure(self):
        error = "ERROR Sleeper fetch or invalid state\n"
        for reply in [TimeoutError("PRIVATE"), response(b"PRIVATE"), response({}, 503)]:
            self.run_check([reply], 2, error)
        for key, invalid in [("season_type", "typo"), ("season", "PRIVATE"),
                             ("week", True), ("week", 19), ("week", "17")]:
            self.run_check([response(STATE | {key: invalid})], 2, error)
            self.run_check([response({k: v for k, v in STATE.items() if k != key})], 2, error)

    def test_snapshot_failure(self):
        error = "ERROR snapshot fetch or invalid data\n"
        self.run_check([response(STATE)], 2, error, token="")
        for reply in [TimeoutError("PRIVATE synthetic"), response(b"PRIVATE"),
                      response(DATA, 302), response(DATA, 401), response(DATA),
                      response({"ok": False, "dashboard": DATA}), snapshot(week=0),
                      snapshot(week=17.0), snapshot(season=None), snapshot(asOf=STAMP + "\nPRIVATE"),
                      snapshot(asOf="2026-02-31T12:00:00Z")]:
            self.run_check([response(STATE), reply], 2, error)
        for key in ("week", "season", "asOf"):
            data = {k: v for k, v in DATA.items() if k != key}
            self.run_check([response(STATE), response({"ok": True, "dashboard": data})], 2, error)


if __name__ == "__main__":
    unittest.main()
