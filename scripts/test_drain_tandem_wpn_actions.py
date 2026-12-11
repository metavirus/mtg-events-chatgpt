import copy
import unittest

from drain_tandem_wpn_actions import deliver


class DrainTest(unittest.TestCase):
    def test_lost_confirmation_replays_identical_envelope_and_next_item_proceeds(self):
        a = {"message_id": "fixture-a", "body": "original view"}
        b = {"message_id": "fixture-b", "body": "other action"}
        state = {}
        persisted = {}
        seen = []

        def save(value):
            persisted.clear()
            persisted.update(copy.deepcopy(value))

        def interrupted(packet):
            seen.append(packet.copy())
            self.assertEqual(persisted[packet["message_id"]]["envelope"], packet)
            if packet == a:
                raise RuntimeError("lost confirmation")

        self.assertEqual(deliver([a, b], state, save, interrupted),
                         {"accepted": 1, "already_accepted": 0, "uncertain": 1})
        fresh_state = copy.deepcopy(persisted)
        self.assertEqual(deliver([a | {"body": "new title"}, b], fresh_state, save, seen.append),
                         {"accepted": 1, "already_accepted": 1, "uncertain": 0})
        self.assertEqual(seen, [a, b, a])
        self.assertEqual(deliver([a, b], fresh_state, save, seen.append),
                         {"accepted": 0, "already_accepted": 2, "uncertain": 0})

    def test_stale_unconfirmed_item_keeps_its_receipt_without_sending(self):
        state = {"fixture-stale": {"envelope": {}, "accepted": False}}
        self.assertEqual(deliver([], state, lambda _: self.fail(), lambda _: self.fail())["uncertain"], 0)
        self.assertIn("fixture-stale", state)


if __name__ == "__main__":
    unittest.main()
