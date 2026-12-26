"""Tests: PFN NFL HQ table parsing against the current page headers.

PFN redesigned the tables in Nov 2026: the offensive-line table gained a
second "Team" column (a numeric component grade) and the offense/defense
tables swapped per-game and pass/run grades for per-drive scoring stats.
Headers are matched positionally, so any relabel must fail loudly instead
of silently mapping new stats onto old keys.
"""
import importlib.util
from pathlib import Path

import pytest

_spec = importlib.util.spec_from_file_location(
    "pfn_scrape", Path(__file__).resolve().parents[1] / "pfn" / "scrape.py"
)
scrape = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(scrape)

# Current page headers per table, after the leading "#" and "Team" columns
# and before the trailing "Details" button column.
PAGE_HEADERS = {
    "offensive-line": [
        "Grade", "Pass Block", "Run Block", "Players", "Team",
        "Sack%", "Pressure%", "RB Stuff%", "RB EPA/Carry",
    ],
    "offense": [
        "Grade", "Pts/Drive", "Score%", "EPA/Play", "Success%",
        "RZ TD%", "Expl%", "TO%", "SOS",
    ],
    "defense": [
        "Grade", "Pts/Drive", "Score%", "EPA/Play", "Success%",
        "RZ TD%", "Expl%", "Takeaway%", "SOS",
    ],
    "team-overall": ["Grade", "Record", "Offense", "Defense", "Special Teams", "SOS"],
}

EXPECTED_KEYS = {
    "offensive-line": [
        "grade", "pass_block", "run_block", "players", "team_grade",
        "sack_pct", "pressure_pct", "rb_stuff_pct", "rb_epa_per_carry",
    ],
    "offense": [
        "grade", "pts_per_drive", "score_pct", "epa_per_play",
        "success_pct", "rz_td_pct", "expl_pct", "to_pct", "sos",
    ],
    "defense": [
        "grade", "pts_per_drive", "score_pct", "epa_per_play",
        "success_pct", "rz_td_pct", "expl_pct", "takeaway_pct", "sos",
    ],
    "team-overall": ["grade", "record", "offense", "defense", "special_teams", "sos"],
}


def _table_html(slug, headers=None):
    headers = PAGE_HEADERS[slug] if headers is None else headers
    head = "".join(f"<th>{h}</th>" for h in ["#", "Team", *headers, "Details"])
    rows = []
    for rank, (full_name, abbr) in enumerate(scrape.TEAM_ABBR.items(), start=1):
        # Distinct value per column so a positional slip is visible.
        values = "".join(f"<td>{rank}.{i}</td>" for i in range(len(headers)))
        rows.append(
            f'<tr><td>{rank}</td>'
            f'<td><span class="hidden lg:inline">{full_name}</span>{abbr}</td>'
            f"{values}<td></td></tr>"
        )
    return (
        f"<table><thead><tr>{head}</tr></thead>"
        f"<tbody>{''.join(rows)}</tbody></table>"
    )


@pytest.mark.parametrize("slug", sorted(PAGE_HEADERS))
def test_current_headers_map_to_expected_keys(slug):
    table = scrape.parse_table(slug, _table_html(slug))
    assert table["columns"] == EXPECTED_KEYS[slug]
    assert table["page_headers"] == PAGE_HEADERS[slug]
    assert table["column_labels"] == {
        key: label for key, label in zip(EXPECTED_KEYS[slug], PAGE_HEADERS[slug])
    }
    assert len(table["rows"]) == 32
    for row in table["rows"]:
        assert set(row) == {"rank", "team", "team_name", *EXPECTED_KEYS[slug]}


def test_second_team_column_does_not_overwrite_abbreviation():
    table = scrape.parse_table("offensive-line", _table_html("offensive-line"))
    first = table["rows"][0]
    assert first["team"] == "ARI"
    assert first["team_name"] == "Arizona Cardinals"
    # "Team" is the fifth data column; the fixture value is rank.index.
    assert first["team_grade"] == 1.4
    assert {row["team"] for row in table["rows"]} == set(scrape.TEAM_ABBR.values())


def test_relabeled_header_raises():
    headers = ["PPG" if h == "Pts/Drive" else h for h in PAGE_HEADERS["offense"]]
    with pytest.raises(RuntimeError, match="header labels changed"):
        scrape.parse_table("offense", _table_html("offense", headers))


def test_reordered_headers_raise():
    headers = list(PAGE_HEADERS["defense"])
    headers[1], headers[2] = headers[2], headers[1]
    with pytest.raises(RuntimeError, match="header labels changed"):
        scrape.parse_table("defense", _table_html("defense", headers))
