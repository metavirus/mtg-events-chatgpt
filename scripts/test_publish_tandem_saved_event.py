import hashlib
import json
import unittest
from unittest.mock import patch
from urllib.parse import unquote, urlsplit

from publish_tandem_saved_event import ascii_source_link, get_event, instant, prepare, SMOKE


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
        self.assertIn("Moved: Dec 01 05:00 PM to Dec 01 07:00 PM Pacific", first["body"])
        self.assertTrue(first["body"].isascii())
        self.assertEqual(first, prepare(self.packet, self.event, self.now))
        later = prepare(self.packet | {"source_revision": "02"}, self.event, self.now)
        self.assertNotEqual(first["message_id"], later["message_id"])
        self.assertIsNone(prepare(self.packet | {"before": "2026-12-01T18:55:00-08:00"}, self.event, self.now))
        self.assertIsNone(prepare(self.packet, self.event | {"start_time": "20:00:00"}, self.now))

    def test_cancellation_requires_canonical_cancellation(self):
        packet = self.packet | {"kind": "cancellation", "before": "confirmed", "after": "cancelled"}
        self.assertIsNone(prepare(packet, self.event, self.now))
        body = prepare(packet, self.event | {"occurrence_status": "cancelled"}, self.now)["body"]
        self.assertIn("Canceled: Dec 01", body)
        self.assertTrue(body.isascii())

    def test_signup_has_to_be_earlier_and_close(self):
        packet = self.packet | {"kind": "signup_deadline", "before": "2026-12-01T18:00:00-08:00", "after": "2026-11-30T17:00:00-08:00"}
        body = prepare(packet, self.event, self.now)["body"]
        self.assertIn("Signup now closes Nov 30 05:00 PM Pacific (was Dec 01 06:00 PM)", body)
        self.assertTrue(body.isascii())
        self.assertIsNone(prepare(packet | {"before": "2026-11-30T16:00:00-08:00"}, self.event, self.now))

    def test_no_unsaved_unverified_or_stale_delivery(self):
        for field, value in [("saved", "f"), ("sourced", "f"), ("evidence_state", "needs_confirmation")]:
            self.assertIsNone(prepare(self.packet, self.event | {field: value}, self.now))
        self.assertIsNone(prepare(self.packet | {"verified_at": "2026-11-27T09:00:00-08:00"}, self.event, self.now))

    def test_smoke_is_explicitly_no_alert(self):
        self.assertIn("SYNTHETIC TEST", SMOKE["body"])
        self.assertIn("DO NOT ALERT", SMOKE["body"])
        self.assertTrue(SMOKE["body"].isascii())
        self.assertNotEqual(SMOKE["message_id"], "events-saved-event-synthetic-receipt-v1")

    def test_unicode_url_display_does_not_change_evidence_identity(self):
        raw = "https://faß.example:8443/現地/café%20%E2%9C%93"
        rendered = "https://xn--fa-hia.example:8443/%E7%8F%BE%E5%9C%B0/caf%C3%A9%20%E2%9C%93"
        packet = self.packet | {"source_url": raw}
        envelope = prepare(packet, self.event, self.now)
        self.assertIn(f"Source: {rendered}", envelope["body"])
        self.assertIn("Saved event: test-1", envelope["body"])
        self.assertTrue(envelope["body"].isascii())
        self.assertEqual(unquote(urlsplit(rendered).path), unquote(urlsplit(raw).path))
        identity = [self.event["id"], packet["kind"], raw, packet["source_revision"]]
        digest = hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()
        self.assertEqual(envelope["message_id"], f"events-saved-change-{digest}")
        with patch("publish_tandem_saved_event.run_psql") as run, patch(
            "publish_tandem_saved_event.psql_rows_or_raise", return_value=[self.event]
        ):
            self.assertEqual(get_event("unused", "00000000-0000-0000-0000-000000000000", "test-1", raw), self.event)
        self.assertIn(raw, run.call_args.args[0])
        self.assertNotIn(rendered, run.call_args.args[0])

    def test_ascii_url_is_not_double_encoded_and_private_parts_are_rejected(self):
        raw = "https://example.com/hello%20world/rules"
        self.assertEqual(ascii_source_link(raw), raw)
        for url in (raw + "#fragment", raw + "?token=1", "https://user@example.com/rules"):
            with self.assertRaises(ValueError):
                ascii_source_link(url)


if __name__ == "__main__":
    unittest.main()
