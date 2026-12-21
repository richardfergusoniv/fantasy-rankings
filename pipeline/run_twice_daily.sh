#!/bin/bash
# Twice-daily props pull + consensus rebuild for the current NFL week.
# Season and week come from Sleeper's NFL state endpoint so scheduled jobs
# do not hardcode a year or Week-1 anchor date.
#
# Week numbers only line up with the regular-season schedule while Sleeper's
# season_type is "regular". In the preseason, postseason and offseason the
# week restarts (playoff week 1) or is 0, so a pull would file those props
# under a regular-season week and overwrite its stored data. Outside the
# regular season the script exits 0 without pulling. Under GitHub Actions it
# writes in_season / season / week step outputs so later steps can skip.
#
# Location-independent: runs from its own directory (works in the local
# workspace and in a GitHub Actions checkout). Uses .venv/bin/python
# when a venv exists (local), otherwise python3 from PATH (CI).
set -euo pipefail
cd "$(dirname "$0")"

if [ -x .venv/bin/python ]; then
  PY=.venv/bin/python
else
  PY=python3
fi

SEASON=""
WEEK=""
SEASON_TYPE=""
for attempt in 1 2 3; do
  if out=$($PY -c "
import json
import urllib.request
with urllib.request.urlopen('https://api.sleeper.app/v1/state/nfl', timeout=30) as resp:
    state = json.load(resp)
season_type = str(state.get('season_type') or 'unknown').strip().lower()
print(int(state['season']), max(1, min(18, int(state.get('week') or 0))), season_type)
") && read -r SEASON WEEK SEASON_TYPE <<< "$out" && [[ "$SEASON" =~ ^[0-9]+$ && "$WEEK" =~ ^[0-9]+$ && "$SEASON_TYPE" =~ ^[a-z_]+$ ]]; then
    break
  fi
  SEASON=""
  WEEK=""
  SEASON_TYPE=""
  if [ "$attempt" -eq 3 ]; then
    echo "Unable to read a valid Sleeper NFL state after 3 attempts." >&2
    exit 1
  fi
  sleep 5
done

step_output() {
  if [ -n "${GITHUB_OUTPUT:-}" ]; then
    echo "$1" >> "$GITHUB_OUTPUT"
  fi
}

if [ "$SEASON_TYPE" != "regular" ]; then
  echo "Sleeper season_type is ${SEASON_TYPE} (season ${SEASON}), not regular: skipping the props pull."
  step_output "in_season=false"
  exit 0
fi

echo "pulling all providers for ${SEASON} week ${WEEK}..."
$PY -m props_aggregator.cli pull --all --week "${WEEK}" --season "${SEASON}"
echo "building Vegas fantasy projections for week ${WEEK}..."
$PY -m props_aggregator.cli --data-dir data project --week "${WEEK}" --season "${SEASON}"
step_output "season=${SEASON}"
step_output "week=${WEEK}"
step_output "in_season=true"
echo "done."
