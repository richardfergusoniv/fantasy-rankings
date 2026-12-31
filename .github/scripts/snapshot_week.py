"""Read-only dashboard freshness check. Actions logs and summaries are public."""
import json
import os
import re
from datetime import datetime
from http.client import HTTPSConnection


def get_json(host, path, limit, headers):
    # http.client never follows redirects. Bound the read even without Content-Length.
    connection = HTTPSConnection(host, timeout=30)
    try:
        connection.request("GET", path, headers=headers)
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError
        body = response.read(limit + 1)
        if len(body) > limit:
            raise ValueError
        return json.loads(body)
    finally:
        connection.close()


def week(value):
    if type(value) is not int or not 1 <= value <= 18:
        raise ValueError
    return value


def check():
    try:
        state = get_json("api.sleeper.app", "/v1/state/nfl", 64 * 1024, {})
        season_type = state["season_type"]
        if season_type in ("pre", "post", "off", "preseason", "postseason", "offseason"):
            return 0, ""
        if season_type != "regular" or not re.fullmatch(r"20[0-9]{2}", state["season"]):
            raise ValueError
        current = week(state["week"])
    except Exception:
        return 2, "ERROR Sleeper fetch or invalid state"

    try:
        token = os.environ["CRON_SECRET"]
        if not token.strip():
            raise ValueError
        result = get_json(
            "fantasy-rankings-ten.vercel.app",
            "/api/cron/jobs?job=read-dashboard-snapshot",
            32 * 1024 * 1024,
            {"Authorization": f"Bearer {token}"},
        )
        if result["ok"] is not True:
            raise ValueError
        dashboard = result["dashboard"]
        season = dashboard["season"]
        if type(season) is not int or not 2000 <= season <= 2099:
            raise ValueError
        stored = week(dashboard["week"])
        as_of = dashboard["asOf"]
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{3})?Z", as_of):
            raise ValueError
        datetime.fromisoformat(as_of[:-1])
    except Exception:
        # Exception text can contain private payloads or authentication details.
        return 2, "ERROR snapshot fetch or invalid data"

    stale = stored < current
    status = "STALE" if stale else "OK"
    return int(stale), f"{status} snapshot week {stored}, Sleeper week {current}, asOf {as_of}"


if __name__ == "__main__":
    code, summary = check()
    if summary:
        print(summary)
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as output:
            print(summary, file=output)
    raise SystemExit(code)
