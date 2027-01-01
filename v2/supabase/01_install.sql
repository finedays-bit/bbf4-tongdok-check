-- =====================================================================
-- 성경통독 체크표 v2 — Supabase(Postgres) 설치 스크립트
--
-- 사용법: Supabase 대시보드 → SQL Editor → 이 파일 전체를 붙여넣고 Run.
--         여러 번 실행해도 안전합니다(데이터는 지우지 않고 함수만 새로 만듭니다).
--
-- 구조
--   app 스키마    : 실제 표(기수·파트·조·조원·계정·세션·기록). 외부(API)에서 직접 접근 불가.
--   public 스키마 : tk_ 로 시작하는 함수만 공개. 모든 읽기/쓰기는 이 함수를 거치며,
--                   함수 안에서 로그인 토큰과 역할(조장/파트장/간부)을 검사합니다.
--
-- 역할
--   leader : 본인 조 체크(+ 기수 설정에 따라 조원 상태 변경)
--   part   : 담당 파트 조회·체크/명단 수정·조장 비밀번호 초기화
--   exec   : 전체 파트 조회·수정·분석, 명단 업로드, 계정 발급, 기수 관리
--   super  : exec 권한 + 간부 계정 관리
-- =====================================================================

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists app;
revoke all on schema app from public;

do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = r) then
      execute format('revoke all on schema app from %I', r);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 표
-- ---------------------------------------------------------------------

-- 기수. schedule = [{ "t": "창세기 1-9", "s": 0 }, ...]  (s=1 이면 쉬는 날/주일), 배열 순서 = 1일차부터
create table if not exists app.cohorts (
  id            int generated always as identity primary key,
  name          text not null unique,
  code_prefix   text not null default '',
  start_date    date not null,
  total_days    int  not null check (total_days between 1 and 400),
  schedule      jsonb not null,
  is_active     boolean not null default false,
  leader_can_set_status boolean not null default true,
  created_at    timestamptz not null default now()
);
create unique index if not exists cohorts_one_active on app.cohorts (is_active) where is_active;

create table if not exists app.parts (
  id         int generated always as identity primary key,
  cohort_id  int not null references app.cohorts (id) on delete cascade,
  no         int not null check (no between 1 and 999),
  name       text not null default '',
  unique (cohort_id, no)
);

create table if not exists app.groups (
  id       int generated always as identity primary key,
  part_id  int not null references app.parts (id) on delete cascade,
  no       int not null check (no between 1 and 999),
  code     text not null default '',
  unique (part_id, no)
);

