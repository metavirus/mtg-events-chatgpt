import json
from pathlib import Path
import tempfile
import unittest

from survey_inbox import BASE, WORKFLOWS, drain, reconcile


def run(name="Discord", result="failure", attempt=1, offset=1):
    return dict(path=next(k for k, v in WORKFLOWS.items() if v == name),
                event="schedule", status="completed", conclusion=result,
                id=BASE[name][0] + offset, run_attempt=attempt)


class SurveyInbox(unittest.TestCase):
    def test_quiet_baseline(self):
        state = {}
        reconcile(state, [run("Wizards", offset=0), run(result="success"),
                          run(offset=3) | {"event": "workflow_dispatch"},
                          run(offset=2) | {"status": "in_progress"}])
        self.assertNotIn("inbox", state)

    def test_streak_rerun_and_recovery(self):
        state = {}
        reconcile(state, [run(offset=2), run(), run("Wizards", "cancelled")])
        self.assertEqual(len(state["inbox"]), 2)
        reconcile(state, [run(offset=2, attempt=2, result="success"), run()])
        self.assertEqual(list(state["open"]), ["Wizards"])
        self.assertEqual(len(state["inbox"]), 3)
        reconcile(state, [run(offset=3)])
        self.assertEqual(len(state["inbox"]), 4)

    def test_uncertain_delivery(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "state.json"
            state, sent = {}, []
            reconcile(state, [run()])

            def lost(envelope):
                self.assertEqual(len(json.loads(path.read_text())["inbox"]), 1)
                sent.append(envelope)
                raise TimeoutError()

            with self.assertRaises(TimeoutError):
                drain(path, state, lost)
            for _ in range(2):
                drain(path, json.loads(path.read_text()), sent.append)
            self.assertEqual(len(sent), 2)
            self.assertEqual(sent[0], sent[1])

    def test_confirmed_publication_closes_existing_incident_once(self):
        state = {}
        reconcile(state, [run("Wizards", "failure")], lambda *_: False)
        old = state["open"]["Wizards"]
        reconcile(state, [run("Wizards", "cancelled", offset=2)], lambda *_: True)
        self.assertNotIn("Wizards", state["open"])
        self.assertIn(old + "-clear", state["inbox"])
        reconcile(state, [run("Wizards", "cancelled", offset=2)], lambda *_: True)
        self.assertEqual(len(state["inbox"]), 2)

    def test_unconfirmed_publication_stays_open(self):
        state = {}
        reconcile(state, [run("Wizards", "cancelled")], lambda *_: False)
        self.assertIn("Wizards", state["open"])
        reconcile(state, [run("Wizards", "cancelled")], lambda *_: True)
        self.assertNotIn("Wizards", state["open"])
        self.assertEqual(len(state["inbox"]), 2)


if __name__ == "__main__":
    unittest.main()
