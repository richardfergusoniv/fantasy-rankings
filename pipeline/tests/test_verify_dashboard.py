"""The props workflow reads the stored snapshot with the existing cron secret."""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from unittest.mock import patch

import pytest


def _module():
    path = Path(__file__).resolve().parents[1] / "scripts" / "verify_dashboard.py"
    spec = importlib.util.spec_from_file_location("verify_dashboard", path)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


def test_stored_snapshot_request_sends_the_cron_secret_and_unwraps_dashboard():
    module = _module()
    payload = {"ok": True, "dashboard": {"week": 5, "rankings": []}}

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return json.dumps(payload).encode()

    with patch.object(module.urllib.request, "urlopen", return_value=FakeResponse()) as urlopen:
        dashboard = module.stored_snapshot_request(
            "https://example.test/api/cron/jobs?job=read-dashboard-snapshot",
            "secret",
        )

    request = urlopen.call_args.args[0]
    assert request.full_url.endswith("job=read-dashboard-snapshot")
    assert request.get_header("Authorization") == "Bearer secret"
    assert dashboard == payload["dashboard"]


def test_stored_snapshot_request_rejects_a_body_without_a_dashboard():
    module = _module()

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b'{"ok": true}'

    with patch.object(module.urllib.request, "urlopen", return_value=FakeResponse()):
        try:
            module.stored_snapshot_request("https://example.test/snapshot", "secret")
        except RuntimeError as error:
            assert "no dashboard" in str(error)
        else:
            raise AssertionError("expected a missing dashboard to fail")


def test_td_probability_error_skips_when_anytime_td_is_missing():
    module = _module()
    player = {"player": "Backup QB", "position": "QB", "td_probability": None}
    assert module.td_probability_error(player, {"rush_td": None}) is None
    assert module.td_probability_error(player, {"rush_td": 0.12}) is None


def test_td_probability_error_flags_mismatched_values():
    module = _module()
    player = {"player": "Star WR", "position": "WR", "td_probability": 0.4}
    assert module.td_probability_error(player, {"rec_td": 0.4}) is None
    error = module.td_probability_error(player, {"rec_td": 0.1})
    assert error is not None and error.startswith("TD Star WR rec_td:")


def test_td_probability_error_uses_rush_td_for_rb():
    # RBs map anytime TD to rush_td (same as the app's adaptVegasStatsForScorer).
    module = _module()
    rb = {"player": "Workhorse RB", "position": "RB", "td_probability": 0.35}
    assert module.td_probability_error(rb, {"rush_td": 0.35, "rec_td": 0.1}) is None
    error = module.td_probability_error(rb, {"rush_td": None, "rec_td": 0.35})
    assert error is not None and "rush_td" in error


def test_td_probability_error_uses_rec_td_for_wr_and_te():
    module = _module()
    wr = {"player": "X Receiver", "position": "WR", "td_probability": 0.22}
    assert module.td_probability_error(wr, {"rec_td": 0.22, "rush_td": 0.05}) is None
    te_error = module.td_probability_error(
        {"player": "Tight End", "position": "TE", "td_probability": 0.18},
        {"rec_td": None, "rush_td": 0.18},
    )
    assert te_error is not None and "rec_td" in te_error


def test_td_probability_error_uses_rush_td_for_qb():
    module = _module()
    qb = {"player": "Scrambling QB", "position": "QB", "td_probability": 0.2}
    assert module.td_probability_error(qb, {"rush_td": 0.2}) is None
    error = module.td_probability_error(qb, {"rush_td": 0.05})
    assert error is not None and error.startswith("TD Scrambling QB rush_td:")


def test_anytime_td_score_key_matches_app_contract():
    module = _module()
    assert module.anytime_td_score_key("WR") == "rec_td"
    assert module.anytime_td_score_key("TE") == "rec_td"
    assert module.anytime_td_score_key("RB") == "rush_td"
    assert module.anytime_td_score_key("QB") == "rush_td"
    assert module.anytime_td_score_key("UNK") == "rush_td"


def test_persist_diagnostics_writes_full_error_list():
    import tempfile

    module = _module()
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "verify_dashboard_errors.json"
        errors = [f"err-{i}" for i in range(40)]
        warnings = ["warn-a"]
        written = module.persist_diagnostics(
            path,
            errors=errors,
            warnings=warnings,
            week=9,
            as_of="2026-11-04T12:00:00.000Z",
        )
        assert written == path
        payload = json.loads(path.read_text())
        assert payload["ok"] is False
        assert payload["errorCount"] == 40
        assert payload["warningCount"] == 1
        assert payload["errors"] == errors
        assert payload["warnings"] == warnings
        assert payload["week"] == 9


