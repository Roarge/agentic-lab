"""Tests of the budget check in build-loop-config.py, which must refuse what
the control service refuses and read what it accepts the same way.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import importlib.util
import unittest
from decimal import Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("build_loop_config", HERE / "build-loop-config.py")
build = importlib.util.module_from_spec(spec)
spec.loader.exec_module(build)

PROVIDERS = {"anthropic", "fireworks"}


def text(usd="240", stop="0.95", notice="0.5", extra=""):
    return (
        "target: {}\n"
        "budget:\n"
        f"  stop_fraction: {stop}\n"
        f"  notice_fraction: {notice}\n"
        "  providers:\n"
        "    anthropic:\n"
        f"      usd: {usd}\n"
        "    fireworks:\n"
        "      usd: 42\n"
        f"{extra}"
    )


class BudgetCheck(unittest.TestCase):
    def refused(self, source, message):
        with self.assertRaises(SystemExit) as caught:
            build.check_budget_text(source, PROVIDERS)
        self.assertIn(message, str(caught.exception.code))

    def test_reads_the_real_configuration(self):
        budget = build.check_budget_text((HERE.parent / "config" / "loop.yaml").read_text(), PROVIDERS)
        self.assertEqual(budget["providers"], {"anthropic": Decimal("240"), "fireworks": Decimal("42")})
        self.assertEqual((budget["stop_fraction"], budget["notice_fraction"]), (Decimal("0.95"), Decimal("0.5")))

    def test_reads_plain_decimals_as_written(self):
        budget = build.check_budget_text(text(usd="239.9999999999999999999", stop="1.0", notice="1"), PROVIDERS)
        self.assertEqual(budget["providers"]["anthropic"], Decimal("239.9999999999999999999"))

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
        self.refused(text().replace("  stop_fraction: 0.95\n", "  stop_fraction: 0.95\n  stop_fraction: 0.9\n"), "repeats the key stop_fraction")
        self.refused(text(extra="target: {}\n"), "repeats the key target")
        self.refused(text(extra="x: &a 1\ny: *a\n"), "YAML alias")

    def test_refuses_a_budget_that_does_not_match_the_providers(self):
        self.refused(text().replace("    fireworks:\n      usd: 42\n", ""), "must name exactly the providers in models.yaml")
        self.refused(text(extra="").replace("    fireworks:\n", "    openai:\n      usd: 1\n    fireworks:\n"), "must name exactly the providers in models.yaml")
        self.refused(text().replace("    anthropic:\n", "    Anthropic:\n"), "a name that is not accepted")
        self.refused(text().replace("      usd: 42\n", "      usd: 42\n      cap: 1\n"), "must have usd and nothing else")
        self.refused("target: {}\n", "budget is missing")
        self.refused(text().replace("budget:\n", "budget:\n  extra: 1\n"), "budget.extra is not accepted")


if __name__ == "__main__":
    unittest.main()
