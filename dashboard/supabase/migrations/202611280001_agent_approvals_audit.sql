-- Agent approvals and audit for the dashboard MCP (/api/mcp), Sentraverse Phase 1 §7.4 and §7.6.
-- An approval binds one agent request (requester, tool, resource, request id, payload hash) to one human decision.
-- Consume is atomic, so concurrent calls start one run per lease; a completed approval never runs again, and a stale
-- (lease passed) or refused run can be retaken by the same request until the approval expires. approval_start fences each
-- run: under the approval's row lock it checks the attempt and lease, reads the audit (agent_run_state), and writes the
-- start row, so a run that finished is never repeated and one whose start left no settling row is closed as 'unknown';
-- only a refusal (nothing written) settles a start. approval_complete needs the same attempt and epoch. An 'unknown'
-- approval is reopened (new epoch, a new Director decision) by repeating the same request, unless the audit shows by then
-- that a run finished; the write keeps its request-keyed idempotency. The audit is append-only and holds no payload.
-- Commands: approval_request, approval_decide, approval_consume, approval_start, approval_complete, approval_list, audit_write, audit_list.
-- Executable by service_role only. Additive: no existing object is changed.
begin;

select melinda_private.record_migration('202611280001', '202611280001_agent_approvals_audit');

create table melinda_private.agent_approvals (
  id uuid primary key default gen_random_uuid(),
  requester text not null check (requester ~ '^[a-z][a-z0-9-]{1,39}$'),
  tool text not null check (tool ~ '^[a-z_]{3,60}$'),
  resource text not null check (char_length(resource) between 1 and 160),
  request_id text not null check (request_id ~ '^[A-Za-z0-9._:-]{8,160}$'),
  payload_hash text not null check (payload_hash ~ '^[a-f0-9]{64}$'),
  summary text not null check (char_length(summary) between 1 and 400),
  -- The normalized arguments the Director reviews; the run uses exactly these, not the agent's resubmission.
  review_args jsonb not null default '{}' check (jsonb_typeof(review_args) = 'object' and pg_column_size(review_args) <= 65536),
  -- Runs started (first run, stale-lease retake, retry after failure); at most three.
  attempts integer not null default 0 check (attempts between 0 and 3),
  -- Raised when an 'unknown' approval is reopened; a finished run counts in any epoch, an unsettled start only in its own.
  epoch integer not null default 0 check (epoch between 0 and 20),
  status text not null default 'pending' check (status in ('pending','approved','rejected','consumed','completed','failed','expired')),
  expires_at timestamptz not null,
  decided_by text check (decided_by is null or char_length(decided_by) between 1 and 80),
  decided_at timestamptz,
  consumed_at timestamptz,
  completed_at timestamptz,
  outcome jsonb check (outcome is null or pg_column_size(outcome) <= 2048),
  created_at timestamptz not null default clock_timestamp(),
  unique (requester, request_id),
  -- The requester is an agent id; a human decision can never carry the same name.
  check (decided_by is null or decided_by <> requester)
);
create index agent_approvals_open on melinda_private.agent_approvals (status, created_at desc);

create table melinda_private.mcp_agent_audit (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default clock_timestamp(),
  agent_id text not null check (agent_id ~ '^[a-z][a-z0-9-]{1,39}$'),
  auth_mode text not null check (auth_mode in ('file','master_token','agent_token','director_session')),
  domain text not null check (domain in ('rsia-melinda')),
  request_id text check (request_id is null or char_length(request_id) between 1 and 160),
  tool text not null check (char_length(tool) between 1 and 80),
  authorization_result text not null check (authorization_result in ('allowed','denied','approval_required')),
  approval_id uuid,
  -- 'started': a consequential run began; a start with no later outcome row means the outcome is unknown.
  execution_result text not null check (execution_result in ('ok','failed','partial','not_run','started')),
  verification_result text not null check (verification_result in ('verified','unverified','not_applicable')),
  resource text check (resource is null or char_length(resource) <= 160),
  detail jsonb not null default '{}' check (jsonb_typeof(detail) = 'object' and pg_column_size(detail) <= 2048)
);
create index mcp_agent_audit_recent on melinda_private.mcp_agent_audit (created_at desc);
create index mcp_agent_audit_agent on melinda_private.mcp_agent_audit (agent_id, created_at desc);
-- The run fence reads one approval's rows under its lock on every start; it must not scan the whole audit.
create index mcp_agent_audit_approval on melinda_private.mcp_agent_audit (approval_id, authorization_result) where approval_id is not null;

