import json
from pathlib import Path
import tempfile
import unittest
from io import StringIO
from urllib.error import URLError

from survey_inbox import BASE, WORKFLOWS, drain, fetch_page, reconcile, reconcile_verified_legacy


def run(name="Discord", result="failure", attempt=1, offset=1):
    return dict(path=next(k for k, v in WORKFLOWS.items() if v == name),
                event="schedule", status="completed", conclusion=result,
                id=BASE[name][0] + offset, run_attempt=attempt)


class SurveyInbox(unittest.TestCase):
    def test_publication_does_not_mask_workflow_failure(self):
        state = {}
        failed = run("Wizards", "failure")
        reconcile(state, [failed], lambda *_: True)
        reconcile(state, [failed], lambda *_: True)
        self.assertIn("Wizards", state["open"])
        self.assertNotIn("reconciled", state)

    def test_transient_lookup_recovers_without_opening_incident(self):
        response = StringIO('{"workflow_runs": []}')
        response.headers = {}
        attempts = iter([URLError("offline"), response])
        def lookup(*args, **kwargs):
            item = next(attempts)
            if isinstance(item, Exception):
                raise item
            return item
        delays = []
        self.assertEqual(fetch_page("fixture", lookup, delays.append), ([], ""))
        self.assertEqual(delays, [1])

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

    def test_legacy_closure_requires_exact_incident_and_evidence(self):
        incident = "podhop-survey-wizards-50359154315-1"
        with tempfile.TemporaryDirectory() as d:
            receipt = Path(d) / "receipts.json"
            state = {"open": {"Wizards": incident}}
            reconcile_verified_legacy(state, receipt)
            self.assertEqual(state["open"]["Wizards"], incident)
            receipt.write_text(json.dumps({incident: "verified"}))
            reconcile_verified_legacy(state, receipt)
            self.assertNotIn("Wizards", state["open"])
            self.assertIn("publication verified", state["inbox"][incident + "-clear"]["body"])
            reconcile_verified_legacy(state, receipt)
            self.assertEqual(len(state["inbox"]), 1)


if __name__ == "__main__":
    unittest.main()
