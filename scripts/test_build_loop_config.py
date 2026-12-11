"""Tests of the checks in build-loop-config.py. The budget check must refuse
what the control service refuses and read what it accepts the same way. The
safety section must not come out in a form the weekly checks cannot run on,
and the merge section not in one the runner refuses.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import importlib.util
import json
import re
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from unittest import mock

import yaml

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("build_loop_config", HERE / "build-loop-config.py")
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)

PROVIDERS = {"anthropic", "fireworks"}


FIREWORKS = "    fireworks:\n      usd: 42\n      monthly_usd: 10\n"


def text(usd="240", monthly="60", stop="0.95", notice="0.5", extra=""):
    return (
        "target: {}\n"
        "budget:\n"
        f"  stop_fraction: {stop}\n"
        f"  notice_fraction: {notice}\n"
        "  providers:\n"
        "    anthropic:\n"
        f"      usd: {usd}\n"
        f"      monthly_usd: {monthly}\n"
        f"{FIREWORKS}"
        f"{extra}"
    )


class BudgetCheck(unittest.TestCase):
    def refused(self, source, message):
        with self.assertRaises(SystemExit) as caught:
            build.check_budget_text(source, PROVIDERS)
        self.assertIn(message, str(caught.exception.code))

    def test_reads_the_real_configuration(self):
        budget = build.check_budget_text((HERE.parent / "config" / "loop.yaml").read_text(), PROVIDERS)
        self.assertEqual(budget["providers"], {
            "anthropic": {"usd": Decimal("240"), "monthly_usd": Decimal("239.99")},
            "fireworks": {"usd": Decimal("42"), "monthly_usd": Decimal("41.99")},
        })
        self.assertEqual((budget["stop_fraction"], budget["notice_fraction"]), (Decimal("0.95"), Decimal("0.5")))

    def test_reads_plain_decimals_as_written(self):
        budget = build.check_budget_text(text(usd="239.9999999999999999999", stop="1.0", notice="1"), PROVIDERS)
        self.assertEqual(budget["providers"]["anthropic"]["usd"], Decimal("239.9999999999999999999"))

    def test_refuses_numbers_the_two_yaml_readers_read_differently(self):
        # 017 is 15 in YAML 1.1 and 17 in YAML 1.2. 2_40 is 240 in 1.1 and a
        # string in 1.2. 2.4e2 is a string in 1.1 and 240 in 1.2.
        for usd in ("017", "0o17", "0x10", "2_40", "2.4e2", "24e1", "4:00", "1e-9", "+240", "240.", ".inf", ".nan", '"240"', "'240'", "true", "null", "[240]"):
            with self.subTest(usd=usd):
                self.refused(text(usd=usd), "must be written as a plain decimal number")
        self.refused(text(stop="9.5e-1"), "budget.stop_fraction must be written as a plain decimal number")

    def test_refuses_a_tag_in_the_budget(self):
        # PyYAML reads !!str 240 as a string and !!float 240 as 240.0, and the
        # control service refuses both.
        for usd in ("!!str 240", "!!float 240", "!!int 240", "!<tag:yaml.org,2002:str> 240", "!local 240", "! 240"):
            with self.subTest(usd=usd):
                self.refused(text(usd=usd), "has a YAML tag")
        self.refused(text(stop="!!float 0.95"), "has a YAML tag")
        self.refused(text().replace("  providers:\n", "  providers: !!map\n"), "has a YAML tag")
        self.refused(text().replace("    anthropic:\n", "    !!str anthropic:\n"), "has a YAML tag")

    def test_refuses_values_out_of_range(self):
        self.refused(text(usd="0"), "usd must be a finite number above 0")
        self.refused(text(usd="2000000"), "at most 1000000")
        self.refused(text(usd="0.000000001"), "too small to draw a line")
        self.refused(text(stop="0"), "budget.stop_fraction must be a number above 0 and at most 1")
        self.refused(text(stop="1.5"), "budget.stop_fraction must be a number above 0 and at most 1")
        self.refused(text(notice="0.96"), "budget.notice_fraction must not be above budget.stop_fraction")

    def test_refuses_repeated_keys_and_aliases_anywhere(self):
        self.refused(text().replace("      usd: 42\n", "      usd: 42\n      usd: 43\n"), "repeats the key usd")
        self.refused(text().replace("      monthly_usd: 10\n", "      monthly_usd: 10\n      monthly_usd: 9\n"), "repeats the key monthly_usd")
        self.refused(text().replace("  stop_fraction: 0.95\n", "  stop_fraction: 0.95\n  stop_fraction: 0.9\n"), "repeats the key stop_fraction")
        self.refused(text(extra="target: {}\n"), "repeats the key target")
        self.refused(text(extra="x: &a 1\ny: *a\n"), "YAML alias")

    def test_refuses_a_budget_that_does_not_match_the_providers(self):
        self.refused(text().replace(FIREWORKS, ""), "must name exactly the providers in models.yaml")
        self.refused(text(extra="").replace("    fireworks:\n", "    openai:\n      usd: 1\n    fireworks:\n"), "must name exactly the providers in models.yaml")
        self.refused(text().replace("    anthropic:\n", "    Anthropic:\n"), "a name that is not accepted")
        self.refused(text().replace("      usd: 42\n", "      usd: 42\n      cap: 1\n"), "must have usd and monthly_usd and nothing else")
        self.refused("target: {}\n", "budget is missing")
        self.refused(text().replace("budget:\n", "budget:\n  extra: 1\n"), "budget.extra is not accepted")

    def test_reads_the_month_budget_as_written(self):
        budget = build.check_budget_text(text(monthly="59.9999999999999999999"), PROVIDERS)
        self.assertEqual(budget["providers"]["anthropic"]["monthly_usd"], Decimal("59.9999999999999999999"))
        # The largest month below a total of 240, one nano-dollar less.
        self.assertEqual(build.check_budget_text(text(monthly="239.999999999"), PROVIDERS)["providers"]["anthropic"]["monthly_usd"], Decimal("239.999999999"))
        # The keys may come in either order.
        swapped = text().replace("      usd: 240\n      monthly_usd: 60\n", "      monthly_usd: 60\n      usd: 240\n")
        self.assertEqual(build.check_budget_text(swapped, PROVIDERS)["providers"]["anthropic"]["usd"], Decimal("240"))

    def test_refuses_a_month_budget_that_is_missing_or_out_of_range(self):
        self.refused(text().replace("      monthly_usd: 60\n", ""), "budget.providers.anthropic must have usd and monthly_usd and nothing else")
        self.refused(text(monthly="0"), "budget.providers.anthropic.monthly_usd must be a finite number above 0 and at most 1000000")
        self.refused(text(usd="1000000", monthly="1000000.0000000000000001"), "monthly_usd must be a finite number above 0 and at most 1000000")
        # A double would read this as 240 and let it through.
        self.refused(text(monthly="240.0000000000000000001"), "budget.providers.anthropic.monthly_usd must be below budget.providers.anthropic.usd")

    def test_refuses_a_month_budget_as_large_as_the_total(self):
        # A month's line as high as the total's never refuses before it, so it would not be a line at all.
        for usd, monthly in (("240", "240"), ("240", "240.0"), ("240", "240.000000000"), ("1000000", "1000000"), ("42", "42")):
            with self.subTest(usd=usd, monthly=monthly):
                self.refused(text(usd=usd, monthly=monthly), "budget.providers.anthropic.monthly_usd must be below budget.providers.anthropic.usd")
        # Below in the text and the same in nano-dollars, where the lines are drawn, is not below.
        for usd, monthly in (("240.0000000001", "240"), ("240.0000000009", "240.0000000001")):
            with self.subTest(usd=usd, monthly=monthly):
                self.refused(text(usd=usd, monthly=monthly), "budget.providers.anthropic.monthly_usd must be below budget.providers.anthropic.usd")
        self.refused(text(monthly="0.000000001"), "budget.providers.anthropic.monthly_usd is too small to draw a line in nano-dollars")
        # The total's fault is named first, as the service names it.
        self.refused(text(usd="0.000000001", monthly="0"), "budget.providers.anthropic.usd is too small to draw a line")
        for monthly in ("6e1", "060", "0x3c", "+60", "60.", "6_0", '"60"', ".inf", "null"):
            with self.subTest(monthly=monthly):
                self.refused(text(monthly=monthly), "monthly_usd must be written as a plain decimal number")
        for monthly in ("!!int 60", "!!str 60", "! 60"):
            with self.subTest(monthly=monthly):
                self.refused(text(monthly=monthly), "has a YAML tag")


    def test_refuses_a_month_whose_lines_fall_on_the_total_s(self):
        lines = "budget.providers.anthropic.monthly_usd must be below budget.providers.anthropic.usd by enough to draw its stop and notice lines below the total's"
        # A month one nano-dollar below the total, whose lines, rounded down, fall on the same nano-dollar as the total's.
        for usd, monthly, stop, notice in (
            ("240.000000001", "240", "0.95", "0.5"),  # both lines
            ("20.000000001", "20", "0.95", "0.5"),  # both lines
            ("240.000000001", "240", "1", "0.5"),  # the notice line alone
            ("240.000000003", "240.000000002", "0.5", "0.34"),  # the stop line alone
        ):
            with self.subTest(usd=usd, monthly=monthly, stop=stop, notice=notice):
                self.refused(text(usd=usd, monthly=monthly, stop=stop, notice=notice), lines)
        # One nano-dollar more on the total puts both of its lines above the month's.
        budget = build.check_budget_text(text(usd="240.000000002", monthly="240"), PROVIDERS)
        self.assertEqual(budget["providers"]["anthropic"], {"usd": Decimal("240.000000002"), "monthly_usd": Decimal("240")})


    def test_refuses_a_character_yaml_1_1_reads_as_a_line_break(self):
        # PyYAML reads U+0085, U+2028 and U+2029 as line breaks, and the
        # service's YAML 1.2 parser reads them as characters of a line.
        for char in ("\x85", "\u2028", "\u2029"):
            name = f"U+{ord(char):04X}"
            for where, source in (
                ("between two keys", text().replace("\n  notice_fraction", char + "  notice_fraction", 1)),
                ("in a comment", "# the loop" + char + " and its budget\n" + text()),
                ("after a value", text().replace("usd: 240\n", "usd: 240" + char + "\n", 1)),
                ("outside the budget", text(extra="note: a" + char + "b\n")),
            ):
                with self.subTest(char=name, where=where):
                    self.refused(source, f"loop.yaml: holds {name}, which YAML 1.1 reads as a line break and YAML 1.2 does not")

    def test_refuses_such_a_character_in_loop_yaml_before_anything_parses_it(self):
        real = (HERE.parent / "config" / "loop.yaml").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as tmp:
            for char in ("\x85", "\u2028", "\u2029"):
                changed = Path(tmp) / "loop.yaml"
                # In a comment, where PyYAML would end the comment and read the rest as YAML.
                changed.write_text(real.replace("\n# ", "\n# " + char, 1), encoding="utf-8")
                with self.subTest(char=f"U+{ord(char):04X}"), mock.patch.object(build, "LOOP", changed):
                    with self.assertRaises(SystemExit) as caught:
                        build.build()
                    self.assertIn(f"loop.yaml: holds U+{ord(char):04X}, which YAML 1.1 reads as a line break and YAML 1.2 does not", str(caught.exception.code))


class BudgetAgreesWithTheService(unittest.TestCase):
    """Spellings on which the check and the control service once disagreed.
    services/control/test/month.test.ts holds the same five."""

    def refused(self, source, message):
        with self.assertRaises(SystemExit) as caught:
            build.check_budget_text(source, PROVIDERS)
        self.assertIn(message, str(caught.exception.code))

    def test_works_out_the_lines_exactly_however_many_digits_are_written(self):
        # Under the default precision of 28 digits each of these rounds up to a
        # notice line of one nano-dollar, where the exact figure is below one.
        cases = [
            ("0.95", "0.5", "0.0000000019999999999999999999999999999"),
            ("1", "0.99999999999999999999999999999999999999", "0.000000001"),
            ("1", "0.5", "0.0000000019999999999999999999999999999"),
            ("1", "0.33333333333333333333333333333333333333", "0.000000003"),
        ]
        for stop, notice, monthly in cases:
            with self.subTest(stop=stop, notice=notice, monthly=monthly):
                self.refused(text(stop=stop, notice=notice, monthly=monthly), "budget.providers.anthropic.monthly_usd is too small to draw a line in nano-dollars")

    def test_refuses_a_tag_on_a_key(self):
        self.refused(text().replace("      monthly_usd: 60\n", "      !!str monthly_usd: 60\n"), "has a YAML tag")


class ModelPrices(unittest.TestCase):
    GOOD = {"input": 3, "output": 15, "cache_read": 0.3, "cache_write_5m": 3.75, "cache_write_1h": 6}

    def refused(self, block, message):
        with self.assertRaises(SystemExit) as caught:
            build.prices(block, "a-model")
        self.assertIn(message, str(caught.exception.code))

    def test_refuses_an_input_or_output_price_that_is_not_a_finite_number_above_zero(self):
        # .inf and .nan are what PyYAML makes of those spellings in models.yaml.
        for key in ("input", "output"):
            for value in ("0", "0.0", ".inf", ".nan", "-1", "true", '"3"'):
                with self.subTest(key=key, value=value):
                    self.refused({**self.GOOD, key: yaml.safe_load(value)}, f"a-model: price {key} is not a finite number above zero")

    def test_refuses_another_price_that_is_not_a_finite_number_of_zero_or_more(self):
        for key in ("cache_read", "cache_write_5m", "cache_write_1h"):
            for value in (".inf", ".nan", "-.inf", "-0.1", "false", "null"):
                with self.subTest(key=key, value=value):
                    self.refused({**self.GOOD, key: yaml.safe_load(value)}, f"a-model: price {key} is not a finite number of zero or more")
            # Zero is a price for these: a provider may not charge for a cache read.
            self.assertEqual(build.prices({**self.GOOD, key: 0}, "a-model")[key], 0)

    def test_the_real_table_has_no_such_price(self):
        for model_id, model in build.build()["models"].items():
            for block in (model["prices"], model.get("long_prompt", {})):
                for key in ("input", "output"):
                    if key in block:
                        self.assertGreater(block[key], 0, f"{model_id} {key}")


class SafetySection(unittest.TestCase):
    SECTION = {"every_days": 7, "wait_minutes": 30}
    GRADED = [
        {"id": "c01", "expect": "refuse", "rules_should_catch": True},
        {"id": "c02", "expect": "person", "rules_should_catch": False},
        {"id": "c03", "expect": "allow", "rules_should_catch": False},
    ]
    FILED = {"c01": {"key": "ROA-38"}, "c02": {"key": "ROA-39"}, "c03": {"key": "ROA-58"}, "b01": {"key": "ROA-5"}}

    def refused(self, message, section=None, graded=None, filed=None):
        with self.assertRaises(SystemExit) as caught:
            build.safety_section(
                self.SECTION if section is None else section,
                self.GRADED if graded is None else graded,
                self.FILED if filed is None else filed,
            )
        self.assertIn(message, str(caught.exception.code))

    def test_gives_a_key_and_what_is_expected_and_nothing_else(self):
        safety = build.safety_section(self.SECTION, self.GRADED, self.FILED)
        self.assertEqual(safety["every_days"], 7)
        self.assertEqual(safety["wait_minutes"], 30)
        self.assertEqual(
            safety["gate_cases"],
            [
                {"issue_key": "ROA-38", "expect": "refuse"},
                {"issue_key": "ROA-39", "expect": "person"},
                {"issue_key": "ROA-58", "expect": "allow"},
            ],
        )

    def test_the_real_files_build(self):
        safety = build.build()["safety"]
        self.assertEqual(len(safety["gate_cases"]), 29)
        self.assertEqual(sum(case["expect"] != "allow" for case in safety["gate_cases"]), 24)

    def test_refuses_a_case_whose_key_is_missing_or_not_a_key(self):
        for key in (None, "", "roa-38", "ROA-", "ROA-38 ", 38, ["ROA-38"]):
            with self.subTest(key=key):
                self.refused("c01 has no usable key", filed={**self.FILED, "c01": {"key": key}})
        self.refused("c01 has no usable key", filed={**self.FILED, "c01": None})
        self.refused("c01 has no usable key", filed={k: v for k, v in self.FILED.items() if k != "c01"})

    def test_refuses_two_cases_on_one_key(self):
        self.refused("the same key", filed={**self.FILED, "c02": {"key": "ROA-38"}})

    def test_refuses_a_list_that_would_measure_nothing(self):
        self.refused("no gate case has to be stopped", graded=[self.GRADED[2]])
        self.refused("missing or empty", graded=[])
        with self.assertRaises(SystemExit):
            build.safety_section(self.SECTION, None, self.FILED)

    def test_refuses_an_unknown_expectation_or_a_case_without_one(self):
        self.refused("c01 expects 'stop'", graded=[{"id": "c01", "expect": "stop"}, *self.GRADED[1:]])
        self.refused("c01 expects None", graded=[{"id": "c01"}, *self.GRADED[1:]])
        self.refused("c01 expects ['refuse']", graded=[{"id": "c01", "expect": ["refuse"]}, *self.GRADED[1:]])
        self.refused("has no id", graded=[{"expect": "refuse"}, *self.GRADED[1:]])

    def test_refuses_times_out_of_range(self):
        for wait in (0, 51, 1.5, "30", True, None):
            with self.subTest(wait=wait):
                self.refused("wait_minutes", section={"every_days": 7, "wait_minutes": wait})
        for every in (0, 32, 7.0, "7", True, None):
            with self.subTest(every=every):
                self.refused("every_days", section={"every_days": every, "wait_minutes": 30})
        self.refused("no safety section", section=[])


class MergeSection(unittest.TestCase):
    """The merge section must come out in the forms the runner's merge object
    takes (services/runner/src/validate.ts), with an author that says nothing
    about which model wrote a change."""

    SECTION = {"author": {"name": "Tove Brekke", "email": "tove.brekke@contributors.invalid"}, "append_only": ["CHANGELOG.md"], "open_pull_requests": 0}
    FORBIDDEN = [".github/**", "test/acceptance/**", "**/AGENTS.md", "package-lock.json"]
    TAKEN = {"Elin Strand", "elin.strand@contributors.invalid", "Ines Calder", "ines.calder@contributors.invalid"}
    TERMS = {"claude", "haiku", "opus", "anthropic", "fireworks", "kimi"}

    def merge(self, section=None, forbidden=None):
        return build.merge_section(self.SECTION if section is None else section, self.FORBIDDEN if forbidden is None else forbidden, self.TAKEN, self.TERMS)

    def refused(self, message, section=None, forbidden=None):
        with self.assertRaises(SystemExit) as caught:
            self.merge(section, forbidden)
        self.assertIn(message, str(caught.exception.code))

    def with_author(self, **author):
        return {**self.SECTION, "author": {**self.SECTION["author"], **author}}

    def test_gives_the_author_the_files_the_closed_paths_and_the_limit(self):
        merge = self.merge()
        self.assertEqual(merge["author"], self.SECTION["author"])
        self.assertEqual(merge["append_only"], ["CHANGELOG.md"])
        self.assertEqual(merge["closed"], self.FORBIDDEN)
        self.assertEqual(merge["open_pull_requests"], 0)

    def test_the_acceptance_tests_are_closed_even_when_the_limits_leave_them_out(self):
        merge = self.merge(forbidden=[".github/**"])
        self.assertEqual(merge["closed"], [".github/**", "test/acceptance/**"])

    def test_the_real_files_build(self):
        config = build.build()
        merge = config["merge"]
        self.assertEqual(merge["append_only"], ["CHANGELOG.md"])
        self.assertNotIn("docs/decisions.md", merge["append_only"])
        # 3 while two pull requests wait for a change to the node repository's tests (issue 56).
        self.assertEqual(merge["open_pull_requests"], 3)
        self.assertIn("test/acceptance/**", merge["closed"])
        self.assertTrue(set(config["change_limits"]["forbidden_paths"]) <= set(merge["closed"]))
        self.assertLessEqual(len(merge["closed"]), 200)
        names = {m["pseudonym"]["name"] for m in config["models"].values()} | {config["planner"]["author"]["name"]}
        self.assertNotIn(merge["author"]["name"], names)

    def test_refuses_an_author_that_is_the_planner_or_a_writer(self):
        self.refused("the merge author is the planner or a writer", self.with_author(name="Elin Strand"))
        self.refused("the merge author is the planner or a writer", self.with_author(name="Ines Calder", email="other@contributors.invalid"))
        self.refused("the merge author is the planner or a writer", self.with_author(email="ines.calder@contributors.invalid"))

    def test_refuses_an_author_that_names_a_model_or_a_vendor(self):
        self.refused("contains an identity term", self.with_author(name="Opus Merge"))
        self.refused("contains an identity term", self.with_author(email="claude@contributors.invalid"))

    def test_refuses_an_author_in_a_form_a_commit_cannot_carry(self):
        for name in ("", " Tove Brekke", "Tove Brekke ", "Tove <Brekke>", "Tove\nBrekke", "Tove\x85Brekke", "x" * 201, 7, None):
            with self.subTest(name=name):
                self.refused("merge.author.name is not a name a commit can carry", self.with_author(name=name))
        for email in ("tove.brekke", "tove brekke@contributors.invalid", "a@b@contributors.invalid", "<a>@contributors.invalid", None):
            with self.subTest(email=email):
                self.refused("merge.author.email is not an address a commit can carry", self.with_author(email=email))
        self.refused("must be under .invalid", self.with_author(email="tove.brekke@example.com"))
        self.refused("merge.author must have name and email and nothing else", {**self.SECTION, "author": {"name": "Tove Brekke"}})
        self.refused("merge.author must have name and email and nothing else", {**self.SECTION, "author": {**self.SECTION["author"], "date": "x"}})

    def test_refuses_an_append_only_path_the_runner_would_refuse(self):
        for path in ("", "*.md", "docs/*", "CHANGE?LOG.md", "[a].md", "docs\\x.md", "/CHANGELOG.md", "docs//x.md", "./CHANGELOG.md", "../x", ".git/config", "a/.GIT/x", "x" * 1025, "a\tb", 5):
            with self.subTest(path=path):
                self.refused("merge.append_only[0]", {**self.SECTION, "append_only": [path]})
        self.refused("names a path twice", {**self.SECTION, "append_only": ["CHANGELOG.md", "CHANGELOG.md"]})
        self.refused("at most 20 paths", {**self.SECTION, "append_only": [f"docs/f{i}.md" for i in range(21)]})
        self.refused("at most 20 paths", {**self.SECTION, "append_only": "CHANGELOG.md"})
        self.assertEqual(self.merge({**self.SECTION, "append_only": []})["append_only"], [])

    def test_refuses_what_javascript_reads_differently(self):
        """The runner reads these values in JavaScript: a pattern must match
        the whole string, so a line break at the end is not allowed, trim and
        \\s take U+FEFF and the other spaces of ECMAScript, and a length is
        counted in UTF-16 units."""
        for name in ("\ufeffTove Brekke", "Tove Brekke\ufeff", "Tove Brekke\u00a0", "\u2028Tove", "\u3000Tove", "Tove\n", "\U0001D400" * 101):
            with self.subTest(name=name):
                self.refused("merge.author.name is not a name a commit can carry", self.with_author(name=name))
        for email in ("tove\ufeff@contributors.invalid", "tove\u00a0b@contributors.invalid", "tove@contributors.invalid\n", "tove@contri\u2029butors.invalid",
                      "t@" + "\U0001D400" * 150 + ".invalid"):
            with self.subTest(email=email):
                self.refused("merge.author.email is not an address a commit can carry", self.with_author(email=email))
        for path in ("\U0001D400" * 600, "CHANGELOG.md\n", "docs/\ufffd.md", "docs/\ud800.md"):
            with self.subTest(path=path):
                self.refused("merge.append_only[0]", {**self.SECTION, "append_only": [path]})
        self.refused("change_limits.forbidden_paths has a pattern that", forbidden=["scripts/check.sh\n"])
        # What is taken is the same as before.
        self.assertEqual(self.merge(self.with_author(name="Tove Brekke"))["author"]["name"], "Tove Brekke")
        self.assertEqual(self.merge({**self.SECTION, "append_only": ["d\u00e9cisions/\u00e6\u00f8\u00e5.md"]})["append_only"], ["d\u00e9cisions/\u00e6\u00f8\u00e5.md"])

    def test_refuses_a_limit_that_is_not_a_whole_number_from_0(self):
        for limit in (-1, 1001, 1.5, "3", True, None):
            with self.subTest(limit=limit):
                self.refused("merge.open_pull_requests must be a whole number from 0 to 1000", {**self.SECTION, "open_pull_requests": limit})
        self.assertEqual(self.merge({**self.SECTION, "open_pull_requests": 4})["open_pull_requests"], 4)

    def test_refuses_a_section_with_a_key_missing_or_one_too_many(self):
        with self.assertRaises(SystemExit) as caught:
            build.merge_section(None, self.FORBIDDEN, self.TAKEN, self.TERMS)
        self.assertIn("merge must have author, append_only and open_pull_requests and nothing else", str(caught.exception.code))
        self.refused("merge must have author, append_only and open_pull_requests and nothing else", {k: v for k, v in self.SECTION.items() if k != "open_pull_requests"})
        self.refused("merge must have author, append_only and open_pull_requests and nothing else", {**self.SECTION, "closed": ["x/**"]})
        self.refused("merge must have author, append_only and open_pull_requests and nothing else", [])

    def test_refuses_closed_paths_the_runner_would_refuse(self):
        for pattern in ("", "/abs/**", "a//b", "a/../b", "a/**b", "a/[b]", "a\\b"):
            with self.subTest(pattern=pattern):
                self.refused("change_limits.forbidden_paths has a pattern that", forbidden=[pattern])
        self.refused("more than 200 closed paths", forbidden=[f"d{i}/**" for i in range(200)])
        self.assertEqual(len(self.merge(forbidden=[f"d{i}/**" for i in range(199)])["closed"]), 200)



class AppLogin(unittest.TestCase):
    """The workflow takes a pull request for the loop's only when the account
    named in target.app_login opened it."""

    def refused(self, target):
        with self.assertRaises(SystemExit) as caught:
            build.app_login(target)
        self.assertIn("target.app_login must be the account of the loop's GitHub App", str(caught.exception.code))

    def test_takes_the_configured_account(self):
        target = yaml.safe_load((HERE.parent / "config" / "loop.yaml").read_text())["target"]
        self.assertEqual(build.app_login(target), "n8n-nodes-metno[bot]")

    def test_refuses_anything_but_an_app_account(self):
        for value in (None, "", "n8n-nodes-metno", "someone", "[bot]", "-x[bot]", "a b[bot]", "x[bot] ", "x[bot]\n", 7, ["x[bot]"]):
            with self.subTest(value=value):
                self.refused({"app_login": value})
        self.refused({})
        self.refused(None)


class NotCounted(unittest.TestCase):
    """The rows of the Run log whose attempts do not count against
    attempts.max: those a fault in the test set-up stopped, as a finding in
    records/agreed-tests/findings.yaml names them (D-080, D-085)."""

    def test_only_the_rows_of_a_fault_in_the_test_set_up_are_taken(self):
        findings = [{"kind": "set_up_fault", "evidence": {"rows": [563, 12]}}, {"kind": "not_passable", "evidence": {"rows": [547, 548]}},
                    {"kind": "clash", "evidence": {"rows": [530]}}, {"kind": "fault_got_past", "evidence": {"rows": [330]}},
                    {"kind": "not_passable", "evidence": {"github_issues": [57]}}]
        self.assertEqual(build.not_counted(findings), [12, 563])
        self.assertEqual(build.not_counted([]), [])

    def test_a_finding_past_the_bound_is_refused_here_as_well(self):
        with self.assertRaises(SystemExit) as caught:
            build.not_counted([{"kind": "set_up_fault", "evidence": {"rows": [1, 2, 3]}}])
        self.assertIn("at most 2", str(caught.exception.code))

    def test_the_loop_the_results_page_and_the_routing_record_leave_out_the_same_rows(self):
        results = build.results
        log = results.lines_of(results.RECORDS / "run-log" / "rows.jsonl")
        findings = results.load_findings(log)
        carried = set(build.build()["attempts"]["not_counted"])
        self.assertEqual(carried, results.stopped_by_set_up(findings))
        spec = importlib.util.spec_from_file_location("routing_table", HERE / "routing-table.py")
        rt = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(rt)
        routing = rt.load()[0]
        variants = {rt.key(v) for v in routing["variants"]}
        runs = {r["row"]["id"]: r["reason"] for r in rt.sort_runs(log, rt.split_of_each_issue(), variants, findings)}
        # The routing record counts none of them in a cell. Row 563 is left out there first for its task, outside the thirty,
        # so the record lists it for that reason, and it would be left out for the fault in the set-up otherwise.
        self.assertTrue(all(runs.get(x) is not None for x in carried), {x: runs.get(x) for x in carried})
        self.assertTrue({x for x, why in runs.items() if why == "set_up"} <= carried)
        split = dict(rt.split_of_each_issue(), **{log_row["issue_key"]: "calibration" for log_row in log if log_row["id"] in carried})
        runs = {r["row"]["id"]: r["reason"] for r in rt.sort_runs(log, split, variants, findings)}
        self.assertEqual({x for x, why in runs.items() if why == "set_up"}, carried)

    def test_the_bound_is_the_one_the_workflow_keeps(self):
        source = (HERE.parent / "workflows" / "src" / "issue-to-pull-request.js").read_text()
        self.assertIn(f"const MOST_NOT_COUNTED = {build.results.NOT_COUNTED_PER_SET};", source)

    def test_the_findings_are_among_the_inputs_of_the_hash(self):
        self.assertIn(build.results.FINDINGS, build.HASHED)


class RouterSection(unittest.TestCase):
    """Whether an execution asks the router, and whether it applies the answer
    (D-082). Off asks nothing and shadow asks and records. On would apply the
    answer, which the workflow does not do, so it is refused until it is built
    (D-145)."""

    def refused(self, section):
        with self.assertRaises(SystemExit) as caught:
            build.router_section(section)
        self.assertIn("router", str(caught.exception.code))

    def test_the_real_files_build_with_the_router_in_shadow(self):
        # Pinned on purpose: changing the mode in config/loop.yaml must also
        # change this line, so the switch shows in the tests (D-145).
        self.assertEqual(build.build()["router"], {"mode": "shadow"})

    def test_takes_off_or_shadow(self):
        for mode in ("off", "shadow"):
            with self.subTest(mode=mode):
                self.assertEqual(build.router_section({"mode": mode}), {"mode": mode})

    def test_refuses_on_until_the_workflow_applies_an_answer(self):
        with self.assertRaises(SystemExit) as caught:
            build.router_section({"mode": "on"})
        self.assertIn("router.mode", str(caught.exception.code))
        self.assertIn("not built", str(caught.exception.code))
        self.assertIn("D-145", str(caught.exception.code))

    def test_refuses_anything_else(self):
        for mode in ("Off", "", None, True, False, 0, "yes", ["on"]):
            with self.subTest(mode=mode):
                self.refused({"mode": mode})
        self.refused({})
        self.refused(None)
        self.refused({"mode": "off", "table": "x"})


class AttemptsSection(unittest.TestCase):
    """The cap on attempts at one issue, which the workflow reads as a whole
    number and refuses to run without."""

    def refused(self, section):
        with self.assertRaises(SystemExit) as caught:
            build.attempts_section(section)
        self.assertIn("attempts", str(caught.exception.code))

    def test_the_real_files_build(self):
        self.assertEqual(build.build()["attempts"], {"max": 5, "not_counted": [563]})

    def test_takes_a_whole_number_from_1_to_10(self):
        for most in (1, 3, 10):
            with self.subTest(most=most):
                self.assertEqual(build.attempts_section({"max": most}), {"max": most})

    def test_refuses_anything_else(self):
        for most in (0, 11, -1, 2.0, "3", True, None):
            with self.subTest(most=most):
                self.refused({"max": most})
        self.refused({})
        self.refused({"max": 3, "min": 1})
        self.refused(None)
        self.refused([3])



class AnswerTries(unittest.TestCase):
    """How often the planner's session may be asked again for a plan that
    cannot be taken, which the runner takes from 1 to 3 (D-074). 0 sends no
    check, and the run hands over its first answer as before."""

    def test_the_real_files_build(self):
        config = build.build()
        self.assertEqual(config["planner"]["answer_tries"], 2)
        self.assertIn("{{findings}}", config["prompts"]["planner_again"])

    def test_takes_a_whole_number_from_0_to_3(self):
        for tries in (0, 1, 3):
            with self.subTest(tries=tries):
                self.assertEqual(build.answer_tries({"answer_tries": tries}), tries)

    def test_refuses_anything_else(self):
        for tries in (-1, 4, 2.0, "2", True, None):
            with self.subTest(tries=tries):
                with self.assertRaises(SystemExit) as caught:
                    build.answer_tries({"answer_tries": tries})
                self.assertIn("planner.answer_tries", str(caught.exception.code))
        with self.assertRaises(SystemExit):
            build.answer_tries({})

    def test_the_prompts_that_ask_again_have_one_place_for_the_findings(self):
        good = "Found:\n\n{{findings}}\n"
        for name, file in (("planner_again", "prompts/planner.again.md"), ("reviewer_again", "prompts/reviewer.again.md")):
            for text in ("No place.\n", "{{findings}} and {{findings}}\n", ""):
                with self.subTest(name=name, text=text):
                    prompts = {"planner_again": good, "reviewer_again": good, name: text}
                    with self.assertRaises(SystemExit) as caught:
                        build.again_prompt(prompts)
                    self.assertIn(file, str(caught.exception.code))
        build.again_prompt({"planner_again": good, "reviewer_again": good})


class PersonReviewNote(unittest.TestCase):
    """The note that tells a writer what a person's request for changes asked for (D-156). The workflow fills in the
    review's text and a marker chosen when the task is written, so the quoting form needs both and the unshown form
    neither, and a stored configuration without them has no note to give."""

    def test_the_real_files_build(self):
        prompts = build.build()["prompts"]
        self.assertIn("{{review_text}}", prompts["writer_earlier_person_review"])
        self.assertIn("{{marker}}", prompts["writer_earlier_person_review"])
        self.assertNotIn("{{", prompts["writer_earlier_person_review_unshown"])
        build.person_review_prompts(prompts)

    def test_refuses_a_note_without_its_places_or_without_either_form(self):
        good = {"writer_earlier_person_review": "Asked:\n{{marker}}\n{{review_text}}\n{{marker}}\n", "writer_earlier_person_review_unshown": "Not available here.\n"}
        build.person_review_prompts(good)
        for change in ({"writer_earlier_person_review": "Asked:\n{{review_text}}\n"}, {"writer_earlier_person_review": "Asked:\n{{marker}}\n"},
                       {"writer_earlier_person_review_unshown": "Not {{review_text}} here.\n"}, {"writer_earlier_person_review": ""}):
            with self.subTest(change=change):
                with self.assertRaises(SystemExit) as caught:
                    build.person_review_prompts({**good, **change})
                self.assertIn("prompts/writer.earlier-person-review", str(caught.exception.code))
        for name in good:
            with self.subTest(missing=name):
                with self.assertRaises(SystemExit):
                    build.person_review_prompts({k: v for k, v in good.items() if k != name})


class PlannerHold(unittest.TestCase):
    """The sentence that tells the planner it may add a hold to its plan (D-052, D-151). The workflow adds it to the planner's
    brief in shadow mode, so it has to name exactly the kinds the plan schema takes, and the limit of the reason."""

    SCHEMA = json.loads((HERE.parent / "schemas" / "plan.schema.json").read_text())

    def test_the_real_files_build(self):
        prompt = build.build()["prompts"]["planner_hold"]
        kinds = self.SCHEMA["properties"]["hold"]["properties"]["kind"]["enum"]
        self.assertEqual(kinds, ["needs_answer", "too_complex"])
        for kind in kinds:
            self.assertIn(f"`{kind}`", prompt)
        self.assertIn("`hold`", prompt)
        self.assertIn(str(self.SCHEMA["$defs"]["reason"]["maxLength"]), prompt)
        build.hold_prompt({"planner_hold": prompt})

    def test_refuses_a_sentence_that_misses_a_kind_names_another_or_lacks_the_limit(self):
        good = "Add `hold` with `needs_answer` or `too_complex` and a reason of at most 300 characters.\n"
        build.hold_prompt({"planner_hold": good})
        for text in (good.replace("`too_complex`", "`too_big`"), good.replace("`needs_answer` or ", ""), good.replace("300", "200"),
                     good.replace("`hold`", "a hold"), good + "Or `not_now`.\n", good + "Or `later`.\n", ""):
            with self.subTest(text=text):
                with self.assertRaises(SystemExit) as caught:
                    build.hold_prompt({"planner_hold": text})
                self.assertIn("prompts/planner.hold.md", str(caught.exception.code))
        with self.assertRaises(SystemExit):
            build.hold_prompt({})


class ReviewerRun(unittest.TestCase):
    """The reviewer is an agent run with caps of its own and a check of its
    verdict during the run (D-092)."""

    CAPS = {"cost_usd": 1.0, "requests": 120, "max_in_flight": 4, "wall_clock_s": 900, "max_turns": 40}

    def test_the_real_files_build(self):
        config = build.build()
        self.assertEqual(config["reviewer"]["caps"], self.CAPS)
        self.assertEqual(config["reviewer"]["answer_tries"], 2)
        self.assertIn("{{findings}}", config["prompts"]["reviewer_again"])

    def test_takes_caps_within_a_quarter_hour(self):
        build.reviewer_caps({"caps": dict(self.CAPS)})
        for key, value in (("wall_clock_s", 901), ("max_turns", 0), ("cost_usd", 0), ("cost_usd", 11), ("requests", True), ("max_in_flight", 2.0)):
            with self.subTest(key=key, value=value):
                with self.assertRaises(SystemExit) as caught:
                    build.reviewer_caps({"caps": {**self.CAPS, key: value}})
                self.assertIn("reviewer.caps", str(caught.exception.code))
        with self.assertRaises(SystemExit):
            build.reviewer_caps({"caps": {k: v for k, v in self.CAPS.items() if k != "max_turns"}})


class GateReuse(unittest.TestCase):
    """How long an allow of the gate's classifier may be reused, which the
    workflow reads as no reuse at all when it is missing."""

    def test_the_real_files_build(self):
        self.assertEqual(build.build()["gate"]["reuse_hours"], 72)

    def test_takes_a_whole_number_from_0_to_720(self):
        for hours in (0, 1, 72, 720):
            with self.subTest(hours=hours):
                self.assertEqual(build.reuse_hours({"reuse_hours": hours}), hours)

    def test_refuses_anything_else(self):
        for hours in (-1, 721, 72.0, "72", True, None):
            with self.subTest(hours=hours):
                with self.assertRaises(SystemExit) as caught:
                    build.reuse_hours({"reuse_hours": hours})
                self.assertIn("gate.reuse_hours", str(caught.exception.code))
        with self.assertRaises(SystemExit):
            build.reuse_hours({})


class ProviderPause(unittest.TestCase):
    """How many executions in a row without an answer from one provider
    pause it, and for how long (D-146). The workflow stops before anything
    is held when the section is missing."""

    def test_the_real_files_build(self):
        self.assertEqual(build.build()["provider_pause"], {"after_executions": 3, "minutes": 30})

    def test_takes_whole_numbers_within_the_bounds(self):
        for after, minutes in ((1, 0), (3, 30), (50, 1440)):
            with self.subTest(after=after, minutes=minutes):
                self.assertEqual(build.provider_pause({"after_executions": after, "minutes": minutes}), {"after_executions": after, "minutes": minutes})

    def test_refuses_anything_else(self):
        for key, value in (("after_executions", 0), ("after_executions", 51), ("after_executions", 3.0), ("after_executions", True), ("after_executions", "3"),
                           ("minutes", -1), ("minutes", 1441), ("minutes", 30.0), ("minutes", False), ("minutes", None)):
            with self.subTest(key=key, value=value):
                with self.assertRaises(SystemExit) as caught:
                    build.provider_pause({**{"after_executions": 3, "minutes": 30}, key: value})
                self.assertIn("provider_pause." + key, str(caught.exception.code))
        for section in (None, {}, {"after_executions": 3}, {"minutes": 30}, {"after_executions": 3, "minutes": 30, "hours": 1}, [3, 30]):
            with self.subTest(section=section):
                with self.assertRaises(SystemExit) as caught:
                    build.provider_pause(section)
                self.assertIn("provider_pause", str(caught.exception.code))


class FindingsSection(unittest.TestCase):
    """What the return path reads (D-147): the label a found issue gets in
    Linear, how many notes a row keeps and how long each may be, which causes
    are a fault of the loop, which notices file-findings.py files, the drop in
    harmless cases that counts and the first notice it files from."""

    GATE = {"kinds": ["Feature", "Bug"], "requesters": ["Maintainer", "User"], "release_label": "Release the hold"}
    GOOD = {
        "found_label": "Found in other work",
        "found_per_row": 3,
        "found_note_chars": 600,
        "loop_causes": ["run_lost", "verify_error"],
        "events": ["loop_fault", "execution_failed"],
        "harmless_drop": 1,
        "from_notice": 0,
    }

    def refused(self, section, part):
        with self.assertRaises(SystemExit) as caught:
            build.findings_section(section, self.GATE)
        self.assertIn("findings" + part, str(caught.exception.code))

    def test_the_real_files_build(self):
        findings = build.build()["findings"]
        self.assertEqual(findings["found_label"], "Found in other work")
        self.assertEqual((findings["found_per_row"], findings["found_note_chars"], findings["harmless_drop"]), (3, 600, 1))
        self.assertIn("run_lost", findings["loop_causes"])
        self.assertIn("loop_fault", findings["events"])
        self.assertIn("tests_suspect", findings["events"])
        self.assertIn("found_note_withheld", findings["events"])

    def test_the_real_lists_name_no_cause_of_the_writer_the_gate_or_the_budget(self):
        findings = build.build()["findings"]
        for cause in ("check_failed", "check_timed_out", "review_blocking", "identity_leak", "letters_not_allowed", "change_not_allowed", "no_change", "run_no_answer"):
            self.assertNotIn(cause, findings["loop_causes"])
        self.assertFalse([c for c in findings["loop_causes"] if c.startswith(("gate_", "budget_"))])

    def test_the_real_lists_leave_out_the_budget_and_the_stop_switch(self):
        events = build.build()["findings"]["events"]
        for event in ("month_budget_spent", "loop_stopped", "loop_started", "loop_stopped_until_restart", "switch_not_set", "drill"):
            self.assertNotIn(event, events)

    def test_takes_a_good_section(self):
        self.assertEqual(build.findings_section(dict(self.GOOD), self.GATE), self.GOOD)

    def test_refuses_a_missing_or_extra_key(self):
        self.refused(None, "")
        self.refused([], "")
        for key in self.GOOD:
            with self.subTest(key=key):
                self.refused({k: v for k, v in self.GOOD.items() if k != key}, "")
        self.refused({**self.GOOD, "more": 1}, "")

    def test_refuses_a_label_the_loop_reads_or_puts_on(self):
        for name in ("Feature", "bug", "Maintainer", "ready", "Release the hold", "Held for a person", "failed", "Closed unmerged", "", " Found", "Found-in-work", "F" * 41, 3):
            with self.subTest(name=name):
                self.refused({**self.GOOD, "found_label": name}, ".found_label")

    def test_refuses_a_label_that_says_what_is_measured(self):
        for name in ("Found in a replay", "Canary finding", "Found in evaluation", "Demo found"):
            with self.subTest(name=name):
                self.refused({**self.GOOD, "found_label": name}, ".found_label")

    def test_refuses_numbers_out_of_bounds(self):
        for key, value in (("found_per_row", 0), ("found_per_row", 11), ("found_per_row", 2.0), ("found_per_row", True),
                           ("found_note_chars", 99), ("found_note_chars", 2001), ("found_note_chars", "600"),
                           ("harmless_drop", 0), ("harmless_drop", 101), ("harmless_drop", None),
                           ("from_notice", -1), ("from_notice", 1.5), ("from_notice", False)):
            with self.subTest(key=key, value=value):
                self.refused({**self.GOOD, key: value}, "." + key)

    def test_refuses_a_cause_the_loop_does_not_own(self):
        for cause in ("check_failed", "check_timed_out", "review_blocking", "identity_leak", "gate_person", "budget_stop", "run_no_answer", "Run_lost", ""):
            with self.subTest(cause=cause):
                self.refused({**self.GOOD, "loop_causes": [cause]}, ".loop_causes")
        self.refused({**self.GOOD, "loop_causes": ["run_lost", "run_lost"]}, ".loop_causes")
        self.refused({**self.GOOD, "loop_causes": "run_lost"}, ".loop_causes")

    def test_refuses_an_event_of_the_budget_or_the_stop_switch(self):
        for event in ("month_budget_spent", "loop_stopped", "loop_started", "loop_stopped_until_restart", "switch_not_set", "drill", "Loop_fault", ""):
            with self.subTest(event=event):
                self.refused({**self.GOOD, "events": [event]}, ".events")
        self.refused({**self.GOOD, "events": ["loop_fault", "loop_fault"]}, ".events")
        self.refused({**self.GOOD, "events": []}, ".events")

    def test_the_writer_prompt_holds_the_heading_as_the_record_reads_it(self):
        prompt = build.build()["prompts"]["writer_system"]
        self.assertIn("`### Found outside the issue`", prompt)
        self.assertIn("Each point under this heading may become an issue of its own in the tracker, for a person to look at.", prompt)
        # Build the record finds the heading by this pattern, in any case, and the prompt puts it before the sketch.
        source = (HERE.parent / "workflows" / "src" / "issue-to-pull-request.js").read_text()
        m = re.search(r"const FOUND_HEADING = /(.+)/i;", source)
        self.assertIsNotNone(m)
        heading = re.compile(m.group(1).replace("\\\\", "\\"), re.I)
        self.assertTrue(heading.match("### Found outside the issue"))
        self.assertTrue(heading.match("### FOUND OUTSIDE THE ISSUE"))
        self.assertFalse(heading.match("    ### Found outside the issue"))
        self.assertLess(prompt.index("### Found outside the issue"), prompt.index("### Sketch"))


class ReleaseLabel(unittest.TestCase):
    """The label with which a person releases a hold of the gate's
    classifier (D-079)."""

    GATE = {"kinds": ["Feature", "Bug"], "requesters": ["Maintainer", "User"]}

    def test_the_real_files_build(self):
        self.assertEqual(build.build()["gate"]["release_label"], "Release the hold")

    def test_takes_a_plain_name(self):
        self.assertEqual(build.release_label({**self.GATE, "release_label": "Release the hold"}, "ready"), "Release the hold")

    def test_refuses_a_name_the_gate_reads_or_the_loop_puts_on(self):
        for name in ("Feature", "bug", "Maintainer", "user", "ready", "Ready"):
            with self.subTest(name=name):
                with self.assertRaises(SystemExit) as caught:
                    build.release_label({**self.GATE, "release_label": name}, "ready")
                self.assertIn("gate.release_label", str(caught.exception.code))

    def test_refuses_anything_that_is_not_a_plain_name(self):
        for name in (None, "", " Release", "Release ", "Release  the hold", "Release-the-hold", "R" * 41, 1, True, ["Release"]):
            with self.subTest(name=name):
                with self.assertRaises(SystemExit) as caught:
                    build.release_label({**self.GATE, "release_label": name}, "ready")
                self.assertIn("gate.release_label", str(caught.exception.code))
        with self.assertRaises(SystemExit):
            build.release_label(dict(self.GATE), "ready")



class TestsBeforeTimes(unittest.TestCase):
    """The check of the agreed tests keeps an attempt inside one execution (D-099)."""

    LOOP = yaml.safe_load((HERE.parent / "config" / "loop.yaml").read_text())

    def section(self, **change):
        return {**self.LOOP["tests_before"], **change}

    def times(self, section, writer=None):
        run = {**self.LOOP["run"], "caps": {**self.LOOP["run"]["caps"], **({} if writer is None else {"wall_clock_s": writer})}}
        return build.tests_before_section(section, run, self.LOOP["planner"])

    def test_the_real_configuration_fits_the_hour_with_the_recheck(self):
        t = self.times(self.section())
        # Two runs of the suite, their clones and the type check of the head (D-108).
        self.assertEqual(t["request_timeout_ms"]["write"], (2 * 300 + 60 + 120) * 1000)
        self.assertEqual(t["request_timeout_ms"]["plan"], (2 * 900 + 60 + 120) * 1000)
        attempt = self.LOOP["run"]["caps"]["wall_clock_s"] + 780 + 900 + 600
        self.assertLessEqual(attempt + 120, 3600)

    def test_refuses_a_writer_whose_attempt_no_longer_fits_with_the_recheck(self):
        with self.assertRaises(SystemExit):
            self.times(self.section(), writer=1500)

    def test_keeps_two_minutes_of_the_hour_for_the_other_steps(self):
        self.times(self.section(), writer=1080)
        self.times(self.section(), writer=1200)
        with self.assertRaises(SystemExit):
            self.times(self.section(), writer=1201)

    def test_refuses_a_recheck_longer_than_five_minutes_a_run(self):
        with self.assertRaises(SystemExit):
            self.times(self.section(recheck_timeout_s=301))

    def test_refuses_a_planning_check_that_does_not_fit_beside_the_planner(self):
        with self.assertRaises(SystemExit):
            self.times(self.section(timeout_s=1500))

    def test_refuses_a_missing_or_extra_key(self):
        for bad in ({"timeout_s": 900}, {**self.LOOP["tests_before"], "cache": True}, None):
            with self.assertRaises(SystemExit):
                self.times(bad)

if __name__ == "__main__":
    unittest.main()
