"""Action labels in the specification and the issue texts, read as the node's lint reads them (D-102)."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import action_labels  # noqa: E402

SUBJECT = Path(__file__).resolve().parent.parent / "subjects" / "met-norway"


class Rule(unittest.TestCase):
    """Each case was compared with the rule of eslint-plugin-n8n-nodes-base 2.0.0 itself."""

    def test_labels_the_rule_accepts(self):
        for label in ["Get a text forecast for an area", "Get a weather alert by ID", "Get a forecast (UTC)",
                      "Get many items", "Get v2 data", "Get 2.0 data", "Get  double space"]:
            self.assertIsNone(action_labels.problem(label), label)

    def test_labels_the_rule_refuses(self):
        for label in ["Get a text forecast for Norwegian areas", "get a forecast", "Get a well-known thing",
                      "Get a, b", "Get data for Frøya", "Get a forecast for a location (raw)", "Get vData",
                      "Get the moon's phase", "Get Norway"]:
            self.assertIsNotNone(action_labels.problem(label), label)

    def test_a_leading_word_in_capitals_moves_the_capital_to_the_next_word(self):
        self.assertIsNotNone(action_labels.problem("ID of an alert"))
        self.assertIsNone(action_labels.problem("ID Of an alert"))


class Specification(unittest.TestCase):
    def test_a_label_in_the_table_of_section_2(self):
        spec = ("| Resource | Operation | Action label | Request path |\n|---|---|---|---|\n"
                "| Forecast | Get | Get a forecast for a location | `/x` |\n"
                "| Text Forecast | Get | Get a text forecast for Norwegian areas | `/y` |\n")
        found = action_labels.in_spec(spec)
        self.assertEqual(len(found), 1)
        self.assertIn("Norwegian", found[0])

    def test_a_specification_without_the_table(self):
        self.assertEqual(action_labels.in_spec("# Nothing\n"), ["no table of action labels in section 2"])

    def test_the_specification_as_it_stands(self):
        self.assertEqual(action_labels.in_spec((SUBJECT / "spec" / "specification.md").read_text()), [])


class Issue(unittest.TestCase):
    def test_a_column_action(self):
        body = ("    | resource | action |\n    | Forecast | Get a forecast for a location |\n"
                "    | Text Forecast | Get a text forecast for Norwegian areas |\n")
        found = action_labels.in_issue(body)
        self.assertEqual(len(found), 1)
        self.assertTrue(found[0].startswith("line 3: "))

    def test_a_row_whose_cells_do_not_match_the_head_is_reported(self):
        body = "| resource | action |\n|---|---|\n| Forecast | Get a forecast for a location | extra |\n"
        found = action_labels.in_issue(body)
        self.assertEqual(len(found), 1)
        self.assertIn("3 cells under a head of 2", found[0])

    def test_a_table_without_an_action_column_is_not_read(self):
        self.assertEqual(action_labels.in_issue("| a | b |\n| Get Norway | x | y |\n"), [])

    def test_a_step_with_action(self):
        line = 'And that parameter offers the option "Get" with value "get" and action "Get a forecast for Bergen"\n'
        found = action_labels.in_issue(line)
        self.assertEqual(len(found), 1)
        self.assertIn("Bergen", found[0])

    def test_the_step_of_m03_with_bergen_in_its_label(self):
        text = (SUBJECT / "issues" / "m03-forecast-get-raw-output.md").read_text()
        self.assertEqual(action_labels.in_issue(text), [])
        changed = text.replace('action "Get a forecast for a location"', 'action "Get a forecast for Bergen"')
        self.assertNotEqual(changed, text)
        found = action_labels.in_issue(changed)
        self.assertEqual(len(found), 1)
        self.assertIn("Bergen", found[0])

    def test_action_label_in_prose(self):
        line = '- Resource and Operation must use the action label "Get a nowcast for Norway" of section 2.\n'
        self.assertEqual(len(action_labels.in_issue(line)), 1)

    def test_every_quoted_text_in_the_rest_of_the_sentence(self):
        line = ('The action label of Ocean Forecast Get is "Get an ocean forecast for a location", '
                'where section 2 gives "Get an ocean forecast for the North Sea". Then "Not A Label" follows.\n')
        found = action_labels.in_issue(line)
        self.assertEqual(len(found), 1)
        self.assertIn("North Sea", found[0])

    def test_lines_are_counted_from_the_line_the_body_starts_on(self):
        found = action_labels.in_issue('x\naction "Get Norway"\n', first_line=10)
        self.assertTrue(found[0].startswith("line 11: "))

    def test_a_placeholder_is_not_a_label(self):
        self.assertEqual(action_labels.in_issue('Then it offers the option "<operation>" and action "<action>"\n'), [])

    def test_every_issue_as_it_stands(self):
        for f in sorted((SUBJECT / "issues").glob("*.md")):
            self.assertEqual(action_labels.in_issue(f.read_text()), [], f.name)


if __name__ == "__main__":
    unittest.main()