-- 조원. checks = '0'/'1' 문자열(길이 = 기수 total_days). n번째 글자 = n일차 체크 여부.
-- status: active(참여 중) / dropped(중도 포기) / unknown(미확인)
create table if not exists app.members (
  id          bigint generated always as identity primary key,
  cohort_id   int not null references app.cohorts (id) on delete cascade,
  group_id    int not null references app.groups (id) on delete cascade,
  seq         int not null default 0,
  code        text not null default '',
  name        text not null default '',
  is_leader   boolean not null default false,
  status      text not null default 'unknown' check (status in ('active', 'dropped', 'unknown')),
  dropped_day int,
  checks      text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists members_group on app.members (group_id);
create unique index if not exists members_code on app.members (cohort_id, code) where code <> '';

-- 계정. 자리(파트 번호·조 번호)에 묶이며 기수가 바뀌어도 그대로 씁니다.
create table if not exists app.accounts (
  id            int generated always as identity primary key,
  login_id      text not null unique check (login_id = lower(login_id) and login_id ~ '^[a-z0-9._-]{3,30}$'),
  pw_hash       text not null,
  role          text not null check (role in ('leader', 'part', 'exec', 'super')),
  part_no       int,
  group_no      int,
  name          text not null default '',
  must_change   boolean not null default true,
  is_active     boolean not null default true,
  fail_count    int not null default 0,
  locked_until  timestamptz,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz,
  check (role <> 'leader' or (part_no is not null and group_no is not null)),
  check (role <> 'part' or part_no is not null)
);

create table if not exists app.sessions (
  token_hash  bytea primary key,
  account_id  int not null references app.accounts (id) on delete cascade,
  created_at  timestamptz not null default now(),
  seen_at     timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index if not exists sessions_account on app.sessions (account_id);

-- 기록(누가 언제 무엇을 바꿨는지)
create table if not exists app.logs (
  id        bigint generated always as identity primary key,
  at        timestamptz not null default now(),
  login_id  text,
  action    text not null,
  detail    jsonb,
  ip        text
);
create index if not exists logs_at on app.logs (at desc);

-- 방어선 하나 더: 혹시 app 스키마가 API에 노출되더라도 행 단위 보안으로 전부 차단
alter table app.cohorts  enable row level security;
alter table app.parts    enable row level security;
alter table app.groups   enable row level security;
alter table app.members  enable row level security;
alter table app.accounts enable row level security;
alter table app.sessions enable row level security;
alter table app.logs     enable row level security;

-- ---------------------------------------------------------------------
-- 내부 도우미 (app 스키마 — 외부에서 호출 불가)
-- ---------------------------------------------------------------------

-- HTTP 상태코드를 지정해 오류를 낸다 (PostgREST 가 PT### 을 HTTP ### 로 바꿔 줌)
create or replace function app.fail(p_status int, p_msg text) returns void
language plpgsql as $$
begin
  raise exception using errcode = 'PT' || p_status::text, message = p_msg;
end $$;

create or replace function app.client_ip() returns text
language plpgsql stable as $$
declare h text;
begin
  h := current_setting('request.headers', true);
  if h is null or h = '' then return null; end if;
  return left(split_part(coalesce(h::json ->> 'x-forwarded-for', ''), ',', 1), 60);
exception when others then
  return null;
end $$;

create or replace function app.log(p_login text, p_action text, p_detail jsonb) returns void
language sql security definer set search_path = app, pg_temp as $$
  insert into app.logs (login_id, action, detail, ip) values (p_login, p_action, p_detail, app.client_ip());
$$;

-- 토큰 → 계정. 유효하지 않으면 401.
-- 임시 비밀번호를 아직 바꾸지 않은 계정은 p_allow_temp 를 준 함수(내 정보·비밀번호 변경)만 쓸 수 있다
drop function if exists app.auth(text);
create or replace function app.auth(p_token text, p_allow_temp boolean default false) returns app.accounts
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  s app.sessions;
  a app.accounts;
begin
  if p_token is null or length(p_token) < 32 then
    perform app.fail(401, '로그인이 필요합니다');
  end if;
  select * into s from app.sessions
   where token_hash = digest(p_token, 'sha256') and expires_at > now();
  if not found then
    perform app.fail(401, '로그인이 만료되었습니다. 다시 로그인해 주세요');
  end if;
  select * into a from app.accounts where id = s.account_id and is_active;
  if not found then
    perform app.fail(401, '사용할 수 없는 계정입니다');
  end if;
  if a.must_change and not p_allow_temp then
    perform app.fail(403, '먼저 새 비밀번호를 정해 주세요');
  end if;
  if s.seen_at < now() - interval '30 minutes' then
    update app.sessions set seen_at = now(), expires_at = now() + interval '60 days'
     where token_hash = s.token_hash;
  end if;
  return a;
end $$;

create or replace function app.is_exec(a app.accounts) returns boolean
language sql immutable as $$ select a.role in ('exec', 'super') $$;

-- 조회 가능 범위: 조장=본인 조, 파트장=담당 파트, 간부=전체
create or replace function app.can_see(a app.accounts, p_part_no int, p_group_no int) returns boolean
language sql immutable as $$
  select coalesce(case a.role
    when 'leader' then a.part_no = p_part_no and a.group_no = p_group_no
    when 'part'   then a.part_no = p_part_no
    else true end, false)
$$;

-- 기수 결정: 간부는 지난 기수도 열 수 있고, 그 외는 항상 진행 중인 기수
create or replace function app.pick_cohort(a app.accounts, p_cohort_id int) returns app.cohorts
language plpgsql security definer set search_path = app, pg_temp as $$
declare c app.cohorts;
begin
  if p_cohort_id is not null and app.is_exec(a) then
    select * into c from app.cohorts where id = p_cohort_id;
  else
    select * into c from app.cohorts where is_active;
  end if;
  if not found then
    perform app.fail(404, '진행 중인 기수가 없습니다');
  end if;
  return c;
end $$;

create or replace function app.temp_password() returns text
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  abc constant text := 'abcdefghjkmnpqrstuvwxyz23456789';
  b bytea := gen_random_bytes(8);
  r text := '';
begin
  for i in 0..7 loop
    r := r || substr(abc, (get_byte(b, i) % length(abc)) + 1, 1);
  end loop;
  return r;
end $$;

create or replace function app.me_json(a app.accounts) returns jsonb
language sql immutable as $$
  select jsonb_build_object('login_id', a.login_id, 'role', a.role, 'part_no', a.part_no,
                            'group_no', a.group_no, 'name', a.name, 'must_change', a.must_change)
$$;

create or replace function app.member_json(m app.members) returns jsonb
language sql immutable as $$
  select jsonb_build_object('id', m.id, 'seq', m.seq, 'code', m.code, 'name', m.name,
                            'leader', m.is_leader, 'status', m.status, 'dd', m.dropped_day, 'c', m.checks)
$$;

create or replace function app.group_json(p_group_id int) returns jsonb
language sql stable security definer set search_path = app, pg_temp as $$
  select jsonb_build_object(
    'no', g.no, 'code', g.code,
    'members', coalesce((select jsonb_agg(app.member_json(m) order by m.seq, m.id)
                           from app.members m where m.group_id = g.id), '[]'::jsonb))
    from app.groups g where g.id = p_group_id
$$;

-- 두 자리로 채우되 100 이상은 자르지 않는다(lpad 는 길면 잘라 버림)
create or replace function app.pad2(n int) returns text
language sql immutable as $$
  select case when n > 99 then n::text else lpad(n::text, 2, '0') end
$$;

-- 고유번호 자동 생성: 기수접두 + 파트(2) + 조(2) + 순번(2)
create or replace function app.auto_code(p_prefix text, p_part int, p_group int, p_seq int) returns text
language sql immutable as $$
  select p_prefix || app.pad2(p_part) || app.pad2(p_group) || app.pad2(p_seq)
$$;

-- 파트·조가 없으면 만들고 조 id 를 돌려준다
create or replace function app.ensure_group(p_cohort app.cohorts, p_part_no int, p_group_no int,
                                            p_part_name text default null, p_group_code text default null)
returns int
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  v_part int;
  v_group int;
begin
  if p_part_no is null or p_group_no is null or p_part_no < 1 or p_group_no < 1 then
    perform app.fail(400, '파트 번호와 조 번호가 필요합니다');
  end if;
  select id into v_part from app.parts where cohort_id = p_cohort.id and no = p_part_no;
  if not found then
    insert into app.parts (cohort_id, no, name)
    values (p_cohort.id, p_part_no, coalesce(nullif(trim(p_part_name), ''), p_part_no || '파트'))
    returning id into v_part;
  elsif nullif(trim(p_part_name), '') is not null then
    update app.parts set name = trim(p_part_name) where id = v_part and name <> trim(p_part_name);
  end if;
  select id into v_group from app.groups where part_id = v_part and no = p_group_no;
  if not found then
    insert into app.groups (part_id, no, code)
    values (v_part, p_group_no,
            coalesce(nullif(trim(p_group_code), ''),
                     p_cohort.code_prefix || app.pad2(p_part_no) || app.pad2(p_group_no)))
    returning id into v_group;
  elsif nullif(trim(p_group_code), '') is not null then
    update app.groups set code = trim(p_group_code) where id = v_group and code <> trim(p_group_code);
  end if;
  return v_group;
end $$;

-- 계정 하나 만들기(이미 있으면 null). 초기 비밀번호를 돌려준다
create or replace function app.make_account(p_login text, p_role text, p_part int, p_group int, p_name text)
returns text
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare pw text;
begin
  if exists (select 1 from app.accounts where login_id = lower(trim(p_login))) then
    return null;
  end if;
  pw := app.temp_password();
  insert into app.accounts (login_id, pw_hash, role, part_no, group_no, name)
  values (lower(trim(p_login)), crypt(pw, gen_salt('bf', 8)), p_role, p_part, p_group, left(coalesce(p_name, ''), 40));
  return pw;
end $$;

-- 최초 관리자 만들기: 설치 직후 SQL Editor 에서 한 번만 실행
--   select app.bootstrap_super('admin', '원하는비밀번호');
create or replace function app.bootstrap_super(p_login text, p_password text) returns text
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
begin
  if length(coalesce(p_password, '')) < 8 then
    raise exception '비밀번호는 8자 이상이어야 합니다';
  end if;
  insert into app.accounts (login_id, pw_hash, role, name, must_change)
  values (lower(trim(p_login)), crypt(p_password, gen_salt('bf', 10)), 'super', '최고 관리자', false)
  on conflict (login_id) do update
    set pw_hash = excluded.pw_hash, role = 'super', is_active = true, fail_count = 0, locked_until = null;
  return '최고 관리자 계정 준비 완료: ' || lower(trim(p_login));
end $$;

-- ---------------------------------------------------------------------
-- 공개 API (public.tk_*)
-- ---------------------------------------------------------------------

-- 로그인. 실패 횟수를 남겨야 하므로 오류를 던지지 않고 { ok:false } 로 답한다
create or replace function public.tk_login(p_login_id text, p_password text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  a app.accounts;
  v_token text;
begin
  select * into a from app.accounts where login_id = lower(trim(coalesce(p_login_id, ''))) for update;
  if not found or not a.is_active then
    -- 없는 아이디도 비슷한 시간이 걸리게 해서 아이디 존재 여부를 추측하기 어렵게 한다
    perform crypt(coalesce(p_password, ''), gen_salt('bf', 8));
    return jsonb_build_object('ok', false, 'error', '아이디 또는 비밀번호가 올바르지 않습니다');
  end if;
  if a.locked_until is not null and a.locked_until > now() then
    return jsonb_build_object('ok', false, 'error', '로그인 시도가 너무 많습니다. 1분 뒤에 다시 해 주세요');
  end if;
  if a.locked_until is not null then
    -- 잠금 시간이 지났으면 횟수를 처음부터 다시 센다
    a.fail_count := 0;
  end if;
  if a.pw_hash = crypt(coalesce(p_password, ''), a.pw_hash) then
    update app.accounts set fail_count = 0, locked_until = null, last_login_at = now() where id = a.id;
    v_token := encode(gen_random_bytes(32), 'hex');
    insert into app.sessions (token_hash, account_id, expires_at)
    values (digest(v_token, 'sha256'), a.id, now() + interval '60 days');
    delete from app.sessions where expires_at < now();
    perform app.log(a.login_id, 'login', null);
    return jsonb_build_object('ok', true, 'token', v_token, 'me', app.me_json(a));
  end if;
  update app.accounts
     set fail_count = a.fail_count + 1,
         locked_until = case when a.fail_count + 1 >= 10 then now() + interval '1 minute' else null end
   where id = a.id;
  return jsonb_build_object('ok', false, 'error', '아이디 또는 비밀번호가 올바르지 않습니다');
end $$;

create or replace function public.tk_logout(p_token text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
begin
  delete from app.sessions where token_hash = digest(coalesce(p_token, ''), 'sha256');
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.tk_change_password(p_token text, p_old text, p_new text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare a app.accounts := app.auth(p_token, true);
begin
  if a.pw_hash <> crypt(coalesce(p_old, ''), a.pw_hash) then
    perform app.fail(400, '현재 비밀번호가 올바르지 않습니다');
  end if;
  if length(coalesce(p_new, '')) < 8 then
    perform app.fail(400, '새 비밀번호는 8자 이상이어야 합니다');
  end if;
  if lower(p_new) = a.login_id or p_new = p_old then
    perform app.fail(400, '아이디와 같거나 기존과 같은 비밀번호는 쓸 수 없습니다');
  end if;
  update app.accounts set pw_hash = crypt(p_new, gen_salt('bf', 10)), must_change = false where id = a.id;
  delete from app.sessions where account_id = a.id and token_hash <> digest(p_token, 'sha256');
  perform app.log(a.login_id, 'change_password', null);
  return jsonb_build_object('ok', true);
end $$;

-- 내 정보 + 기수(진도표) + 내가 볼 수 있는 파트/조 목록
create or replace function public.tk_me(p_token text, p_cohort_id int default null) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token, true);
  c app.cohorts;
  v_parts jsonb;
  v_cohorts jsonb := '[]'::jsonb;
begin
  if a.must_change then
    return jsonb_build_object('me', app.me_json(a), 'cohort', null, 'cohorts', '[]'::jsonb, 'parts', '[]'::jsonb);
  end if;
  if app.is_exec(a) then
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'active', is_active,
                                                 'start_date', start_date, 'total_days', total_days)
                              order by start_date desc), '[]'::jsonb)
      into v_cohorts from app.cohorts;
    if not exists (select 1 from app.cohorts where is_active)
       and (p_cohort_id is null or not exists (select 1 from app.cohorts where id = p_cohort_id)) then
      return jsonb_build_object('me', app.me_json(a), 'cohort', null, 'cohorts', v_cohorts, 'parts', '[]'::jsonb);
    end if;
  end if;
  c := app.pick_cohort(a, p_cohort_id);
  select coalesce(jsonb_agg(jsonb_build_object(
           'no', p.no, 'name', p.name,
           'groups', coalesce((select jsonb_agg(jsonb_build_object('no', g.no, 'code', g.code) order by g.no)
                                 from app.groups g
                                where g.part_id = p.id and app.can_see(a, p.no, g.no)), '[]'::jsonb))
           order by p.no), '[]'::jsonb)
    into v_parts
    from app.parts p
   where p.cohort_id = c.id and (a.role not in ('leader', 'part') or p.no = a.part_no);
  return jsonb_build_object(
    'me', app.me_json(a),
    'cohort', jsonb_build_object('id', c.id, 'name', c.name, 'code_prefix', c.code_prefix,
                                 'start_date', c.start_date, 'total_days', c.total_days,
                                 'schedule', c.schedule, 'active', c.is_active,
                                 'leader_can_set_status', c.leader_can_set_status),
    'cohorts', v_cohorts,
    'parts', v_parts);
end $$;

-- 조 하나(조원·체크 포함)
create or replace function public.tk_get_group(p_token text, p_part_no int, p_group_no int,
                                               p_cohort_id int default null) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  c app.cohorts := app.pick_cohort(a, p_cohort_id);
  v_gid int;
begin
  if not app.can_see(a, p_part_no, p_group_no) then
    perform app.fail(403, '이 조를 볼 권한이 없습니다');
  end if;
  select g.id into v_gid from app.groups g join app.parts p on p.id = g.part_id
   where p.cohort_id = c.id and p.no = p_part_no and g.no = p_group_no;
  if not found then
    perform app.fail(404, '조를 찾을 수 없습니다');
  end if;
  return jsonb_build_object('part_no', p_part_no, 'group', app.group_json(v_gid));
end $$;

-- 파트 하나(모든 조·조원·체크 포함) — 파트장·간부
create or replace function public.tk_get_part(p_token text, p_part_no int, p_cohort_id int default null)
returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  c app.cohorts := app.pick_cohort(a, p_cohort_id);
  p app.parts;
begin
  if a.role = 'leader' or not app.can_see(a, p_part_no, null) then
    perform app.fail(403, '이 파트를 볼 권한이 없습니다');
  end if;
  select * into p from app.parts where cohort_id = c.id and no = p_part_no;
  if not found then
    perform app.fail(404, '파트를 찾을 수 없습니다');
  end if;
  return jsonb_build_object(
    'no', p.no, 'name', p.name,
    'groups', coalesce((select jsonb_agg(app.group_json(g.id) order by g.no)
                          from app.groups g where g.part_id = p.id), '[]'::jsonb));
end $$;

-- 체크 저장. p_items = [{ "m": 조원id, "d": 일차, "v": true/false }, ...]
create or replace function public.tk_set_checks(p_token text, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  it jsonb;
  m record;
  v_day int;
  v_val boolean;
  v_n int := 0;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    perform app.fail(400, '저장할 체크가 없습니다');
  end if;
  if jsonb_array_length(p_items) > 2000 then
    perform app.fail(400, '한 번에 2000건까지만 저장할 수 있습니다');
  end if;
  for it in select * from jsonb_array_elements(p_items) loop
    v_day := (it ->> 'd')::int;
    v_val := (it ->> 'v')::boolean;
    select mm.id, mm.checks, p.no as part_no, g.no as group_no, c.total_days, c.schedule, c.is_active
      into m
      from app.members mm
      join app.groups g on g.id = mm.group_id
      join app.parts p on p.id = g.part_id
      join app.cohorts c on c.id = mm.cohort_id
     where mm.id = (it ->> 'm')::bigint
       for update of mm;
    if not found then
      perform app.fail(404, '조원을 찾을 수 없습니다');
    end if;
    if not app.can_see(a, m.part_no, m.group_no) then
      perform app.fail(403, '내 조(담당 파트)만 체크할 수 있습니다');
    end if;
    if not m.is_active and not app.is_exec(a) then
      perform app.fail(403, '지난 기수는 수정할 수 없습니다');
    end if;
    if v_day is null or v_val is null or v_day < 1 or v_day > m.total_days then
      perform app.fail(400, '일차가 올바르지 않습니다');
    end if;
    if coalesce((m.schedule -> (v_day - 1) ->> 's')::int, 0) = 1 and v_val then
      perform app.fail(400, v_day || '일차는 쉬는 날이라 체크할 수 없습니다');
    end if;
    update app.members
       set checks = overlay(rpad(checks, m.total_days, '0') placing (case when v_val then '1' else '0' end) from v_day for 1),
           updated_at = now()
     where id = m.id;
    v_n := v_n + 1;
  end loop;
  perform app.log(a.login_id, 'check', jsonb_build_object('n', v_n, 'items',
    case when v_n <= 60 then p_items else null end));
  return jsonb_build_object('ok', true, 'n', v_n);
end $$;

-- 조원 상태 변경(참여 중/중도 포기/미확인)
create or replace function public.tk_set_status(p_token text, p_member_id bigint, p_status text,
                                                p_dropped_day int default null) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  m record;
begin
  if p_status is null or p_status not in ('active', 'dropped', 'unknown') then
    perform app.fail(400, '상태 값이 올바르지 않습니다');
  end if;
  select mm.id, mm.status, p.no as part_no, g.no as group_no, c.total_days, c.is_active, c.leader_can_set_status
    into m
    from app.members mm
    join app.groups g on g.id = mm.group_id
    join app.parts p on p.id = g.part_id
    join app.cohorts c on c.id = mm.cohort_id
   where mm.id = p_member_id
     for update of mm;
  if not found then
    perform app.fail(404, '조원을 찾을 수 없습니다');
  end if;
  if not app.can_see(a, m.part_no, m.group_no) then
    perform app.fail(403, '권한이 없습니다');
  end if;
  if a.role = 'leader' and not m.leader_can_set_status then
    perform app.fail(403, '조원 상태는 파트장·간부만 바꿀 수 있습니다');
  end if;
  if not m.is_active and not app.is_exec(a) then
    perform app.fail(403, '지난 기수는 수정할 수 없습니다');
  end if;
  update app.members
     set status = p_status,
         dropped_day = case when p_status = 'dropped'
                            then least(greatest(coalesce(p_dropped_day, 1), 1), m.total_days) else null end,
         updated_at = now()
   where id = m.id;
  perform app.log(a.login_id, 'status', jsonb_build_object('m', p_member_id, 'from', m.status, 'to', p_status,
                                                          'day', p_dropped_day));
  return jsonb_build_object('ok', true);
end $$;

-- 조원 추가/수정/조 이동 — 파트장(담당 파트 안에서만)·간부
-- p_member = { "id": (없으면 추가), "part_no", "group_no", "name", "code", "leader", "status", "dropped_day" }
create or replace function public.tk_save_member(p_token text, p_member jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  c app.cohorts;
  old record;
  v_id bigint := (p_member ->> 'id')::bigint;
  v_part int := (p_member ->> 'part_no')::int;
  v_group int := (p_member ->> 'group_no')::int;
  v_gid int;
  v_seq int;
  v_code text := trim(coalesce(p_member ->> 'code', ''));
  v_status text := coalesce(p_member ->> 'status', 'unknown');
  v_row app.members;
begin
  if a.role = 'leader' then
    perform app.fail(403, '명단은 파트장·간부만 수정할 수 있습니다');
  end if;
  if v_status not in ('active', 'dropped', 'unknown') then
    perform app.fail(400, '상태 값이 올바르지 않습니다');
  end if;
  if length(coalesce(p_member ->> 'name', '')) > 40 or length(v_code) > 20 then
    perform app.fail(400, '이름은 40자, 고유번호는 20자까지 쓸 수 있습니다');
  end if;
  if v_id is not null then
    select mm.*, p.no as part_no, g.no as group_no into old
      from app.members mm
      join app.groups g on g.id = mm.group_id
      join app.parts p on p.id = g.part_id
     where mm.id = v_id for update of mm;
    if not found then
      perform app.fail(404, '조원을 찾을 수 없습니다');
    end if;
    if not app.can_see(a, old.part_no, old.group_no) then
      perform app.fail(403, '담당 파트의 조원만 수정할 수 있습니다');
    end if;
    select * into c from app.cohorts where id = old.cohort_id;
    v_part := coalesce(v_part, old.part_no);
    v_group := coalesce(v_group, old.group_no);
  else
    c := app.pick_cohort(a, (p_member ->> 'cohort_id')::int);
  end if;
  if not c.is_active and not app.is_exec(a) then
    perform app.fail(403, '지난 기수는 수정할 수 없습니다');
  end if;
  if not app.can_see(a, v_part, v_group) then
    perform app.fail(403, '담당 파트 밖으로는 옮길 수 없습니다');
  end if;
  select g.id into v_gid from app.groups g join app.parts p on p.id = g.part_id
   where p.cohort_id = c.id and p.no = v_part and g.no = v_group;
  if not found then
    if app.is_exec(a) then
      v_gid := app.ensure_group(c, v_part, v_group);
    else
      perform app.fail(404, '조를 찾을 수 없습니다');
    end if;
  end if;
  if v_code <> '' and exists (select 1 from app.members
                               where cohort_id = c.id and code = v_code and id is distinct from v_id) then
    perform app.fail(409, '이미 쓰고 있는 고유번호입니다: ' || v_code);
  end if;

  if v_id is null then
    if (select count(*) from app.members where group_id = v_gid) >= 300 then
      perform app.fail(400, '한 조에는 300명까지만 등록할 수 있습니다');
    end if;
    select coalesce(max(seq), -1) + 1 into v_seq from app.members where group_id = v_gid;
    if v_code = '' then
      v_code := app.auto_code(c.code_prefix, v_part, v_group, v_seq);
      while exists (select 1 from app.members where cohort_id = c.id and code = v_code) loop
        v_seq := v_seq + 1;
        v_code := app.auto_code(c.code_prefix, v_part, v_group, v_seq);
      end loop;
    end if;
    insert into app.members (cohort_id, group_id, seq, code, name, is_leader, status, dropped_day, checks)
    values (c.id, v_gid, v_seq, v_code, trim(coalesce(p_member ->> 'name', '')),
            coalesce((p_member ->> 'leader')::boolean, false), v_status,
            case when v_status = 'dropped'
                 then least(greatest(coalesce((p_member ->> 'dropped_day')::int, 1), 1), c.total_days) end,
            repeat('0', c.total_days))
    returning * into v_row;
    perform app.log(a.login_id, 'member_add', jsonb_build_object('m', v_row.id, 'part', v_part, 'group', v_group));
  else
    if v_gid <> old.group_id then
      select coalesce(max(seq), -1) + 1 into v_seq from app.members where group_id = v_gid;
    else
      v_seq := old.seq;
    end if;
    update app.members
       set group_id = v_gid,
           seq = v_seq,
           name = case when p_member ? 'name' then trim(coalesce(p_member ->> 'name', '')) else name end,
           code = case when p_member ? 'code' and v_code <> '' then v_code else code end,
           is_leader = case when p_member ? 'leader' then coalesce((p_member ->> 'leader')::boolean, false) else is_leader end,
           status = case when p_member ? 'status' then v_status else status end,
           dropped_day = case when p_member ? 'status'
                              then (case when v_status = 'dropped'
                                         then least(greatest(coalesce((p_member ->> 'dropped_day')::int, dropped_day, 1), 1), c.total_days) end)
                              else dropped_day end,
           updated_at = now()
     where id = v_id
    returning * into v_row;
    perform app.log(a.login_id, 'member_edit', jsonb_build_object('m', v_id, 'part', v_part, 'group', v_group,
      'moved', v_gid <> old.group_id));
  end if;
  return jsonb_build_object('ok', true, 'member', app.member_json(v_row));
end $$;

-- 잘못 등록된 조원 삭제(체크 기록도 함께 사라짐) — 간부만
create or replace function public.tk_delete_member(p_token text, p_member_id bigint) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  m app.members;
begin
  if not app.is_exec(a) then
    perform app.fail(403, '조원 삭제는 간부만 할 수 있습니다. 중도 포기는 상태를 바꿔 주세요');
  end if;
  delete from app.members where id = p_member_id returning * into m;
  if not found then
    perform app.fail(404, '조원을 찾을 수 없습니다');
  end if;
  perform app.log(a.login_id, 'member_delete', jsonb_build_object('m', m.id, 'code', m.code, 'name', m.name));
  return jsonb_build_object('ok', true);
end $$;

-- 전체 현황(간부). p_ref_day = 기준 일차(쉬는 날이면 직전 읽기일로 자동 조정)
--   대상 인원(t)   = 참여 중 + 미확인
--   참여자 통독률  = cum ÷ (t × 지난 읽기일 수)
--   전체 대비      = cum_all ÷ (initial × 지난 읽기일 수)
--   유지율         = t ÷ initial
create or replace function public.tk_overview(p_token text, p_cohort_id int default null, p_ref_day int default null)
returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  c app.cohorts;
  v_ref int;
  v_rd int;
  v_groups jsonb;
  v_days jsonb;
begin
  if not app.is_exec(a) then
    perform app.fail(403, '전체 현황은 간부만 볼 수 있습니다');
  end if;
  c := app.pick_cohort(a, p_cohort_id);
  v_ref := least(greatest(coalesce(p_ref_day, (current_date - c.start_date) + 1), 1), c.total_days);
  while v_ref > 1 and coalesce((c.schedule -> (v_ref - 1) ->> 's')::int, 0) = 1 loop
    v_ref := v_ref - 1;
  end loop;
  select count(*) into v_rd
    from generate_series(1, v_ref) d
   where coalesce((c.schedule -> (d - 1) ->> 's')::int, 0) = 0;

  select coalesce(jsonb_agg(x order by (x ->> 'part')::int, (x ->> 'group')::int), '[]'::jsonb) into v_groups
    from (
      select jsonb_build_object(
               'part', p.no, 'part_name', p.name, 'group', g.no, 'code', g.code,
               'initial', count(m.id),
               'active', count(m.id) filter (where m.status = 'active'),
               'unknown', count(m.id) filter (where m.status = 'unknown'),
               'dropped', count(m.id) filter (where m.status = 'dropped'),
               'done_ref', count(m.id) filter (where m.status <> 'dropped' and substr(m.checks, v_ref, 1) = '1'),
               'cum', coalesce(sum(length(replace(left(m.checks, v_ref), '0', ''))) filter (where m.status <> 'dropped'), 0),
               'cum_all', coalesce(sum(length(replace(left(m.checks, v_ref), '0', ''))), 0),
               'behind', count(m.id) filter (where m.status <> 'dropped'
                                               and length(replace(left(m.checks, v_ref), '0', '')) < v_rd),
               'behind3', count(m.id) filter (where m.status <> 'dropped'
                                                and length(replace(left(m.checks, v_ref), '0', '')) <= v_rd - 3),
               'last_check', max(m.updated_at) filter (where m.checks like '%1%')
             ) as x
        from app.parts p
        join app.groups g on g.part_id = p.id
        left join app.members m on m.group_id = g.id
       where p.cohort_id = c.id
       group by p.no, p.name, g.no, g.code
    ) s;

  -- 파트별·일자별 완료 인원(추이 그래프용)
  select coalesce(jsonb_object_agg(part_no, counts), '{}'::jsonb) into v_days
    from (
      select part_no, jsonb_agg(n order by d) as counts
        from (
          select p.no as part_no, d, count(*) filter (where substr(m.checks, d, 1) = '1') as n
            from app.parts p
            join app.groups g on g.part_id = p.id
            join app.members m on m.group_id = g.id and m.status <> 'dropped'
           cross join generate_series(1, v_ref) d
           where p.cohort_id = c.id
           group by p.no, d
        ) q
       group by part_no
    ) r;

  return jsonb_build_object('cohort_id', c.id, 'ref_day', v_ref, 'reading_days', v_rd,
                            'groups', v_groups, 'daily', v_days);
end $$;

-- ---------------------------------------------------------------------
-- 계정 관리
-- ---------------------------------------------------------------------

-- 계정 목록: 간부=전체(p_part_no 로 좁힐 수 있음), 파트장=담당 파트의 조장
create or replace function public.tk_accounts(p_token text, p_part_no int default null) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare a app.accounts := app.auth(p_token);
begin
  if a.role = 'leader' then
    perform app.fail(403, '권한이 없습니다');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'login_id', x.login_id, 'role', x.role, 'part_no', x.part_no, 'group_no', x.group_no,
             'name', x.name, 'must_change', x.must_change, 'active', x.is_active,
             'last_login_at', x.last_login_at)
           order by case x.role when 'super' then 0 when 'exec' then 1 else 2 end,
                    x.part_no nulls first, x.group_no nulls first, x.login_id)
      from app.accounts x
     where case when a.role = 'part' then x.role = 'leader' and x.part_no = a.part_no
                else p_part_no is null or x.part_no = p_part_no end), '[]'::jsonb);
