-- Public news: items that staff write in the dashboard and publish for the hospital website.
-- A separate content type from the internal `news_edition` of the Director, which stays internal.
-- The staff routes validate the content in TypeScript; this function enforces the storage
-- boundary (slug, status vocabulary, state changes, size) and is executable by service_role only.
-- No API command deletes a row or changes a slug. Every accepted write appends an event with its
-- actor and text, so what was public, when and by whom can be reconstructed. For a privacy
-- incident an operator runs melinda_private.erase_public_news in the SQL Editor: it deletes the
-- row, blanks the text in its events and retires the slug by hash, so a slug is never reused.
-- Apply in the Supabase SQL Editor; the agent has no database access.
begin;

select melinda_private.record_migration('202611300001', '202611300001_public_news');

create table melinda_private.public_news (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) between 3 and 96),
  status text not null default 'draf' check (status in ('draf', 'terbit', 'ditarik')),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 65536),
  created_by text not null check (length(created_by) between 1 and 80),
  created_at timestamptz not null default clock_timestamp(),
  updated_by text not null check (length(updated_by) between 1 and 80),
  updated_at timestamptz not null default clock_timestamp(),
  published_by text check (published_by is null or length(published_by) between 1 and 80),
  published_at timestamptz,
  withdrawn_by text check (withdrawn_by is null or length(withdrawn_by) between 1 and 80),
  withdrawn_at timestamptz,
  check (status <> 'terbit' or published_at is not null)
);
create index public_news_published_idx on melinda_private.public_news (published_at desc, id) where status = 'terbit';
create index public_news_updated_idx on melinda_private.public_news (updated_at desc, id);
alter table melinda_private.public_news enable row level security;
revoke all on melinda_private.public_news from public, anon, authenticated, service_role;

-- Append-only: written inside melinda_public_news and erase_public_news, never through the API.
-- No foreign key, so the events of an erased row stay (without their text).
create table melinda_private.public_news_events (
  id bigint generated always as identity primary key,
  news_id uuid not null,
  action text not null check (action in ('create', 'update', 'publish', 'withdraw', 'erase')),
  actor text not null check (length(actor) between 1 and 80),
  at timestamptz not null default clock_timestamp(),
  payload jsonb check (payload is null or jsonb_typeof(payload) = 'object'),
  confirmed_names jsonb not null default '[]'::jsonb check (jsonb_typeof(confirmed_names) = 'array'),
  reason text check (reason is null or length(reason) between 1 and 200)
);
create index public_news_events_news_idx on melinda_private.public_news_events (news_id, id);
alter table melinda_private.public_news_events enable row level security;
revoke all on melinda_private.public_news_events from public, anon, authenticated, service_role;

-- Slugs of erased rows, by SHA-256 only, so an erased name is not kept in clear text.
create table melinda_private.public_news_retired_slugs (
  slug_sha256 text primary key check (slug_sha256 ~ '^[0-9a-f]{64}$'),
  retired_at timestamptz not null default clock_timestamp()
);
alter table melinda_private.public_news_retired_slugs enable row level security;
revoke all on melinda_private.public_news_retired_slugs from public, anon, authenticated, service_role;

create function melinda_private.public_news_json(r melinda_private.public_news)
returns jsonb language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', (r).id, 'slug', (r).slug, 'status', (r).status, 'payload', (r).payload,
    'createdBy', (r).created_by, 'createdAt', (r).created_at,
    'updatedBy', (r).updated_by, 'updatedAt', (r).updated_at,
    'publishedBy', (r).published_by, 'publishedAt', (r).published_at,
    'withdrawnBy', (r).withdrawn_by, 'withdrawnAt', (r).withdrawn_at);
$$;
revoke all on function melinda_private.public_news_json(melinda_private.public_news) from public, anon, authenticated, service_role;

