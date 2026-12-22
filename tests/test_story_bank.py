"""Contract for the private story bank (leads/story-bank.md) that generate-application reads.

The bank lives outside the repo, so this skips where it is absent (CI). It checks
structure only: never print or copy story text here, this repo is public.
"""
import re

import pytest

from conftest import REPO

BANK = REPO / "leads" / "story-bank.md"
STATUSES = {"solid", "notes", "confirm"}
FIELDS = ["Facts", "CV bullet", "Source"]

pytestmark = pytest.mark.skipif(not BANK.exists(), reason="no story bank on this machine")


def index_rows():
    rows = re.findall(r"^\| `([a-z0-9-]+)` \|(.+)\|$", BANK.read_text(), re.M)
    return {sid: [c.strip() for c in rest.split("|")] for sid, rest in rows}


def sections():
    parts = re.split(r"^### `([a-z0-9-]+)`.*$", BANK.read_text(), flags=re.M)
    return dict(zip(parts[1::2], parts[2::2]))


def test_index_and_stories_match():
    rows = re.findall(r"^\| `([a-z0-9-]+)` \|", BANK.read_text(), re.M)
    assert rows and len(rows) == len(set(rows)), "empty index or duplicate ids"
    assert set(rows) == set(sections())


def test_every_story_has_a_known_status():
    bad = [sid for sid, cells in index_rows().items() if cells[-1] not in STATUSES]
    assert not bad, f"unknown status: {bad}"


def test_every_story_has_facts_bullet_and_source():
    missing = [(sid, f) for sid, body in sections().items() for f in FIELDS if f"**{f}**" not in body]
    assert not missing


def test_confirm_stories_say_what_not_to_claim():
    confirm = [sid for sid, cells in index_rows().items() if cells[-1] == "confirm"]
    missing = [sid for sid in confirm if "**Do not say**" not in sections()[sid]]
    assert not missing