end $$;

-- 한 파트의 파트장·조장 계정을 자리에 맞춰 일괄 발급(없는 것만). 초기 비밀번호 목록을 돌려준다
--   파트장 p04, 조장 p04g01 형식
create or replace function public.tk_accounts_generate(p_token text, p_part_no int) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  c app.cohorts;
  v_out jsonb := '[]'::jsonb;
  v_login text;
  v_pw text;
  g record;
begin
  if not app.is_exec(a) then
    perform app.fail(403, '계정 발급은 간부만 할 수 있습니다');
  end if;
  c := app.pick_cohort(a, null);
  if not exists (select 1 from app.parts where cohort_id = c.id and no = p_part_no) then
    perform app.fail(404, '파트를 찾을 수 없습니다');
  end if;
  v_login := 'p' || app.pad2(p_part_no);
  v_pw := app.make_account(v_login, 'part', p_part_no, null, p_part_no || '파트장');
  if v_pw is not null then
    v_out := v_out || jsonb_build_object('login_id', v_login, 'password', v_pw, 'role', 'part',
                                         'part_no', p_part_no, 'group_no', null);
  end if;
  for g in select gg.no from app.groups gg join app.parts p on p.id = gg.part_id
            where p.cohort_id = c.id and p.no = p_part_no order by gg.no loop
    v_login := 'p' || app.pad2(p_part_no) || 'g' || app.pad2(g.no);
    v_pw := app.make_account(v_login, 'leader', p_part_no, g.no, p_part_no || '파트 ' || g.no || '조장');
    if v_pw is not null then
      v_out := v_out || jsonb_build_object('login_id', v_login, 'password', v_pw, 'role', 'leader',
                                           'part_no', p_part_no, 'group_no', g.no);
    end if;
  end loop;
  perform app.log(a.login_id, 'accounts_generate', jsonb_build_object('part', p_part_no, 'n', jsonb_array_length(v_out)));
  return v_out;
