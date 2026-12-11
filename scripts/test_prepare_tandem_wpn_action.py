import hashlib
import json
import unittest

from prepare_tandem_wpn_action import envelope_for, prepare_move
from publish_tandem_saved_event import instant


class OwnerActionTest(unittest.TestCase):
    NOW = instant("2026-12-11T09:30:00-08:00")
    ROW = {
        "revision": "8", "occurrence_id": "fixture-occurrence", "wpn_event_id": "1234",
        "source_url": "https://locator.wizards.com/event/1234",
        "before_start": "2026-12-13 02:00:00+00", "after_start": "2026-12-13 03:00:00+00",
        "verified_at": "2026-12-11 17:00:00+00",
    }
    EVENT = {
        "id": "fixture-occurrence", "title": "Fixture Draft", "saved": "t", "sourced": "t",
        "evidence_state": "single_source", "occurrence_status": "confirmed",
        "occurrence_date": "2026-12-12", "start_time": "19:00:00",
    }

    def test_tandem_literal_contract_and_replay(self):
        envelope = prepare_move(self.ROW, self.EVENT, self.NOW)
        body = json.loads(envelope["body"])
        self.assertEqual(body, {
            "contract": "podhop.owner-action.v1",
            "action_id": "podhop:occurrence:fixture-occurrence:schedule",
            "state_revision": 8, "attention_revision": 8, "status": "active",
            "title": "Fixture Draft", "action": "Check your plans: moved from Dec 12, 06:00 PM to Dec 12, 07:00 PM Pacific.",
            "action_until": "2026-12-12T19:00:00-08:00",
            "source_ref": self.ROW["source_url"], "source_revision": "wpn:1234:move:8",
            "verified_at": "2026-12-11T09:00:00-08:00",
        })
        hashed = hashlib.sha256(b"podhop:occurrence:fixture-occurrence:schedule:8").hexdigest()
        self.assertEqual(envelope["message_id"], "podhop-action-" + hashed)
        self.assertEqual(envelope_for(body), envelope)
        self.assertEqual(prepare_move(self.ROW, self.EVENT, self.NOW), envelope)

    def test_unsaved_unsourced_stale_and_small_changes_stay_quiet(self):
        for overrides in ({"saved":"f"}, {"sourced":"f"}, {"start_time":"18:00:00"}, {"occurrence_status":"at_risk"}):
            self.assertIsNone(prepare_move(self.ROW, self.EVENT | overrides, self.NOW))
        small = self.ROW | {"before_start":"2026-12-13 02:45:00+00"}
        self.assertIsNone(prepare_move(small, self.EVENT, self.NOW))
        self.assertIsNone(prepare_move(self.ROW, self.EVENT, instant("2026-12-12T19:00:00-08:00")))


if __name__ == "__main__":
    unittest.main()
