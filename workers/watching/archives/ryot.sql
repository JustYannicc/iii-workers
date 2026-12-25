-- What Ryot (https://github.com/IgnisDa/ryot, v10) keeps of a person's watching, one JSON object a
-- line, for archives/ryot.ts. Reads only, and says so to Postgres first.
--   psql -X -q -t -A -v ON_ERROR_STOP=1 -f ryot.sql > ryot.ndjson
\pset format unaligned
\pset tuples_only on
SET default_transaction_read_only = on;
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL timezone = 'UTC';

SELECT json_build_object('users', (SELECT count(*) FROM "user"));

SELECT json_build_object('thing', json_build_object(
  'id', id, 'lot', lot, 'source', source, 'identifier', identifier, 'title', title,
  'published', publish_date, 'minutes', (movie_specifics->>'runtime')::numeric,
  'tvdb', external_identifiers->>'tvdb_id'))
FROM metadata
WHERE id IN (SELECT metadata_id FROM seen)
   OR id IN (SELECT metadata_id FROM collection_to_entity WHERE metadata_id IS NOT NULL)
   OR id IN (SELECT metadata_id FROM review WHERE metadata_id IS NOT NULL)
ORDER BY id;

SELECT json_build_object('episode', json_build_object(
  'thing', m.id, 'season', (s->>'season_number')::int, 'episode', (e->>'episode_number')::int,
  'id', e->>'id', 'name', e->>'name', 'minutes', (e->>'runtime')::numeric,
  'published', e->>'publish_date'))
FROM metadata m,
  jsonb_array_elements(CASE WHEN jsonb_typeof(m.show_specifics->'seasons') = 'array'
    THEN m.show_specifics->'seasons' ELSE '[]' END) s,
  jsonb_array_elements(CASE WHEN jsonb_typeof(s->'episodes') = 'array'
    THEN s->'episodes' ELSE '[]' END) e
WHERE m.id IN (SELECT metadata_id FROM seen)
   OR m.id IN (SELECT metadata_id FROM review WHERE metadata_id IS NOT NULL)
ORDER BY m.id, (s->>'season_number')::int, (e->>'episode_number')::int;

SELECT json_build_object('seen', json_build_object(
  'id', id, 'thing', metadata_id, 'state', state, 'percent', progress,
  'started', started_on, 'finished', finished_on, 'updated', last_updated_on,
  'season', (show_extra_information->>'season')::int,
  'episode', (show_extra_information->>'episode')::int,
  'providers', coalesce(to_json(providers_consumed_on), '[]'::json)))
FROM seen ORDER BY id;

SELECT json_build_object('review', json_build_object(
  'id', id, 'thing', metadata_id, 'rating', rating, 'text', text IS NOT NULL AND text <> '',
  'posted', posted_on,
  'season', (show_extra_information->>'season')::int,
  'episode', (show_extra_information->>'episode')::int))
FROM review ORDER BY id;

SELECT json_build_object('collection', json_build_object(
  'id', id, 'name', name, 'description', description))
FROM collection ORDER BY id;

SELECT json_build_object('member', json_build_object(
  'collection', collection_id, 'thing', metadata_id, 'added', created_on))
FROM collection_to_entity ORDER BY collection_id, rank, created_on, id;

COMMIT;