create function public.melinda_public_news(command text, args jsonb)
returns jsonb language plpgsql security definer set search_path = ''
set lock_timeout = '1s' set statement_timeout = '5s'
as $$
declare
  invalid constant jsonb := jsonb_build_object('errorCode', 'invalid_command');
  v_slug text;
  v_payload jsonb;
  v_actor text;
  v_id uuid;
  v_limit integer;
  v_row melinda_private.public_news%rowtype;
  v_confirmed jsonb;
  result jsonb;
begin
  if command is null or jsonb_typeof(args) is distinct from 'object' then
    return invalid;
  end if;

  -- Phrases staff confirmed are not a patient (create, update, publish): at most 20 strings of 120 characters.
  v_confirmed := coalesce(args->'confirmedNames', '[]'::jsonb);
  if jsonb_typeof(v_confirmed) is distinct from 'array'
    or jsonb_array_length(v_confirmed) > 20
    or exists (select 1 from jsonb_array_elements(v_confirmed) e where jsonb_typeof(e) <> 'string' or length(e #>> '{}') > 120) then
    return invalid;
  end if;

  if command in ('list', 'list_published') then
    v_limit := case command when 'list' then 200 else 50 end;
    if args ? 'limit' then
      if jsonb_typeof(args->'limit') is distinct from 'number' then
        return invalid;
      end if;
      if (args->>'limit')::numeric not between 1 and v_limit
        or (args->>'limit')::numeric <> trunc((args->>'limit')::numeric) then
        return invalid;
      end if;
      v_limit := (args->>'limit')::integer;
    end if;
    if command = 'list' then
      select coalesce(jsonb_agg(s.item order by s.position), '[]'::jsonb) into result
        from (
          select melinda_private.public_news_json(n) as item,
                 row_number() over (order by n.updated_at desc, n.id) as position
            from melinda_private.public_news n
           order by n.updated_at desc, n.id
           limit v_limit
        ) s;
    else
      select coalesce(jsonb_agg(s.item order by s.position), '[]'::jsonb) into result
        from (
          select melinda_private.public_news_json(n) as item,
                 row_number() over (order by n.published_at desc, n.id) as position
            from melinda_private.public_news n
           where n.status = 'terbit'
           order by n.published_at desc, n.id
           limit v_limit
        ) s;
    end if;
    return jsonb_build_object('items', result);
  end if;

  if command = 'create' then
    if jsonb_typeof(args->'slug') is distinct from 'string'
      or jsonb_typeof(args->'payload') is distinct from 'object'
      or jsonb_typeof(args->'actor') is distinct from 'string' then
      return invalid;
    end if;
    v_slug := args->>'slug';
    v_payload := args->'payload';
    v_actor := btrim(args->>'actor');
    if v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$'
      or length(v_slug) not between 3 and 96
      or octet_length(v_payload::text) > 65536
      or length(v_actor) not between 1 and 80 then
      return invalid;
    end if;
    if exists (select 1 from melinda_private.public_news_retired_slugs
                where slug_sha256 = encode(sha256(convert_to(v_slug, 'UTF8')), 'hex')) then
      return jsonb_build_object('errorCode', 'slug_taken');
    end if;
    begin
      insert into melinda_private.public_news (slug, payload, created_by, updated_by)
      values (v_slug, v_payload, v_actor, v_actor)
      returning * into v_row;
    exception when unique_violation then
      return jsonb_build_object('errorCode', 'slug_taken');
    end;
    insert into melinda_private.public_news_events (news_id, action, actor, payload, confirmed_names)
    values (v_row.id, 'create', v_actor, v_payload, v_confirmed);
    return jsonb_build_object('news', melinda_private.public_news_json(v_row));
  end if;

  if command not in ('update', 'publish', 'withdraw', 'get') then
    return invalid;
  end if;

  if jsonb_typeof(args->'id') is distinct from 'string' then
    return invalid;
  end if;
  begin
    v_id := (args->>'id')::uuid;
  exception when others then
    return invalid;
  end;

  if command = 'get' then
    select * into v_row from melinda_private.public_news where id = v_id;
    if not found then
      return jsonb_build_object('news', null);
    end if;
    return jsonb_build_object('news', melinda_private.public_news_json(v_row));
  end if;

  if jsonb_typeof(args->'actor') is distinct from 'string' then
    return invalid;
  end if;
  v_actor := btrim(args->>'actor');
  if length(v_actor) not between 1 and 80 then
    return invalid;
  end if;

  if command = 'update' then
    if jsonb_typeof(args->'payload') is distinct from 'object' then
      return invalid;
    end if;
    v_payload := args->'payload';
    if octet_length(v_payload::text) > 65536 then
      return invalid;
    end if;
    update melinda_private.public_news
       set payload = v_payload, updated_by = v_actor, updated_at = clock_timestamp()
     where id = v_id
    returning * into v_row;
  elsif command = 'publish' then
    -- An item published before keeps its first date.
    update melinda_private.public_news
       set status = 'terbit', published_at = coalesce(published_at, clock_timestamp()), published_by = v_actor,
           withdrawn_by = null, withdrawn_at = null, updated_by = v_actor, updated_at = clock_timestamp()
     where id = v_id and status in ('draf', 'ditarik')
    returning * into v_row;
  else
    update melinda_private.public_news
       set status = 'ditarik', withdrawn_by = v_actor, withdrawn_at = clock_timestamp(),
           updated_by = v_actor, updated_at = clock_timestamp()
     where id = v_id and status = 'terbit'
    returning * into v_row;
  end if;

  if not found then
    if exists (select 1 from melinda_private.public_news where id = v_id) then
      return jsonb_build_object('errorCode', 'invalid_state');
    end if;
    return jsonb_build_object('errorCode', 'not_found');
  end if;
  insert into melinda_private.public_news_events (news_id, action, actor, payload, confirmed_names)
  values (v_row.id, command, v_actor, v_row.payload, case when command = 'withdraw' then '[]'::jsonb else v_confirmed end);
  return jsonb_build_object('news', melinda_private.public_news_json(v_row));
end;
$$;

revoke all on function public.melinda_public_news(text, jsonb) from public, anon, authenticated;
grant execute on function public.melinda_public_news(text, jsonb) to service_role;

-- Privacy incident only, run by an operator in the SQL Editor: deletes the row, blanks the text
-- and confirmed phrases in its events, records who erased it and why (the reason must name no
-- patient), and retires its slug by hash. No API role may execute it.
create function melinda_private.erase_public_news(p_id uuid, p_actor text, p_reason text)
returns void language plpgsql set search_path = ''
set lock_timeout = '1s' set statement_timeout = '5s'
as $$
declare
  v_slug text;
begin
  if p_id is null
    or length(btrim(coalesce(p_actor, ''))) not between 1 and 80
    or length(btrim(coalesce(p_reason, ''))) not between 1 and 200 then
    raise exception 'erase_public_news needs an id, an actor (1-80 characters) and a reason (1-200 characters)'
      using errcode = '22023';
  end if;
  delete from melinda_private.public_news where id = p_id returning slug into v_slug;
  if not found then
    raise exception 'public news % not found', p_id using errcode = 'P0002';
  end if;
  insert into melinda_private.public_news_retired_slugs (slug_sha256)
  values (encode(sha256(convert_to(v_slug, 'UTF8')), 'hex'))
  on conflict do nothing;
  update melinda_private.public_news_events set payload = null, confirmed_names = '[]'::jsonb where news_id = p_id;
  insert into melinda_private.public_news_events (news_id, action, actor, reason)
  values (p_id, 'erase', btrim(p_actor), btrim(p_reason));
end;
$$;
revoke all on function melinda_private.erase_public_news(uuid, text, text) from public, anon, authenticated, service_role;

commit;