end $$;

-- 계정 하나 직접 만들기(간부 계정 등). 간부·최고관리자 계정은 최고관리자만 만들 수 있다
create or replace function public.tk_account_create(p_token text, p_login_id text, p_role text, p_name text default '',
                                                    p_part_no int default null, p_group_no int default null)
returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  v_login text := lower(trim(coalesce(p_login_id, '')));
  v_pw text;
begin
  if not app.is_exec(a) then
    perform app.fail(403, '계정 발급은 간부만 할 수 있습니다');
  end if;
  if p_role is null or p_role not in ('leader', 'part', 'exec', 'super') then
    perform app.fail(400, '역할 값이 올바르지 않습니다');
  end if;
  if p_role in ('exec', 'super') and a.role <> 'super' then
    perform app.fail(403, '간부 계정은 최고 관리자만 만들 수 있습니다');
  end if;
  if v_login !~ '^[a-z0-9._-]{3,30}$' then
    perform app.fail(400, '아이디는 영문 소문자·숫자 3~30자로 해 주세요');
  end if;
  if (p_role = 'leader' and (p_part_no is null or p_group_no is null)) or (p_role = 'part' and p_part_no is null) then
    perform app.fail(400, '조장은 파트·조 번호, 파트장은 파트 번호가 필요합니다');
  end if;
  v_pw := app.make_account(v_login, p_role,
                           case when p_role in ('leader', 'part') then p_part_no end,
                           case when p_role = 'leader' then p_group_no end, p_name);
  if v_pw is null then
    perform app.fail(409, '이미 있는 아이디입니다');
  end if;
  perform app.log(a.login_id, 'account_create', jsonb_build_object('login_id', v_login, 'role', p_role));
  return jsonb_build_object('login_id', v_login, 'password', v_pw);