alter table melinda_private.agent_approvals enable row level security;
alter table melinda_private.mcp_agent_audit enable row level security;
revoke all on melinda_private.agent_approvals from public, anon, authenticated, service_role;
revoke all on melinda_private.mcp_agent_audit from public, anon, authenticated, service_role;

create function melinda_private.agent_approval_json(a melinda_private.agent_approvals)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('id', a.id, 'requester', a.requester, 'tool', a.tool, 'resource', a.resource, 'requestId', a.request_id,
    'payloadHash', a.payload_hash, 'summary', a.summary, 'args', a.review_args, 'attempts', a.attempts, 'epoch', a.epoch, 'status', a.status, 'expiresAt', a.expires_at, 'decidedBy', a.decided_by,
    'decidedAt', a.decided_at, 'consumedAt', a.consumed_at, 'completedAt', a.completed_at, 'outcome', a.outcome, 'createdAt', a.created_at)
$$;
revoke all on function melinda_private.agent_approval_json(melinda_private.agent_approvals) from public, anon, authenticated;

-- How the runs of one approval ended, read from its audit. 'ok', 'partial' or 'failed': a start finished (an ok row, or a
-- final row such as a partial sync) in any epoch, so a reopened approval never repeats a write that landed. 'unknown': a
-- start of this epoch is not settled (only a refusal row, where the tool wrote nothing, settles one). Otherwise 'clear'.
create function melinda_private.agent_run_state(p_approval uuid, p_epoch integer)
returns text language sql stable set search_path = '' as $$
  select coalesce(
    (select case when bool_or(y.execution_result = 'ok') then 'ok' else min(y.execution_result) end
       from melinda_private.mcp_agent_audit y
       where y.approval_id = p_approval and y.authorization_result = 'allowed' and (y.execution_result = 'ok' or y.detail->>'run' = 'final')
       having count(*) > 0),
    case when (select count(*) filter (where y.execution_result = 'started')
               > count(*) filter (where y.execution_result = 'failed' and y.detail->>'run' = 'refused')
          from melinda_private.mcp_agent_audit y
          where y.approval_id = p_approval and y.authorization_result = 'allowed' and y.detail->>'epoch' = p_epoch::text) then 'unknown'
    else 'clear' end)
$$;
revoke all on function melinda_private.agent_run_state(uuid, integer) from public, anon, authenticated;

create function public.melinda_agent_gate(command text, args jsonb)
returns jsonb language plpgsql security definer set search_path = ''
set lock_timeout = '2s' set statement_timeout = '5s'
as $$
declare
  a melinda_private.agent_approvals%rowtype;
  now_at timestamptz;
  ttl integer;
  lease integer;
  approval uuid;
  att integer;
  ep integer;
  run_state text;
  result jsonb;
