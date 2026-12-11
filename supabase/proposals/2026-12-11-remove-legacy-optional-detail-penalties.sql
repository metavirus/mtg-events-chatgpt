-- Apply as one bounded research correction. Original evidence is unchanged.
-- These patterns are limited to the stale cautions and questions reviewed on Dec 11.
with corrections(entity_id, caution, question) as (values
  ('alakazam-comics', null, 'What is the turnout for Commander Draft and Commander Party?'),
  ('buddies-collectibles', null, null),
  ('card-arena', null, 'Does Friday Commander reliably run?'),
  ('comic-book-hideout', null, null),
  ('crown-city-games', null, 'Does the Discord help players find games?'),
  ('grails-gone-wild', null, null),
  ('guild-house', null, 'How casual are routine Commander and Commander League?'),
  ('gxgamers', null, 'Does the store have a more relaxed Commander night?'),
  ('hobby-overflow', null, 'Does the community help new players find games?'),
  ('honey-pot-meadery', null, null),
  ('it-s-gametime', null, null),
  ('joyful-toad-tcg', null, null),
  ('junkyard-cards-long-beach', null, 'How reliable is Monday Commander turnout?'),
  ('krazy-nick-s-games', null, null),
  ('lost-planet', null, null),
  ('lucky-seven-games', null, null),
  ('magic-and-monsters', null, 'Can players use Discord to find a game?'),
  ('otaku-vault', null, null),
  ('paper-heros-hb', null, null),
  ('projectccg-santa-ana', null, null),
  ('requiem-coffee-tea-and-fantasy', null, null),
  ('shadow-realm-collectibles', null, 'Is Monday Commander casual or competitive?'),
  ('socalmagic', null, null),
  ('spellhold-games', null, null),
  ('the-game-cellar', null, null),
  ('tilted-gaming', null, 'Do players use Discord to find games?'),
  ('tk-collectibles', null, null),
  ('tweedy-cards-and-gaming', null, 'How reliable is Friday Commander turnout?')
)
update public.evaluations e
set cautions = array(
      select item from unnest(e.cautions) with ordinality as x(item, n)
      where item !~* '\mprox(y|ies)\M|pod formation|pod-formation|pod-forming|pod logistics'
      order by n
    ) || array_remove(array[c.caution], null),
    open_questions = array(
      select item from unnest(e.open_questions) with ordinality as x(item, n)
      where item !~* '\mprox(y|ies)\M|pod formation|pod-formation|pod-forming|pod logistics'
      order by n
    ) || array_remove(array[c.question], null)
from corrections c
where e.entity_type = 'venue' and e.entity_id = c.entity_id
  and (array_to_string(e.cautions, ' ') ~* '\mprox(y|ies)\M|pod formation|pod-formation|pod-forming|pod logistics'
       or array_to_string(e.open_questions, ' ') ~* '\mprox(y|ies)\M|pod formation|pod-formation|pod-forming|pod logistics');

-- SoCalMagic's exclusion was based on proxy rules. GXGAMERS is a useful
-- selective option; travel and structured paid play remain real tradeoffs.
update public.evaluations
set fit_grade = 'B', fit_score = 3.6, confidence = 'medium', candidate_status = 'neutral',
    cautions = array['An all-day listing doesn’t guarantee a game when you arrive.'],
    open_questions = array[]::text[]
where entity_type = 'venue' and entity_id = 'socalmagic' and fit_grade = 'C';

update public.evaluations
set fit_grade = 'B-', fit_score = 3.3, candidate_status = 'neutral',
    positives = array['Recurring Commander and scheduled Magic events.'],
    cautions = array['Longer drive; scheduled Commander is paid and structured.'],
    open_questions = array['Does the store have a more relaxed Commander night?']
where entity_type = 'venue' and entity_id = 'gxgamers' and fit_grade = 'D+';

update public.venues
set planning_summary = case id
      when 'socalmagic' then 'Frequent Commander at a Magic-focused shop. Friday’s scheduled event is a better bet than an all-day listing.'
      when 'gxgamers' then 'Regular Magic in LA. Best for a specific event worth the drive.'
    end,
    assessment_notes = case id
      when 'socalmagic' then 'Magic-focused shop with frequent Commander listings. Prefer a scheduled start for a more predictable visit.'
      when 'gxgamers' then 'Recurring Commander and scheduled Magic events. Travel and structured, paid play make it a selective option.'
    end
where id in ('socalmagic','gxgamers');