end $$;

-- 대상 계정을 관리할 수 있는지: 파트장→담당 파트 조장, 간부→조장·파트장, 최고관리자→본인 외 전부
create or replace function app.can_manage(a app.accounts, t app.accounts) returns boolean
language sql immutable as $$
  select a.id <> t.id and case a.role
    when 'super' then true
    when 'exec'  then t.role in ('leader', 'part')
    when 'part'  then t.role = 'leader' and t.part_no = a.part_no
    else false end
$$;

-- 비밀번호 초기화(조장·파트장 교체 시에도 사용). 임시 비밀번호를 돌려주고 기존 로그인은 모두 끊는다
create or replace function public.tk_reset_password(p_token text, p_login_id text) returns jsonb
language plpgsql security definer set search_path = app, extensions, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  t app.accounts;
  v_pw text;
begin
  select * into t from app.accounts where login_id = lower(trim(coalesce(p_login_id, '')));
  if not found or not app.can_manage(a, t) then
    perform app.fail(403, '이 계정의 비밀번호를 초기화할 권한이 없습니다');
  end if;
  v_pw := app.temp_password();
  update app.accounts
     set pw_hash = crypt(v_pw, gen_salt('bf', 8)), must_change = true, fail_count = 0, locked_until = null
   where id = t.id;
  delete from app.sessions where account_id = t.id;
  perform app.log(a.login_id, 'reset_password', jsonb_build_object('login_id', t.login_id));
  return jsonb_build_object('login_id', t.login_id, 'password', v_pw);
