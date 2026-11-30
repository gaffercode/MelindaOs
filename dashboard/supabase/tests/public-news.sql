-- Dedicated QA only. Apply 202611300001_public_news first; every synthetic row rolls back.
begin;
do $$
declare
  r jsonb;
  c record;
  first_id uuid;
  first_published timestamptz;
  fn text := 'public.melinda_public_news(text,jsonb)';
  helper text := 'melinda_private.public_news_json(melinda_private.public_news)';
  invalid constant jsonb := '{"errorCode": "invalid_command"}';
  taken constant jsonb := '{"errorCode": "slug_taken"}';
  wrong_state constant jsonb := '{"errorCode": "invalid_state"}';
  payload constant jsonb := jsonb_build_object(
    'category', 'sdm', 'title', 'Dokter contoh bergabung di poli contoh',
    'summary', 'Rumah sakit contoh menyambut dokter contoh yang mulai melayani pasien di poli contoh pekan ini.',
    'highlights', '[]'::jsonb, 'paragraphs', jsonb_build_array('Paragraf contoh untuk pengujian.'), 'image', null);
  good constant jsonb := jsonb_build_object('slug', 'berita-qa-pertama', 'payload', payload, 'actor', 'staf-qa');
begin
  if has_function_privilege('anon', fn, 'EXECUTE')
    or has_function_privilege('authenticated', fn, 'EXECUTE')
    or not has_function_privilege('service_role', fn, 'EXECUTE') then
    raise exception 'RPC privilege boundary failed';
  end if;
  if has_table_privilege('service_role', 'melinda_private.public_news', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('anon', 'melinda_private.public_news', 'SELECT')
    or has_table_privilege('authenticated', 'melinda_private.public_news', 'SELECT') then
    raise exception 'Public news table boundary failed';
  end if;
  if has_function_privilege('anon', helper, 'EXECUTE') or has_function_privilege('authenticated', helper, 'EXECUTE') then
    raise exception 'Row helper is executable by a public role';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'melinda_private.public_news'::regclass) then
    raise exception 'Row level security is not enabled on public_news';
  end if;

  r := public.melinda_public_news('list', '{}');
  if r is distinct from '{"items": []}'::jsonb then raise exception 'empty list is not an empty array: %', r; end if;
  r := public.melinda_public_news('list_published', '{}');
  if r is distinct from '{"items": []}'::jsonb then raise exception 'empty feed list is not an empty array: %', r; end if;

  -- create stores one draft; the same slug again is refused and stores nothing
  r := public.melinda_public_news('create', good);
  if r->'news'->>'status' is distinct from 'draf' or r->'news'->>'slug' is distinct from 'berita-qa-pertama'
    or r->'news'->>'createdBy' is distinct from 'staf-qa' or r->'news'->'publishedAt' is distinct from 'null'::jsonb then
    raise exception 'create did not return a draft row: %', r;
  end if;
  first_id := (r->'news'->>'id')::uuid;
  if (select count(*) from jsonb_object_keys(r->'news')) is distinct from 12 then
    raise exception 'a row does not carry exactly the twelve keys the dashboard reads: %', r;
  end if;
  r := public.melinda_public_news('create', good);
  if r is distinct from taken then raise exception 'second create with the same slug: expected slug_taken, got %', r; end if;
  if (select count(*) from melinda_private.public_news) is distinct from 1 then
    raise exception 'a refused create changed the row count';
  end if;

  for c in
    select * from (values
      ('slug with a space and capitals', good || '{"slug": "Bad Slug"}'::jsonb),
      ('slug too short', good || '{"slug": "ab"}'::jsonb),
      ('slug with a trailing hyphen', good || '{"slug": "berita-"}'::jsonb),
      ('slug of 97 characters', good || jsonb_build_object('slug', repeat('a', 97))),
      ('slug missing', good - 'slug'),
      ('payload an array', good || '{"slug": "berita-qa-kedua", "payload": []}'::jsonb),
      ('payload a string', good || '{"slug": "berita-qa-kedua", "payload": "teks"}'::jsonb),
      ('payload too large', good || jsonb_build_object('slug', 'berita-qa-kedua', 'payload', jsonb_build_object('x', repeat('a', 65536)))),
      ('actor of 81 characters', good || jsonb_build_object('slug', 'berita-qa-kedua', 'actor', repeat('a', 81))),
      ('actor blank', good || '{"slug": "berita-qa-kedua", "actor": "   "}'::jsonb),
      ('actor a number', good || '{"slug": "berita-qa-kedua", "actor": 7}'::jsonb)
    ) as t(name, args)
  loop
    r := public.melinda_public_news('create', c.args);
    if r is distinct from invalid then raise exception 'create with %: expected invalid_command, got %', c.name, r; end if;
  end loop;

  -- a draft is not in the feed; get finds it; an unknown id is null
  r := public.melinda_public_news('list_published', '{}');
  if jsonb_array_length(r->'items') is distinct from 0 then raise exception 'a draft reached the feed list: %', r; end if;
  r := public.melinda_public_news('get', jsonb_build_object('id', first_id));
  if r->'news'->>'id' is distinct from first_id::text then raise exception 'get did not return the row: %', r; end if;
  r := public.melinda_public_news('get', '{"id": "00000000-0000-4000-8000-00000000ffff"}');
  if r is distinct from '{"news": null}'::jsonb then raise exception 'get for an unknown id is not null: %', r; end if;
  r := public.melinda_public_news('get', '{"id": "bukan-uuid"}');
  if r is distinct from invalid then raise exception 'get with a malformed id: %', r; end if;

  -- state changes: withdraw needs terbit, publish needs draf or ditarik
  r := public.melinda_public_news('withdraw', jsonb_build_object('id', first_id, 'actor', 'staf-qa'));
  if r is distinct from wrong_state then raise exception 'withdraw on a draft: expected invalid_state, got %', r; end if;
  r := public.melinda_public_news('publish', jsonb_build_object('id', first_id, 'actor', 'penerbit-qa'));
  if r->'news'->>'status' is distinct from 'terbit' or r->'news'->>'publishedBy' is distinct from 'penerbit-qa' then
    raise exception 'publish did not return a published row: %', r;
  end if;
  select published_at into first_published from melinda_private.public_news where id = first_id;
  if first_published is null then raise exception 'publish stored no date'; end if;
  r := public.melinda_public_news('publish', jsonb_build_object('id', first_id, 'actor', 'penerbit-qa'));
  if r is distinct from wrong_state then raise exception 'publish on a published row: expected invalid_state, got %', r; end if;
  r := public.melinda_public_news('list_published', '{}');
  if jsonb_array_length(r->'items') is distinct from 1 or r->'items'->0->>'slug' is distinct from 'berita-qa-pertama' then
    raise exception 'the published row is not in the feed list: %', r;
  end if;

  -- an edit keeps the row published and keeps its date
  r := public.melinda_public_news('update', jsonb_build_object('id', first_id, 'actor', 'editor-qa', 'payload', payload || '{"category": "kesehatan"}'::jsonb));
  if r->'news'->>'status' is distinct from 'terbit' or r->'news'->'payload'->>'category' is distinct from 'kesehatan'
    or r->'news'->>'updatedBy' is distinct from 'editor-qa' then
    raise exception 'update did not return the edited row: %', r;
  end if;
  if (select published_at from melinda_private.public_news where id = first_id) is distinct from first_published then
    raise exception 'an edit changed the publication date';
  end if;

  -- withdraw removes it from the feed; publishing again keeps the first date
  r := public.melinda_public_news('withdraw', jsonb_build_object('id', first_id, 'actor', 'penarik-qa'));
  if r->'news'->>'status' is distinct from 'ditarik' or r->'news'->>'withdrawnBy' is distinct from 'penarik-qa' then
    raise exception 'withdraw did not return a withdrawn row: %', r;
  end if;
  r := public.melinda_public_news('list_published', '{}');
  if jsonb_array_length(r->'items') is distinct from 0 then raise exception 'a withdrawn row is still in the feed list: %', r; end if;
  r := public.melinda_public_news('list', '{}');
  if jsonb_array_length(r->'items') is distinct from 1 then raise exception 'the staff list lost the withdrawn row: %', r; end if;
  r := public.melinda_public_news('create', good);
  if r is distinct from taken then raise exception 'the slug of a withdrawn row was reused: %', r; end if;
  r := public.melinda_public_news('publish', jsonb_build_object('id', first_id, 'actor', 'penerbit-qa'));
  if r->'news'->>'status' is distinct from 'terbit' or r->'news'->'withdrawnAt' is distinct from 'null'::jsonb then
    raise exception 'publishing again did not return a published row: %', r;
  end if;
  if (select published_at from melinda_private.public_news where id = first_id) is distinct from first_published then
    raise exception 'publishing again changed the first publication date';
  end if;

  -- unknown rows
  for c in
    select * from (values
      ('update', jsonb_build_object('id', '00000000-0000-4000-8000-00000000ffff', 'actor', 'staf-qa', 'payload', payload)),
      ('publish', '{"id": "00000000-0000-4000-8000-00000000ffff", "actor": "staf-qa"}'::jsonb),
      ('withdraw', '{"id": "00000000-0000-4000-8000-00000000ffff", "actor": "staf-qa"}'::jsonb)
    ) as t(name, args)
  loop
    r := public.melinda_public_news(c.name, c.args);
    if r is distinct from '{"errorCode": "not_found"}'::jsonb then raise exception '% on an unknown id: expected not_found, got %', c.name, r; end if;
  end loop;

  -- malformed arguments and unknown commands
  for c in
    select * from (values
      ('publish', 'no actor', jsonb_build_object('id', first_id)),
      ('publish', 'actor of 81 characters', jsonb_build_object('id', first_id, 'actor', repeat('a', 81))),
      ('withdraw', 'id not a uuid', '{"id": "bukan-uuid", "actor": "staf-qa"}'::jsonb),
      ('update', 'payload an array', jsonb_build_object('id', first_id, 'actor', 'staf-qa', 'payload', '[]'::jsonb)),
      ('update', 'no payload', jsonb_build_object('id', first_id, 'actor', 'staf-qa')),
      ('list', 'limit 0', '{"limit": 0}'::jsonb),
      ('list', 'limit 201', '{"limit": 201}'::jsonb),
      ('list_published', 'limit 51', '{"limit": 51}'::jsonb),
      ('list_published', 'limit a string', '{"limit": "5"}'::jsonb),
      ('list_published', 'limit fractional', '{"limit": 1.5}'::jsonb),
      ('list', 'args an array', '[]'::jsonb),
      ('bogus', 'unknown command', good),
      ('delete', 'no delete command exists', jsonb_build_object('id', first_id, 'actor', 'staf-qa'))
    ) as t(command, name, args)
  loop
    r := public.melinda_public_news(c.command, c.args);
    if r is distinct from invalid then raise exception '% with %: expected invalid_command, got %', c.command, c.name, r; end if;
  end loop;
  r := public.melinda_public_news(null, good);
  if r is distinct from invalid then raise exception 'NULL command was honored: %', r; end if;
  if (select count(*) from melinda_private.public_news) is distinct from 1 then
    raise exception 'an invalid call changed the row count';
  end if;

  -- audit: every accepted write left one event, in order, with its actor and the text it stored or published
  if (select array_agg(e.action || ':' || e.actor order by e.id) from melinda_private.public_news_events e where e.news_id = first_id)
    is distinct from array['create:staf-qa', 'publish:penerbit-qa', 'update:editor-qa', 'withdraw:penarik-qa', 'publish:penerbit-qa'] then
    raise exception 'the event log does not match the accepted writes: %',
      (select array_agg(e.action || ':' || e.actor order by e.id) from melinda_private.public_news_events e where e.news_id = first_id);
  end if;
  if exists (select 1 from melinda_private.public_news_events e where e.news_id = first_id and e.payload is null)
    or (select e.payload->>'category' from melinda_private.public_news_events e where e.news_id = first_id and e.action = 'update')
      is distinct from 'kesehatan' then
    raise exception 'an event does not carry the text of its write';
  end if;
  if has_table_privilege('service_role', 'melinda_private.public_news_events', 'SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('service_role', 'melinda_private.public_news_retired_slugs', 'SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'service_role can reach the event log or the retired slugs directly';
  end if;

  -- confirmed phrases are recorded; a malformed confirmation is refused
  r := public.melinda_public_news('create', good || '{"slug": "berita-qa-nama", "confirmedNames": ["Ibu Contoh"]}'::jsonb);
  if r->'news'->>'slug' is distinct from 'berita-qa-nama'
    or (select e.confirmed_names from melinda_private.public_news_events e where e.news_id = (r->'news'->>'id')::uuid)
      is distinct from '["Ibu Contoh"]'::jsonb then
    raise exception 'the confirmed phrases were not recorded: %', r;
  end if;
  for c in
    select * from (values
      ('a string', good || '{"slug": "berita-qa-ketiga", "confirmedNames": "Ibu Contoh"}'::jsonb),
      ('a number inside', good || '{"slug": "berita-qa-ketiga", "confirmedNames": [7]}'::jsonb),
      ('21 phrases', good || jsonb_build_object('slug', 'berita-qa-ketiga', 'confirmedNames', (select jsonb_agg('Ibu Contoh ' || g) from generate_series(1, 21) g)))
    ) as t(name, args)
  loop
    r := public.melinda_public_news('create', c.args);
    if r is distinct from invalid then raise exception 'create with confirmedNames as %: expected invalid_command, got %', c.name, r; end if;
  end loop;

  -- erase is for an operator in the SQL Editor only: no API role may run it and the RPC has no such command
  if has_function_privilege('service_role', 'melinda_private.erase_public_news(uuid,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'melinda_private.erase_public_news(uuid,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'melinda_private.erase_public_news(uuid,text,text)', 'EXECUTE') then
    raise exception 'an API role can run erase_public_news';
  end if;
  r := public.melinda_public_news('erase', jsonb_build_object('id', first_id, 'actor', 'staf-qa'));
  if r is distinct from invalid then raise exception 'the RPC accepted an erase command: %', r; end if;

  -- erase removes the row, blanks the text in its events, records who and why, and retires the slug for good
  perform melinda_private.erase_public_news(first_id, 'operator-qa', 'Insiden privasi QA');
  if exists (select 1 from melinda_private.public_news where id = first_id) then raise exception 'erase left the row'; end if;
  if exists (select 1 from melinda_private.public_news_events e where e.news_id = first_id and (e.payload is not null or e.confirmed_names <> '[]'::jsonb)) then
    raise exception 'erase left text in the event log';
  end if;
  if (select e.action || ':' || e.actor || ':' || e.reason from melinda_private.public_news_events e where e.news_id = first_id order by e.id desc limit 1)
    is distinct from 'erase:operator-qa:Insiden privasi QA' then
    raise exception 'erase did not record its own event';
  end if;
  if exists (select 1 from melinda_private.public_news_retired_slugs where slug_sha256 = 'berita-qa-pertama') then
    raise exception 'the retired slug is stored in clear text';
  end if;
  r := public.melinda_public_news('create', good);
  if r is distinct from taken then raise exception 'the slug of an erased row was reused: %', r; end if;
  begin
    perform melinda_private.erase_public_news(first_id, 'operator-qa', 'Insiden privasi QA');
    raise exception 'erasing an unknown id did not fail';
  exception when no_data_found then null;
  end;

  -- the feed list is capped and newest first
  insert into melinda_private.public_news (slug, status, payload, created_by, updated_by, published_by, published_at)
  select 'berita-qa-massal-' || g, 'terbit', payload, 'staf-qa', 'staf-qa', 'staf-qa', first_published + (g || ' minutes')::interval
    from generate_series(1, 60) g;
  r := public.melinda_public_news('list_published', '{}');
  if jsonb_array_length(r->'items') is distinct from 50 or r->'items'->0->>'slug' is distinct from 'berita-qa-massal-60' then
    raise exception 'the feed list is not the newest 50: first %, count %', r->'items'->0->>'slug', jsonb_array_length(r->'items');
  end if;
end $$;
rollback;