begin
  begin
    now_at := coalesce((args->>'now')::timestamptz, clock_timestamp());
    approval := (args->>'id')::uuid;
    att := (args->>'attempt')::integer;
    ep := (args->>'epoch')::integer;
  exception when others then
    return jsonb_build_object('errorCode', 'invalid_input');
  end;

  if command = 'approval_request' then
    ttl := coalesce((args->>'ttlSeconds')::integer, 86400);
    if ttl < 60 or ttl > 86400 then return jsonb_build_object('errorCode', 'invalid_input'); end if;
    perform pg_advisory_xact_lock(hashtextextended('agent-approval:' || coalesce(args->>'requester','') || ':' || coalesce(args->>'requestId',''), 0));
    select * into a from melinda_private.agent_approvals x where x.requester = args->>'requester' and x.request_id = args->>'requestId';
    if found then
      if a.tool <> args->>'tool' or a.resource <> args->>'resource' or a.payload_hash <> args->>'payloadHash' then
        return jsonb_build_object('errorCode', 'conflict');
      end if;
      -- A request nobody decided in time lapses here too, by the same rule as the list sweep: a reopened one (epoch > 0)
      -- keeps its unknown outcome and so asks again below, a first one expires.
      if a.status = 'pending' and a.expires_at <= now_at then
        update melinda_private.agent_approvals set
          status = case when epoch > 0 then 'completed' else 'expired' end,
          outcome = case when epoch > 0 then jsonb_build_object('execution', 'unknown') else outcome end
          where id = a.id returning * into a;
      end if;
      -- The same request after an 'unknown' close asks again: a new epoch that needs a new Director decision.
      if a.status = 'completed' and a.outcome->>'execution' = 'unknown' then
        select * into a from melinda_private.agent_approvals x where x.id = a.id for update;
        -- A write that landed after the close (a slow run's ok row) is never asked again: the approval closes as done.
        -- A later ok row still stops the new epoch, because approval_start reads every epoch for it.
        run_state := melinda_private.agent_run_state(a.id, a.epoch);
        if run_state in ('ok','partial','failed') then
          update melinda_private.agent_approvals set outcome = jsonb_build_object('execution', run_state, 'source', 'audit')
            where id = a.id returning * into a;
          return jsonb_build_object('approval', melinda_private.agent_approval_json(a), 'replayed', true);
        end if;
        if a.epoch >= 20 then return jsonb_build_object('errorCode', 'too_many_reopens'); end if;
        perform pg_advisory_xact_lock(hashtextextended('agent-approval-queue:' || coalesce(args->>'requester',''), 0));
        if (select count(*) from melinda_private.agent_approvals x
            where x.requester = args->>'requester' and x.status = 'pending' and x.expires_at > now_at) >= 20 then
          return jsonb_build_object('errorCode', 'too_many_pending');
        end if;
        begin
          update melinda_private.agent_approvals set status = 'pending', epoch = a.epoch + 1, attempts = 0, decided_by = null, decided_at = null,
            consumed_at = null, completed_at = null, outcome = jsonb_build_object('previous', 'unknown'), expires_at = now_at + make_interval(secs => ttl)
            where id = a.id returning * into a;
        exception when check_violation then
          return jsonb_build_object('errorCode', 'invalid_input');
        end;
        return jsonb_build_object('approval', melinda_private.agent_approval_json(a), 'replayed', false, 'reopened', true);
      end if;
      return jsonb_build_object('approval', melinda_private.agent_approval_json(a), 'replayed', true);
    end if;
    -- One agent cannot bury the Director's queue: at most 20 open requests each.
    perform pg_advisory_xact_lock(hashtextextended('agent-approval-queue:' || coalesce(args->>'requester',''), 0));
    if (select count(*) from melinda_private.agent_approvals x
        where x.requester = args->>'requester' and x.status = 'pending' and x.expires_at > now_at) >= 20 then
      return jsonb_build_object('errorCode', 'too_many_pending');
    end if;
    begin
      insert into melinda_private.agent_approvals (requester, tool, resource, request_id, payload_hash, summary, review_args, expires_at, created_at)
      values (args->>'requester', args->>'tool', args->>'resource', args->>'requestId', args->>'payloadHash', btrim(args->>'summary'),
        coalesce(args->'args', '{}'), now_at + make_interval(secs => ttl), now_at)
      returning * into a;
    exception when check_violation or not_null_violation then
      return jsonb_build_object('errorCode', 'invalid_input');
    end;
    return jsonb_build_object('approval', melinda_private.agent_approval_json(a), 'replayed', false);

  elsif command = 'approval_decide' then
    if args->>'decision' not in ('approved','rejected') or coalesce(btrim(args->>'approver'), '') = '' then
      return jsonb_build_object('errorCode', 'invalid_input');
    end if;
    select * into a from melinda_private.agent_approvals x where x.id = approval for update;
    if not found then return jsonb_build_object('errorCode', 'not_found'); end if;
    if a.status = 'pending' and a.expires_at <= now_at then
      -- A reopened request left undecided keeps its unknown outcome, so the same request can ask again.
      update melinda_private.agent_approvals set
        status = case when epoch > 0 then 'completed' else 'expired' end,
        outcome = case when epoch > 0 then jsonb_build_object('execution', 'unknown') else outcome end
        where id = a.id;
      return jsonb_build_object('errorCode', 'expired');
    end if;
    if a.status <> 'pending' then return jsonb_build_object('errorCode', 'conflict'); end if;
    if btrim(args->>'approver') = a.requester then return jsonb_build_object('errorCode', 'self_approval'); end if;
    update melinda_private.agent_approvals set status = args->>'decision', decided_by = btrim(args->>'approver'), decided_at = now_at
      where id = a.id returning * into a;
    return jsonb_build_object('approval', melinda_private.agent_approval_json(a));

  elsif command = 'approval_consume' then
    lease := coalesce((args->>'leaseSeconds')::integer, 300);
    if lease < 30 or lease > 3600 then return jsonb_build_object('errorCode', 'invalid_input'); end if;
    select * into a from melinda_private.agent_approvals x where x.id = approval for update;
    if not found then return jsonb_build_object('errorCode', 'not_found'); end if;
    -- Every binding must match exactly; a different payload, tool, resource, request or requester is a substitution.
    if a.requester is distinct from args->>'requester' or a.tool is distinct from args->>'tool' or a.resource is distinct from args->>'resource'
      or a.request_id is distinct from args->>'requestId' or a.payload_hash is distinct from args->>'payloadHash' then
      return jsonb_build_object('errorCode', 'mismatch');
    end if;
    -- A run in progress keeps its lease. An approval that could start a new run cannot once it has expired, and a run that
    -- keeps failing or dying stops after three starts. Either way it first reads how its last start ended: a finished run
    -- closes as completed and an unsettled one as 'unknown' (which the same request can reopen), never as plain 'expired'.
    if a.status in ('approved','failed') or (a.status = 'consumed' and a.consumed_at <= now_at - make_interval(secs => lease)) then
      if a.expires_at <= now_at or a.attempts >= 3 then
        run_state := melinda_private.agent_run_state(a.id, a.epoch);
        -- Only an unknown close reopens an approval, so a reopened epoch that did not finish still carries that unknown.
        if run_state = 'clear' and a.epoch > 0 then run_state := 'unknown'; end if;
        update melinda_private.agent_approvals set
          status = case when run_state = 'clear' then 'expired' else 'completed' end,
          completed_at = case when run_state = 'clear' then completed_at else now_at end,
          outcome = case when run_state = 'clear' then outcome when run_state = 'unknown' then jsonb_build_object('execution', 'unknown')
            else jsonb_build_object('execution', run_state, 'source', 'audit') end
          where id = a.id returning * into a;
        return jsonb_build_object('consumed', false, 'approval', melinda_private.agent_approval_json(a));
      end if;
      update melinda_private.agent_approvals set status = 'consumed', consumed_at = now_at, completed_at = null, attempts = a.attempts + 1
        where id = a.id returning * into a;
      return jsonb_build_object('consumed', true, 'approval', melinda_private.agent_approval_json(a));
    end if;
    return jsonb_build_object('consumed', false, 'approval', melinda_private.agent_approval_json(a));

  elsif command = 'approval_start' then
    lease := coalesce((args->>'leaseSeconds')::integer, 300);
    if lease < 30 or lease > 3600 or att is null or ep is null then return jsonb_build_object('errorCode', 'invalid_input'); end if;
    select * into a from melinda_private.agent_approvals x where x.id = approval for update;
    if not found then return jsonb_build_object('errorCode', 'not_found'); end if;
    -- Only the run that holds the current epoch and attempt inside its lease may start; a stalled run that lost it cannot.
    if a.status <> 'consumed' or a.request_id is distinct from args->>'requestId' or a.attempts <> att or a.epoch <> ep
      or a.consumed_at <= now_at - make_interval(secs => lease) then
      return jsonb_build_object('state', 'stale', 'approval', melinda_private.agent_approval_json(a));
    end if;
    run_state := melinda_private.agent_run_state(a.id, a.epoch);
    if run_state in ('ok','partial','failed') then
      update melinda_private.agent_approvals set status = 'completed', completed_at = now_at, outcome = jsonb_build_object('execution', run_state, 'source', 'audit')
        where id = a.id returning * into a;
      return jsonb_build_object('state', 'done', 'approval', melinda_private.agent_approval_json(a));
    end if;
    if run_state = 'unknown' then
      update melinda_private.agent_approvals set status = 'completed', completed_at = now_at, outcome = jsonb_build_object('execution', 'unknown')
        where id = a.id returning * into a;
      return jsonb_build_object('state', 'unknown', 'approval', melinda_private.agent_approval_json(a));
    end if;
    begin
      insert into melinda_private.mcp_agent_audit (agent_id, auth_mode, domain, request_id, tool, authorization_result, approval_id,
        execution_result, verification_result, resource, detail)
      values (a.requester, args->>'authMode', args->>'domain', a.request_id, a.tool, 'allowed', a.id, 'started', 'not_applicable', a.resource,
        jsonb_build_object('stage', 'start', 'epoch', a.epoch, 'attempt', a.attempts));
    exception when check_violation or not_null_violation then
      return jsonb_build_object('errorCode', 'invalid_input');
    end;
    return jsonb_build_object('state', 'start', 'approval', melinda_private.agent_approval_json(a));

  elsif command = 'approval_complete' then
    if args->>'result' not in ('completed','failed') then return jsonb_build_object('errorCode', 'invalid_input'); end if;
    select * into a from melinda_private.agent_approvals x where x.id = approval for update;
    if not found then return jsonb_build_object('errorCode', 'not_found'); end if;
    -- A run that lost its attempt to a retake cannot close the newer run's approval.
    if a.status <> 'consumed' or a.request_id is distinct from args->>'requestId' or a.attempts is distinct from att or a.epoch is distinct from ep then
      return jsonb_build_object('errorCode', 'conflict');
    end if;
    begin
      update melinda_private.agent_approvals set status = args->>'result', completed_at = now_at, outcome = coalesce(args->'outcome', '{}')
        where id = a.id returning * into a;
    exception when check_violation then
      return jsonb_build_object('errorCode', 'invalid_input');
    end;
    return jsonb_build_object('approval', melinda_private.agent_approval_json(a));

  elsif command = 'approval_list' then
    -- Requests nobody decided in time leave the queue; a reopened one keeps its unknown outcome.
    update melinda_private.agent_approvals set
      status = case when epoch > 0 then 'completed' else 'expired' end,
      outcome = case when epoch > 0 then jsonb_build_object('execution', 'unknown') else outcome end
      where status = 'pending' and expires_at <= now_at;
    select coalesce(jsonb_agg(melinda_private.agent_approval_json(x) order by x.created_at desc), '[]') into result
    from (select * from melinda_private.agent_approvals y
          where (args->>'status' is null or y.status = args->>'status')
          order by y.created_at desc limit least(greatest(coalesce((args->>'limit')::integer, 50), 1), 200)) x;
    return jsonb_build_object('approvals', result);

  elsif command = 'audit_write' then
    begin
      insert into melinda_private.mcp_agent_audit (agent_id, auth_mode, domain, request_id, tool, authorization_result, approval_id,
        execution_result, verification_result, resource, detail)
      values (args->>'agentId', args->>'authMode', args->>'domain', args->>'requestId', args->>'tool', args->>'authorization',
        (args->>'approvalId')::uuid, args->>'execution', args->>'verification', args->>'resource', coalesce(args->'detail', '{}'))
      returning jsonb_build_object('id', id, 'createdAt', created_at) into result;
    exception when check_violation or not_null_violation or invalid_text_representation then
      return jsonb_build_object('errorCode', 'invalid_input');
    end;
    return jsonb_build_object('audit', result);

  elsif command = 'audit_list' then
    select coalesce(jsonb_agg(row_to_json(x)::jsonb order by x.id desc), '[]') into result
    from (select * from melinda_private.mcp_agent_audit y
          where (args->>'agentId' is null or y.agent_id = args->>'agentId')
            and (approval is null or y.approval_id = approval)
            and (args->>'authorization' is null or y.authorization_result = args->>'authorization')
          order by y.id desc limit least(greatest(coalesce((args->>'limit')::integer, 50), 1), 200)) x;
    return jsonb_build_object('entries', result);
  end if;

  return jsonb_build_object('errorCode', 'invalid_command');
end;
$$;

revoke all on function public.melinda_agent_gate(text, jsonb) from public, anon, authenticated;
grant execute on function public.melinda_agent_gate(text, jsonb) to service_role;
comment on function public.melinda_agent_gate(text, jsonb) is 'Server-only approvals and audit for agent MCP calls. Never expose the Supabase secret key to a browser or Bot.';

commit;