end $$;

-- 계정 사용 중지/재개, 이름 수정
create or replace function public.tk_account_update(p_token text, p_login_id text, p_active boolean default null,
                                                    p_name text default null) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  t app.accounts;
begin
  select * into t from app.accounts where login_id = lower(trim(coalesce(p_login_id, '')));
  if not found or not app.can_manage(a, t) or a.role = 'part' then
    perform app.fail(403, '이 계정을 수정할 권한이 없습니다');
  end if;
  update app.accounts
     set is_active = coalesce(p_active, is_active), name = coalesce(left(p_name, 40), name)
   where id = t.id;
  if p_active is false then
    delete from app.sessions where account_id = t.id;
  end if;
  perform app.log(a.login_id, 'account_update', jsonb_build_object('login_id', t.login_id, 'active', p_active));
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------
-- 기수·명단 관리 (간부)
-- ---------------------------------------------------------------------

-- 기수 만들기/수정. p_cohort = { "id"?, "name", "code_prefix", "start_date", "schedule":[{t,s}], "leader_can_set_status" }
create or replace function public.tk_cohort_save(p_token text, p_cohort jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  v_id int := (p_cohort ->> 'id')::int;
  v_sched jsonb := p_cohort -> 'schedule';
  v_old app.cohorts;
  v_n int;
begin
  if not app.is_exec(a) then
    perform app.fail(403, '기수 관리는 간부만 할 수 있습니다');
  end if;
  if v_sched is not null then
    if jsonb_typeof(v_sched) <> 'array' or jsonb_array_length(v_sched) not between 1 and 400 then
      perform app.fail(400, '진도표는 1~400일차여야 합니다');
    end if;
    if exists (select 1 from jsonb_array_elements(v_sched) e where jsonb_typeof(e) <> 'object') then
      perform app.fail(400, '진도표 형식이 올바르지 않습니다');
    end if;
    -- 형식을 정리해 저장: t = 본문(100자까지), s = 0 또는 1
    select jsonb_agg(jsonb_build_object(
             't', left(coalesce(e ->> 't', ''), 100),
             's', case when coalesce(e ->> 's', '0') in ('1', 'true') then 1 else 0 end) order by ord)
      into v_sched
      from jsonb_array_elements(v_sched) with ordinality as x(e, ord);
  end if;
  if length(coalesce(p_cohort ->> 'name', '')) > 30 or length(coalesce(p_cohort ->> 'code_prefix', '')) > 4 then
    perform app.fail(400, '기수 이름은 30자, 고유번호 앞자리는 4자까지 쓸 수 있습니다');
  end if;
  if v_id is null then
    if coalesce(trim(p_cohort ->> 'name'), '') = '' or (p_cohort ->> 'start_date') is null
       or v_sched is null then
      perform app.fail(400, '기수 이름, 시작일, 진도표가 필요합니다');
    end if;
    if exists (select 1 from app.cohorts where name = trim(p_cohort ->> 'name')) then
      perform app.fail(409, '같은 이름의 기수가 이미 있습니다');
    end if;
    insert into app.cohorts (name, code_prefix, start_date, total_days, schedule, leader_can_set_status, is_active)
    values (trim(p_cohort ->> 'name'), coalesce(p_cohort ->> 'code_prefix', ''), (p_cohort ->> 'start_date')::date,
            jsonb_array_length(v_sched), v_sched,
            coalesce((p_cohort ->> 'leader_can_set_status')::boolean, true),
            not exists (select 1 from app.cohorts where is_active))
    returning id into v_id;
    perform app.log(a.login_id, 'cohort_create', jsonb_build_object('id', v_id, 'name', p_cohort ->> 'name'));
  else
    select * into v_old from app.cohorts where id = v_id for update;
    if not found then
      perform app.fail(404, '기수를 찾을 수 없습니다');
    end if;
    if v_sched is not null then
      v_n := jsonb_array_length(v_sched);
      if v_n < v_old.total_days and exists (
           select 1 from app.members where cohort_id = v_id and substr(checks, v_n + 1) like '%1%') then
        perform app.fail(409, '줄어드는 일차에 이미 체크가 있어 진도표를 줄일 수 없습니다');
      end if;
    end if;
    update app.cohorts
       set name = coalesce(nullif(trim(p_cohort ->> 'name'), ''), name),
           code_prefix = coalesce(p_cohort ->> 'code_prefix', code_prefix),
           start_date = coalesce((p_cohort ->> 'start_date')::date, start_date),
           schedule = coalesce(v_sched, schedule),
           total_days = coalesce(v_n, total_days),
           leader_can_set_status = coalesce((p_cohort ->> 'leader_can_set_status')::boolean, leader_can_set_status)
     where id = v_id;
    if v_n is not null and v_n <> v_old.total_days then
      update app.members set checks = rpad(left(checks, v_n), v_n, '0') where cohort_id = v_id;
    end if;
    perform app.log(a.login_id, 'cohort_update', jsonb_build_object('id', v_id));
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- 진행 기수 바꾸기(조장·파트장 화면이 이 기수로 바뀜)
create or replace function public.tk_cohort_activate(p_token text, p_cohort_id int) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare a app.accounts := app.auth(p_token);
begin
  if not app.is_exec(a) then
    perform app.fail(403, '기수 관리는 간부만 할 수 있습니다');
  end if;
  if not exists (select 1 from app.cohorts where id = p_cohort_id) then
    perform app.fail(404, '기수를 찾을 수 없습니다');
  end if;
  update app.cohorts set is_active = false where is_active and id <> p_cohort_id;
  update app.cohorts set is_active = true where id = p_cohort_id;
  perform app.log(a.login_id, 'cohort_activate', jsonb_build_object('id', p_cohort_id));
  return jsonb_build_object('ok', true);
end $$;

-- 명단 올리기(합치기). 기존 체크는 유지하고 바뀐 부분만 반영한다.
-- p_rows = [{ "part", "part_name"?, "group", "group_code"?, "name", "code"?, "leader"?, "status"? }, ...]
--   고유번호(code)가 있으면 고유번호로, 없으면 같은 조의 같은 이름으로 기존 조원을 찾는다.
--   명단에서 빠진 사람을 지우지는 않는다(중도 포기는 상태로 관리).
create or replace function public.tk_import_members(p_token text, p_cohort_id int, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  c app.cohorts;
  r jsonb;
  v_gid int;
  v_mid bigint;
  v_old app.members;
  v_seq int;
  v_code text;
  v_name text;
  v_leader boolean;
  v_status text;
  n_ins int := 0;
  n_upd int := 0;
  n_mov int := 0;
  n_same int := 0;
  v_seen bigint[] := '{}';
begin
  if not app.is_exec(a) then
    perform app.fail(403, '명단 올리기는 간부만 할 수 있습니다');
  end if;
  c := app.pick_cohort(a, p_cohort_id);
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    perform app.fail(400, '명단 형식이 올바르지 않습니다');
  end if;
  if jsonb_array_length(p_rows) > 1000 then
    perform app.fail(400, '한 번에 1000명까지만 올릴 수 있습니다');
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    v_code := trim(coalesce(r ->> 'code', ''));
    v_name := trim(coalesce(r ->> 'name', ''));
    v_leader := coalesce((r ->> 'leader')::boolean, false);
    v_status := r ->> 'status';
    if v_status is not null and v_status not in ('active', 'dropped', 'unknown') then
      v_status := null;
    end if;
    if v_name = '' and v_code = '' then
      continue;
    end if;
    if length(v_name) > 40 or length(v_code) > 20 then
      perform app.fail(400, '이름은 40자, 고유번호는 20자까지 쓸 수 있습니다: ' || left(v_name, 20));
    end if;
    v_gid := app.ensure_group(c, (r ->> 'part')::int, (r ->> 'group')::int, r ->> 'part_name', r ->> 'group_code');
    v_mid := null;
    if v_code <> '' then
      select id into v_mid from app.members where cohort_id = c.id and code = v_code;
    end if;
    if v_mid is null and v_name <> '' then
      select id into v_mid from app.members
       where group_id = v_gid and name = v_name and (v_code = '' or code = '')
         and id <> all (v_seen) order by id limit 1;
    end if;
    if v_mid is not null then
      v_seen := v_seen || v_mid;
    end if;
    if v_mid is null then
      select coalesce(max(seq), -1) + 1 into v_seq from app.members where group_id = v_gid;
      if v_code = '' then
        v_code := app.auto_code(c.code_prefix, (r ->> 'part')::int, (r ->> 'group')::int, v_seq);
        while exists (select 1 from app.members where cohort_id = c.id and code = v_code) loop
          v_seq := v_seq + 1;
          v_code := app.auto_code(c.code_prefix, (r ->> 'part')::int, (r ->> 'group')::int, v_seq);
        end loop;
      end if;
      insert into app.members (cohort_id, group_id, seq, code, name, is_leader, status, checks)
      values (c.id, v_gid, v_seq, v_code, v_name, v_leader, coalesce(v_status, 'unknown'), repeat('0', c.total_days))
      returning id into v_mid;
      v_seen := v_seen || v_mid;
      n_ins := n_ins + 1;
    else
      select * into v_old from app.members where id = v_mid for update;
      if v_old.group_id <> v_gid then
        select coalesce(max(seq), -1) + 1 into v_seq from app.members where group_id = v_gid;
        n_mov := n_mov + 1;
      else
        v_seq := v_old.seq;
      end if;
      if v_old.group_id = v_gid and (v_name = '' or v_old.name = v_name)
         and v_old.is_leader = (case when r ? 'leader' then v_leader else v_old.is_leader end)
         and (v_status is null or v_old.status = v_status)
         and (v_code = '' or v_old.code = v_code) then
        n_same := n_same + 1;
      else
        update app.members
           set group_id = v_gid, seq = v_seq,
               name = case when v_name <> '' then v_name else name end,
               code = case when v_code <> '' then v_code else code end,
               is_leader = case when r ? 'leader' then v_leader else is_leader end,
               status = coalesce(v_status, status),
               updated_at = now()
         where id = v_mid;
        if v_old.group_id = v_gid then
          n_upd := n_upd + 1;
        end if;
      end if;
    end if;
  end loop;
  perform app.log(a.login_id, 'import_members', jsonb_build_object('cohort', c.id, 'inserted', n_ins,
    'updated', n_upd, 'moved', n_mov, 'unchanged', n_same));
  return jsonb_build_object('ok', true, 'inserted', n_ins, 'updated', n_upd, 'moved', n_mov, 'unchanged', n_same);
end $$;

-- 기존 체크 가져오기(이전 시트에서 옮길 때). p_data = { "고유번호": [1, 2, 4], ... }
--   있는 체크에 더하기만 하고 지우지 않는다. 쉬는 날·범위 밖 일차는 건너뛴다.
create or replace function public.tk_import_checks(p_token text, p_cohort_id int, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare
  a app.accounts := app.auth(p_token);
  c app.cohorts;
  kv record;
  v_checks text;
  v_mid bigint;
  v_day int;
  d jsonb;
  n_members int := 0;
  n_checks int := 0;
  v_missing jsonb := '[]'::jsonb;
begin
  if not app.is_exec(a) then
    perform app.fail(403, '체크 가져오기는 간부만 할 수 있습니다');
  end if;
  c := app.pick_cohort(a, p_cohort_id);
  if p_data is null or jsonb_typeof(p_data) <> 'object' then
    perform app.fail(400, '형식이 올바르지 않습니다');
  end if;
  for kv in select key, value from jsonb_each(p_data) loop
    select id, rpad(checks, c.total_days, '0') into v_mid, v_checks
      from app.members where cohort_id = c.id and code = trim(kv.key) for update;
    if not found then
      v_missing := v_missing || to_jsonb(kv.key);
      continue;
    end if;
    if jsonb_typeof(kv.value) <> 'array' then
      continue;
    end if;
    for d in select * from jsonb_array_elements(kv.value) loop
      v_day := (d #>> '{}')::int;
      if v_day between 1 and c.total_days
         and coalesce((c.schedule -> (v_day - 1) ->> 's')::int, 0) = 0
         and substr(v_checks, v_day, 1) = '0' then
        v_checks := overlay(v_checks placing '1' from v_day for 1);
        n_checks := n_checks + 1;
      end if;
    end loop;
    update app.members set checks = v_checks, updated_at = now() where id = v_mid;
    n_members := n_members + 1;
  end loop;
  perform app.log(a.login_id, 'import_checks', jsonb_build_object('cohort', c.id, 'members', n_members, 'checks', n_checks));
  return jsonb_build_object('ok', true, 'members', n_members, 'checks', n_checks, 'missing', v_missing);
end $$;

-- 최근 기록(간부)
create or replace function public.tk_logs(p_token text, p_limit int default 100) returns jsonb
language plpgsql security definer set search_path = app, pg_temp as $$
declare a app.accounts := app.auth(p_token);
begin
  if not app.is_exec(a) then
    perform app.fail(403, '기록은 간부만 볼 수 있습니다');
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('at', l.at, 'login_id', l.login_id, 'action', l.action, 'detail', l.detail)
                     order by l.id desc)
      from (select * from app.logs order by id desc limit least(greatest(coalesce(p_limit, 100), 1), 500)) l
  ), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------
-- 권한 정리: 공개 함수만 API 역할이 실행할 수 있게
-- ---------------------------------------------------------------------
do $$
declare
  f record;
  r text;
begin
  for f in
    select p.oid::regprocedure as sig, n.nspname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where (n.nspname = 'public' and p.proname like 'tk\_%') or n.nspname = 'app'
  loop
    execute format('revoke all on function %s from public', f.sig);
    foreach r in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        if f.nspname = 'public' then
          execute format('grant execute on function %s to %I', f.sig, r);
        else
          execute format('revoke all on function %s from %I', f.sig, r);
        end if;
      end if;
    end loop;
  end loop;
end $$;

notify pgrst, 'reload schema';