def test_diagnostics_path_honors_env():
    import os
    import tempfile

    module = _module()
    with tempfile.TemporaryDirectory() as tmp:
        staged = Path(tmp) / "staged_for_push.json"
        override = Path(tmp) / "custom" / "errors.json"
        previous = os.environ.get("VERIFY_ERRORS_PATH")
        try:
            os.environ["VERIFY_ERRORS_PATH"] = str(override)
            assert module.diagnostics_path(staged) == override
            del os.environ["VERIFY_ERRORS_PATH"]
            assert module.diagnostics_path(staged) == Path(tmp) / "verify_dashboard_errors.json"
        finally:
            if previous is None:
                os.environ.pop("VERIFY_ERRORS_PATH", None)
            else:
                os.environ["VERIFY_ERRORS_PATH"] = previous


@pytest.fixture
def verify(tmp_path, monkeypatch):
    module = _module()
    leagues = [f"league-{i}" for i in range(6)]
    table = {f"team-{i}": {pos: {"rank": i} for pos in module.SKILL_POSITIONS}
             for i in range(1, 33)}
    dash = {
        "week": 5, "asOf": "2026-10-08T12:00:00Z",
        "rankings": [
            {"leagueId": lid, "name": f"Kicker {i}", "position": "K",
             "projectionSource": "sleeper", "leagueProjection": 8}
            for lid in leagues for i in range(28)
        ],
        "defenses": [{"leagueId": lid, "team": team, "pregameProjection": 6}
                     for lid in leagues for team in table],
        "analytics": {"entities": [{"name": "Test Runner"}]},
        "strengthOfSchedule": [{"leagueId": lid, "throughWeek": 4, "table": table}
                               for lid in leagues],
    }
    board, grades, diagnostics = (tmp_path / name for name in ("board.json", "sos.json", "errors.json"))
    grades.write_text(json.dumps({"through_week": 4}))
    monkeypatch.setenv("CRON_SECRET", "mock")
    monkeypatch.setenv("VERIFY_ERRORS_PATH", str(diagnostics))
    monkeypatch.setattr(module.sys, "argv", ["verify_dashboard.py", str(board), str(grades)])
    monkeypatch.setattr(module, "stored_snapshot_request", lambda url, secret: dash)

    def run(status, *, source="vegas", tag="fallback", points=0, components=None, missing=False):
        player = {"player": "Test Runner", "position": "RB", "leagues": dict.fromkeys(leagues, 12)}
        if source == "vegas":
            player.update(expected_stats={"rush_yards": 90}, td_probability=0.5)
        board.write_text(json.dumps({"source": source, "projections": [player],
                                     "leagues": [{"league_id": lid} for lid in leagues]}))
        dash["rankings"].extend(
            {"leagueId": lid, "name": player["player"], "position": "RB", "injuryStatus": status,
             "projectionSource": tag, "leagueProjection": points, "projectionComponents": components}
            for lid in (leagues[:-1] if missing else leagues)
        )
        result = module.main()
        assert result == int(diagnostics.exists())
        return [e.split()[0] for e in json.loads(diagnostics.read_text())["errors"]] if result else []

    return run


def test_doubtful_suppressed_across_six_leagues(verify):
    assert verify("Doubtful") == []


@pytest.mark.parametrize("status", [
    "OUT", "\ufeff  dOuBtFuL  ", "Inactive", "IR", "Injured_Reserve", "PUP",
    "Physically   Unable\tTo Perform", "NFI", "Non-Football Injury", "non__football-illness",
    "suspended", "Suspension", "Reserve - Suspended", "sus",
])
def test_unavailable_nonzero_fails(verify, status):
    assert verify(status, points=12) == ["SUPPRESSED"] * 6


def test_unavailable_null_skips_vegas_components(verify):
    assert verify("Doubtful", tag="vegas", points=None) == []


def test_unavailable_null_does_not_hide_partial_absence_as_pool(verify):
    assert verify("Doubtful", points=None, missing=True) == ["MISS"]


@pytest.mark.parametrize("status", [None, "", "Active", "Questionable", "Unknown", "Out-for-now", "_Out", "IR\x85"])
@pytest.mark.parametrize("tag, points, yards, errors", [
    ("vegas", 12, 90, []),
    ("fallback", 0, None, ["TAG", "VALUE"] * 6),
    ("sleeper", 12, 90, ["TAG"] * 6),
    ("vegas", 11, 90, ["VALUE"] * 6),
    ("vegas", 12, 91, ["STAT"]),
])
def test_available_vegas_comparisons(verify, status, tag, points, yards, errors):
    components = {"rush_yd": yards, "rush_td": 0.5} if yards is not None else None
    assert verify(status, tag=tag, points=points, components=components) == errors


@pytest.mark.parametrize("status, tag, points, errors", [
    ("Questionable", "first_down", 12, []),
    ("Active", "vegas", 12, ["TAG"] * 6),
    ("Unknown", "first_down", 10, ["VALUE"] * 6),
    ("Doubtful", "fallback", 0, []),
])
def test_first_down_points_only(verify, status, tag, points, errors):
    assert verify(status, source="first_down", tag=tag, points=points) == errors
