"""The scheduler must not turn a known catalog failure into a green run."""

from contextlib import redirect_stdout
from io import StringIO
import json
import unittest
from unittest.mock import patch

import daily_surveyor


class DailySurveyorStatusTest(unittest.TestCase):
    def test_integrity_is_not_completeness(self):
        coverage = {"pending_no_slot": 3, "today_no_slot": 1}
        report = daily_surveyor.summarize_audit("WPN coverage: " + json.dumps(coverage) + "\nResult: PASS")
        self.assertEqual(report["calendarCoverage"], coverage)
        self.assertEqual(report["result"], "pass")
        self.assertIsNone(daily_surveyor.summarize_audit("Result: FAIL")["calendarCoverage"])

    def run_lanes(self, failures):
        seen = []

        def run_step(label, _cmd):
            seen.append(label)
            code = failures.get(label, 0)
            if label == "event-integrity-audit":
                return code, "Result: FAIL" if code else "Result: PASS", 0.1
            if label.startswith("social-"):
                return code, json.dumps({"status": "review" if code else "ok"}), 0.1
            return code, "{}", 0.1

        out = StringIO()
        with (
            patch("sys.argv", ["daily_surveyor", "--strict-catalog", "--social-platform", "instagram"]),
            patch.object(daily_surveyor, "reexec_with_blessed_runtime"),
            patch.object(daily_surveyor, "run_step", side_effect=run_step),
            patch.object(daily_surveyor, "social_auth_available", return_value=True),
            patch.object(daily_surveyor, "record_automation_error_item", return_value=True),
            redirect_stdout(out),
        ):
            code = daily_surveyor.main()
        return code, json.loads(out.getvalue().split("Daily surveyor summary\n")[-1]), seen

    def test_recorded_critical_catalog_failure_is_not_green(self):
        for label in ("refresh-wpn-cache", "stage-wpn-observations", "event-integrity-audit"):
            with self.subTest(label=label):
                code, summary, seen = self.run_lanes({label: 2})
                self.assertEqual(code, 2)
                self.assertEqual(summary["status"], "failed")
                self.assertEqual(seen[-1], "event-integrity-audit")

    def test_social_failure_is_reported_but_does_not_fail_catalog(self):
        code, summary, seen = self.run_lanes({"social-instagram-survey": 1})
        self.assertEqual(code, 0)
        self.assertEqual(summary["status"], "degraded")
        self.assertEqual(summary["degradedLanes"], ["daily_surveyor.social_instagram"])
        self.assertEqual(seen[-1], "event-integrity-audit")


if __name__ == "__main__":
    unittest.main()
