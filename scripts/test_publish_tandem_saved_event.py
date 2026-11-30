import unittest

from publish_tandem_saved_event import instant, prepare, SMOKE


class SavedEventTest(unittest.TestCase):
    now = instant("2026-11-30T10:00:00-08:00")
    packet = {
        "occurrence_id": "test-1",
        "kind": "move",
        "before": "2026-12-01T17:00:00-08:00",
        "after": "2026-12-01T19:00:00-08:00",
        "source_revision": "official-post-revision-01",
        "source_url": "https://example.com/event/test-1",
        "verified_at": "2026-11-30T09:00:00-08:00",
    }
    event = {
        "id": "test-1", "saved": "t", "sourced": "t", "occurrence_date": "2026-12-01",
        "start_time": "19:00:00", "occurrence_status": "confirmed", "evidence_state": "single_source",
    }

    def test_move_and_retry(self):
        first = prepare(self.packet, self.event, self.now)
        self.assertIn("Moved:", first["body"])
        self.assertEqual(first, prepare(self.packet, self.event, self.now))
        later = prepare(self.packet | {"source_revision": "02"}, self.event, self.now)
        self.assertNotEqual(first["message_id"], later["message_id"])
        self.assertIsNone(prepare(self.packet | {"before": "2026-12-01T18:55:00-08:00"}, self.event, self.now))
        self.assertIsNone(prepare(self.packet, self.event | {"start_time": "20:00:00"}, self.now))

    def test_cancellation_requires_canonical_cancellation(self):
        packet = self.packet | {"kind": "cancellation", "before": "confirmed", "after": "cancelled"}
        self.assertIsNone(prepare(packet, self.event, self.now))
        self.assertIn("Canceled:", prepare(packet, self.event | {"occurrence_status": "cancelled"}, self.now)["body"])

    def test_signup_has_to_be_earlier_and_close(self):
        packet = self.packet | {"kind": "signup_deadline", "before": "2026-12-01T18:00:00-08:00", "after": "2026-11-30T17:00:00-08:00"}
        self.assertIn("Signup now closes", prepare(packet, self.event, self.now)["body"])
        self.assertIsNone(prepare(packet | {"before": "2026-11-30T16:00:00-08:00"}, self.event, self.now))

    def test_no_unsaved_unverified_or_stale_delivery(self):
        for field, value in [("saved", "f"), ("sourced", "f"), ("evidence_state", "needs_confirmation")]:
            self.assertIsNone(prepare(self.packet, self.event | {field: value}, self.now))
        self.assertIsNone(prepare(self.packet | {"verified_at": "2026-11-27T09:00:00-08:00"}, self.event, self.now))

    def test_smoke_is_explicitly_no_alert(self):
        self.assertIn("SYNTHETIC TEST", SMOKE["body"])
        self.assertIn("DO NOT ALERT", SMOKE["body"])


if __name__ == "__main__":
    unittest.main()
