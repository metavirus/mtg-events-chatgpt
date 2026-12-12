import json
import unittest
from datetime import date
from unittest.mock import patch

from promote_reviewed_discord_candidates import run
from promote_discord_calendar import promote


class VerifiedHandoffTest(unittest.TestCase):
    def test_created_receipt_requires_exact_message_link_and_replay_is_distinct(self):
        packet = dict(community='fixture', url='https://discord.com/channels/123/456/789',
                      source_id='source', plan={'kind':'dated'})
        def run_case(prior, linked):
            query = lambda sql: [{'link':1}] if 'event_sources' in sql and sql.startswith('select') and linked else []
            receipt = {}
            with patch('promote_discord_calendar.build_writes',return_value=['select 1']), patch(
                'promote_discord_calendar.dated_matches',side_effect=[prior,[{'occurrence_id':'fixture-occurrence'}]]
            ):
                promote(query,packet,date(2026,12,12),receipt)
            return receipt
        with self.assertRaisesRegex(RuntimeError,'exact Discord source'):
            run_case([],False)
        self.assertTrue(run_case([],True)['created'])
        self.assertFalse(run_case([{'occurrence_id':'fixture-occurrence'}],True)['created'])

    def test_confirms_receipt_before_ack_and_continues_after_item_failure(self):
        prefix = 'https://discord.com/channels/123/456'
        routes = {(prefix,'venue','example'): {'sourceId':'source','name':'Example Cafe'}}
        facts = json.dumps(dict(title='Magic Meetup',venue='Example Cafe',start='2026-12-30T18:00:00-08:00'))
        rows = [dict(id=str(i), url=f'{prefix}/{i}', entity_type='venue',entity_id='example',facts=facts)
                for i in (1,2)]
        trace = []

        def query(sql):
            if 'join lateral' in sql:
                self.assertIn("verification'='original_post_verified'", sql)
                return rows
            trace.append('ack')
            self.assertIn('fixture-occurrence', sql)
            return [dict(id='2')]

        def promote(_query, packet, _today, receipt):
            trace.append(packet['url'])
            self.assertEqual(packet['entity_type'], 'venue')
            self.assertEqual(packet['plan']['start'], '18:00')
            self.assertIsNone(packet['plan']['format'])
            if packet['url'].endswith('/1'):
                raise RuntimeError("Unknown outcome")
            receipt.update(occurrenceId='fixture-occurrence', created=True)
            return 'saved'

        with patch('promote_reviewed_discord_candidates.promote', side_effect=promote):
            report = run(query,routes,date(2026,12,12))
        self.assertEqual(trace,[prefix+'/1',prefix+'/2','ack'])
        self.assertEqual((report['saved'],report['failed']),(1,1))


if __name__ == '__main__':
    unittest.main()
