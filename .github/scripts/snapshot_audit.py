"""One global owner snapshot. Public JSON fields are allowlisted. Null means unverified."""
import json
import math
import os
import re
from datetime import datetime
from http.client import HTTPSConnection

LIMIT = 32 * 1024 * 1024


def require(condition):
    if not condition:
        raise ValueError


def reject_constant(_):
    raise ValueError


def unique_object(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def fetch():
    token = os.environ["CRON_SECRET"]
    require(token.strip())
    connection = HTTPSConnection("fantasy-rankings-ten.vercel.app", timeout=30)
    try:
        # http.client does not follow redirects or retry.
        connection.request("GET", "/api/cron/jobs?job=read-dashboard-snapshot",
                           headers={"Authorization": f"Bearer {token}"})
        response = connection.getresponse()
        require(response.status == 200)
        size = response.length
        body = response.read(LIMIT + 1)
        require(len(body) <= LIMIT and (size is None or len(body) == size))
        return json.loads(body, object_pairs_hook=unique_object, parse_constant=reject_constant)
    finally:
        connection.close()


def identifier(value):
    require(isinstance(value, str) and value and value.strip() == value)
    return value


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def cohort(rows, league_ids, key):
    # The builder uses one player pool and one weekly schedule across leagues.
    require(isinstance(rows, list) and rows)
    groups = {league: set() for league in league_ids}
    for row in rows:
        group = groups[row["leagueId"]]
        item = identifier(row[key])
        require(item not in group)
        group.add(item)
    first = next(iter(groups.values()))
    require(all(group == first for group in groups.values()))
    return rows


def vegas(rows):
    players = set()
    for row in rows:
        if row["vegasProjection"] is not None:
            require(number(row["vegasProjection"]))
            players.add(row["playerId"])
    return len(players)


def current_matchups(upcoming, week):
    # upcomingSchedule includes one entry per team per week, even on a bye.
    # Legacy snapshots without this evidence cannot corroborate DEF coverage.
    require(isinstance(upcoming, dict) and upcoming)
    matchups = {}
    for team, games in upcoming.items():
        identifier(team)
        require(isinstance(games, list))
        current = [game for game in games if game["week"] == week]
        require(len(current) == 1 and type(current[0]["week"]) is int)
        opponent, away = current[0]["opponent"], current[0]["isAway"]
        require(type(away) is bool)
        if opponent is None:
            require(not away)
        else:
            matchups[team] = (identifier(opponent), away)
    return matchups


def defenses(rows, upcoming, week):
    # cohort() already requires the same unique teams in every league. buildDefenses
    # emits both sides of scheduled games only, with no placeholder rows for byes.
    schedule = current_matchups(upcoming, week)
    totals = {}
    missing = 0
    for row in rows:
        team = row["team"]
        opponent = identifier(row["opponent"])
        away = row["isAway"]
        require(team != opponent and type(away) is bool)
        require(schedule.get(team) == (opponent, away))
        points = row["opponentProjectedPoints"]
        if points is None:
            require(row["projectedPointsSource"] == "unavailable")
            missing += 1
        else:
            require(number(points) and row["projectedPointsSource"] == "vegas")
        # Every league uses the same vegasTeamTotals map, including absent totals.
        require(totals.setdefault(team, points) == points)
    require(totals.keys() == schedule.keys())
    for team, (opponent, away) in schedule.items():
        require(schedule.get(opponent) == (team, not away))
    return len(rows), missing


def waivers(leagues):
    covered = total = 0
    for league in leagues:
        grades = league["waiverGrades"]  # Optional in old caches. Only [] proves zero.
        require(isinstance(grades, list))
        players = set()
        for grade in grades:
            player = identifier(grade["playerId"])
            require(player not in players)
            players.add(player)
            require(number(grade["score"]) and grade["label"] in ("Must add", "Add", "Watch"))
        covered += bool(grades)
        total += len(grades)
    return covered, total


def audit():
    result = dict(outcome="source_error", snapshotOk=None, sourceErrorCount=None,
                  season=None, week=None, asOf=None, vegasPlayers=None, gate200=None,
                  defenseRows=None, missingOpponentPoints=None, leagues=None,
                  leaguesWithGrades=None, grades=None)
    try:
        payload = fetch()
        require(payload["ok"] is True)
        result["outcome"] = "schema_error"
        dashboard = payload["dashboard"]
        status = dashboard["status"]
        require(status in ("ok", "partial"))
        result["snapshotOk"] = status == "ok"
        errors = dashboard["sourceErrors"]
        require(isinstance(errors, list) and all(isinstance(e, str) for e in errors))
        result["sourceErrorCount"] = len(errors)
        season, week, stamp = dashboard["season"], dashboard["week"], dashboard["asOf"]
        require(type(season) is int and 2000 <= season <= 2099)
        require(type(week) is int and 1 <= week <= 18)
        require(re.fullmatch(r"20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{3})?Z", stamp))
        datetime.fromisoformat(stamp[:-1])
        result.update(season=season, week=week, asOf=stamp)
        if errors or status != "ok":
            result["outcome"] = "source_error"
            return result
        leagues = dashboard["leagues"]
        require(isinstance(leagues, list) and leagues)
        ids = {identifier(league["id"]) for league in leagues}
        require(len(ids) == len(leagues))
        result["leagues"] = len(ids)
    except Exception:
        # Never expose exception text, request details or payloads.
        return result

    # Keep independent, verified counts when one collection is malformed.
    try:
        count = vegas(cohort(dashboard["rankings"], ids, "playerId"))
        result.update(vegasPlayers=count, gate200=count >= 200)
    except (ValueError, KeyError, TypeError, OverflowError):
        pass
    try:
        rows, missing = defenses(cohort(dashboard["defenses"], ids, "team"),
                                 dashboard["upcomingGames"], week)
        result.update(defenseRows=rows, missingOpponentPoints=missing)
    except (ValueError, KeyError, TypeError, OverflowError):
        pass
    try:
        covered, grades = waivers(leagues)
        result.update(leaguesWithGrades=covered, grades=grades)
    except (ValueError, KeyError, TypeError, OverflowError):
        pass
    if None not in result.values():
        result["outcome"] = "ok" if result["gate200"] else "below_gate"
    return result


if __name__ == "__main__":
    report = audit()
    line = json.dumps(report, separators=(",", ":"))
    print(line)
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as output:
        print(line, file=output)
    raise SystemExit(int(report["outcome"] != "ok"))
