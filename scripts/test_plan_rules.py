"""The rules of a finding on a plan, as the control service gives them and as
the runner writes a text for them (D-074).

The runner checks a planner's answer during its run through the control
service and writes every line the planner is shown itself, from a text it
holds for each rule. A rule it does not know becomes one line that names
nothing. So a rule the control service gains must be a failing test until the
runner has a text for it. The control service's own tests hold PLAN_RULES to
what checkPlan and the plan schema can give, and this test holds the runner's
list to PLAN_RULES, and the runner's field names to the plan schema.

  python -m unittest discover -s scripts -p 'test_*.py'
"""
import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONTROL = ROOT / "services" / "control" / "src" / "decisions.ts"
RUNNER = ROOT / "services" / "runner" / "src" / "answers.ts"
SCHEMA = ROOT / "schemas" / "plan.schema.json"


def const_list(path, name):
    """The strings of `export const <name> = [ ... ] as const;` in a TypeScript file."""
    text = path.read_text()
    match = re.search(r"export const " + re.escape(name) + r" = \[(.*?)\] as const;", text, re.S)
    if match is None:
        raise AssertionError(f"{path.relative_to(ROOT)}: {name} not found")
    body = re.sub(r"//[^\n]*", "", match.group(1))
    items = re.findall(r"'([^']*)'", body)
    # Anything but quoted strings, commas and white space would be a list this reading does not understand.
    if re.sub(r"'[^']*'|,|\s", "", body):
        raise AssertionError(f"{path.relative_to(ROOT)}: {name} holds more than quoted strings")
    return items


def schema_fields(node, out):
    """Every name under properties in the schema, at any depth."""
    if isinstance(node, dict):
        for key, value in node.items():
            if key == "properties":
                out.update(value)
                for child in value.values():
                    schema_fields(child, out)
            else:
                schema_fields(value, out)
    elif isinstance(node, list):
        for value in node:
            schema_fields(value, out)
    return out


class PlanRules(unittest.TestCase):
    def test_the_runner_knows_exactly_the_rules_the_control_service_gives(self):
        control = const_list(CONTROL, "PLAN_RULES")
        runner = const_list(RUNNER, "KNOWN_PLAN_RULES")
        self.assertIn("not_one_object", control)
        self.assertEqual(len(control), len(set(control)))
        self.assertEqual(len(runner), len(set(runner)))
        self.assertEqual(sorted(set(control) - set(runner)), [], "rules the runner has no text for")
        self.assertEqual(sorted(set(runner) - set(control)), [], "rules the control service no longer gives")

    def test_a_pointer_may_name_the_fields_of_the_plan_schema_and_no_others(self):
        fields = schema_fields(json.loads(SCHEMA.read_text()), set())
        self.assertIn("difficulty_reason", fields)
        self.assertEqual(sorted(const_list(RUNNER, "PLAN_FIELDS")), sorted(fields))

    def test_the_reading_refuses_a_list_it_does_not_understand(self):
        path = ROOT / "scripts" / "test_plan_rules.py"
        with self.assertRaises(AssertionError):
            const_list(path, "NOT_THERE")


if __name__ == "__main__":
    unittest.main()
