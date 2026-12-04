"""Tests of two checks in build-loop-config.py. The budget check must refuse
what the control service refuses and read what it accepts the same way. The
safety section must not come out in a form the weekly checks cannot run on.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import importlib.util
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


if __name__ == "__main__":
    unittest.main()
