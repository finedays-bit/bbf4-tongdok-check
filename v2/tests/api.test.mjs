// API·권한 테스트 — 로컬 Postgres + PostgREST 를 상대로 실제 HTTP 호출로 검증한다.
//   API_URL=http://127.0.0.1:54330 PSQL="psql -h 127.0.0.1 -p 54329 -U postgres -d tongdok" node api.test.mjs
// 매 실행 전에 DB 를 비우고 01_install.sql / 02_seed_cohort4.sql 을 적용해 두어야 한다.
import { execSync } from 'node:child_process';

const API = process.env.API_URL || 'http://127.0.0.1:54330';
const PSQL = process.env.PSQL || 'psql -h 127.0.0.1 -p 54329 -U postgres -d tongdok';

let pass = 0, fail = 0;
const ok = (cond, name, extra) => {
  if (cond) { pass++; } else { fail++; console.log('  ✗ ' + name + (extra ? ' — ' + JSON.stringify(extra) : '')); }
};
const sql = q => execSync(`${PSQL} -qtA -v ON_ERROR_STOP=1`, { input: q }).toString().trim();

async function rpc(fn, args) {
  const res = await fetch(`${API}/rpc/${fn}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}),
  });
  let body = null;
  try { body = await res.json(); } catch (_) { /* 본문 없음 */ }
  return { status: res.status, body };
}
async function login(id, pw) {
  const r = await rpc('tk_login', { p_login_id: id, p_password: pw });
  if (!r.body || !r.body.ok) throw new Error('login failed: ' + id + ' ' + JSON.stringify(r.body));
  return r.body.token;
}
const section = name => console.log('· ' + name);

// ---------------------------------------------------------------- 준비
sql(`select app.bootstrap_super('admin', 'super-secret-1');`);

section('직접 접근 차단');
{
  for (const path of ['/members', '/accounts', '/sessions', '/cohorts', '/rpc/auth', '/rpc/make_account', '/rpc/bootstrap_super']) {
    const res = await fetch(API + path, path.startsWith('/rpc') ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' } : {});
    ok(res.status === 404, `${path} 는 노출되지 않음`, res.status);
  }
  const acl = sql(`select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname = 'app' and has_function_privilege('anon', p.oid, 'execute');`);
  ok(acl === '0', 'anon 은 app 함수 실행 권한 없음', acl);
  ok(sql(`select has_schema_privilege('anon', 'app', 'usage');`) === 'f', 'anon 은 app 스키마 사용 권한 없음');
  const open = sql(`select string_agg(p.proname, ',') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname not like 'tk\\_%' and has_function_privilege('anon', p.oid, 'execute');`);
  ok(open === '', 'public 에는 tk_ 함수만 공개', open);
}

section('로그인');
let SUPER;
{
  let r = await rpc('tk_login', { p_login_id: 'admin', p_password: 'wrong' });
  ok(r.status === 200 && r.body.ok === false, '틀린 비밀번호 거부');
  r = await rpc('tk_login', { p_login_id: 'nobody', p_password: 'x' });
  ok(r.body.ok === false, '없는 아이디 거부');
  SUPER = await login('ADMIN ', 'super-secret-1');
  ok(SUPER.length === 64, '로그인 성공(아이디 대소문자·공백 무시)');
  r = await rpc('tk_me', { p_token: 'x'.repeat(64) });
  ok(r.status === 401, '가짜 토큰은 401', r.status);
  r = await rpc('tk_me', { p_token: null });
  ok(r.status === 401, '토큰 없음은 401', r.status);
  r = await rpc('tk_me', { p_token: SUPER });
  ok(r.status === 200 && r.body.me.role === 'super' && r.body.cohort.total_days === 151, '내 정보·기수 조회');
  ok(sql(`select count(*) from app.sessions where token_hash = decode('${SUPER}', 'hex');`) === '0', '토큰 원문은 저장되지 않음');
}

section('명단 올리기');
{
  const rows = [];
  // 4파트 1~2조, 5파트 1조. 4파트 1조는 고유번호 지정, 나머지는 자동
  for (let i = 0; i < 5; i++) rows.push({ part: 4, group: 1, name: '사일' + i, code: '40401' + String(i).padStart(2, '0'), leader: i === 0 });
  for (let i = 0; i < 4; i++) rows.push({ part: 4, group: 2, name: '사이' + i, leader: i === 0 });
  for (let i = 0; i < 3; i++) rows.push({ part: 5, group: 1, name: '오일' + i, leader: i === 0, part_name: '다섯째' });
  let r = await rpc('tk_import_members', { p_token: SUPER, p_cohort_id: null, p_rows: rows });
  ok(r.status === 200 && r.body.inserted === 12, '12명 등록', r.body);
  r = await rpc('tk_import_members', { p_token: SUPER, p_cohort_id: null, p_rows: rows });
  ok(r.body.inserted === 0 && r.body.unchanged === 12, '다시 올리면 중복 없이 그대로', r.body);
  ok(sql(`select code from app.members where name = '사이1';`) === '4040201', '고유번호 자동 생성(기수+파트+조+순번)');
  ok(sql(`select name from app.parts where no = 5;`) === '다섯째', '파트 이름 반영');
  // 이름 정정 + 조 이동(고유번호 기준)
  r = await rpc('tk_import_members', { p_token: SUPER, p_cohort_id: null,
    p_rows: [{ part: 4, group: 2, name: '사일4개명', code: '4040104' }] });
  ok(r.body.moved === 1, '고유번호가 같으면 조 이동으로 처리', r.body);
  ok(sql(`select g.no || ':' || m.name from app.members m join app.groups g on g.id = m.group_id where m.code = '4040104';`) === '2:사일4개명', '이동·개명 결과');
  r = await rpc('tk_import_members', { p_token: SUPER, p_cohort_id: null,
    p_rows: [{ part: 4, group: 1, name: '사일4개명', code: '4040104' }] });
  ok(r.body.moved === 1, '원래 조로 되돌리기');
}

section('계정 발급');
const PW = {};
{
  let r = await rpc('tk_accounts_generate', { p_token: SUPER, p_part_no: 4 });
  ok(r.status === 200 && r.body.length === 3, '4파트: 파트장 1 + 조장 2', r.body);
  for (const x of r.body) PW[x.login_id] = x.password;
  ok(PW.p04 && PW.p04g01 && PW.p04g02 && PW.p04.length === 8, '아이디 규칙 p04 / p04g01');
  r = await rpc('tk_accounts_generate', { p_token: SUPER, p_part_no: 4 });
  ok(r.body.length === 0, '다시 발급해도 기존 계정은 그대로');
  r = await rpc('tk_accounts_generate', { p_token: SUPER, p_part_no: 5 });
  for (const x of r.body) PW[x.login_id] = x.password;
  r = await rpc('tk_account_create', { p_token: SUPER, p_login_id: 'exec01', p_role: 'exec', p_name: '간부1' });
  ok(r.status === 200, '최고 관리자가 간부 계정 생성', r.body);
  PW.exec01 = r.body.password;
  r = await rpc('tk_account_create', { p_token: SUPER, p_login_id: 'exec01', p_role: 'exec' });
  ok(r.status === 409, '중복 아이디 거부', r.status);
  ok(sql(`select count(*) from app.accounts where pw_hash !~ '^\\$2a\\$';`) === '0', '비밀번호는 모두 해시로 저장');
}

section('임시 비밀번호 상태');
{
  const t = await login('p04g01', PW.p04g01);
  let r = await rpc('tk_me', { p_token: t });
  ok(r.status === 200 && r.body.me.must_change === true && r.body.cohort === null && r.body.parts.length === 0, '내 정보만 보이고 기수·파트 정보는 없음', r.body);
  r = await rpc('tk_get_group', { p_token: t, p_part_no: 4, p_group_no: 1 });
  ok(r.status === 403, '비밀번호를 바꾸기 전에는 조회 불가', r.status);
  r = await rpc('tk_set_checks', { p_token: t, p_items: [{ m: 1, d: 1, v: true }] });
  ok(r.status === 403, '비밀번호를 바꾸기 전에는 체크 불가', r.status);
  await rpc('tk_logout', { p_token: t });
}
// 임시 비밀번호로 로그인해 새 비밀번호를 정한 뒤의 토큰을 돌려준다
async function activate(id) {
  const t = await login(id, PW[id]);
  const np = 'Init-' + id + '-pw1';
  const r = await rpc('tk_change_password', { p_token: t, p_old: PW[id], p_new: np });
  if (r.status !== 200) throw new Error('activate failed: ' + id);
  PW[id] = np;
  return t;
}
const L1 = await activate('p04g01');
const L2 = await activate('p04g02');
const P4 = await activate('p04');
const P5 = await activate('p05');
const EX = await activate('exec01');
const mid = code => Number(sql(`select id from app.members where code = '${code}';`));
const M1 = mid('4040101'), M2 = mid('4040201'), M5 = mid('4050101');

section('조장 권한');
{
  let r = await rpc('tk_me', { p_token: L1 });
  ok(r.body.parts.length === 1 && r.body.parts[0].groups.length === 1 && r.body.parts[0].groups[0].no === 1, '목록에 본인 조만 보임', r.body.parts);
  ok(r.body.cohorts.length === 0, '조장에게는 기수 목록 없음');
  r = await rpc('tk_get_group', { p_token: L1, p_part_no: 4, p_group_no: 1 });
  ok(r.status === 200 && r.body.group.members.length === 5, '본인 조 조회');
  ok(r.body.group.members[0].c.length === 151, '체크 문자열 길이 = 151');
  r = await rpc('tk_get_group', { p_token: L1, p_part_no: 4, p_group_no: 2 });
  ok(r.status === 403, '같은 파트 다른 조 조회 불가', r.status);
  r = await rpc('tk_get_group', { p_token: L1, p_part_no: 5, p_group_no: 1 });
  ok(r.status === 403, '다른 파트 조 조회 불가', r.status);
  r = await rpc('tk_get_part', { p_token: L1, p_part_no: 4 });
  ok(r.status === 403, '파트 전체 조회 불가', r.status);
  r = await rpc('tk_overview', { p_token: L1 });
  ok(r.status === 403, '전체 현황 조회 불가', r.status);

  r = await rpc('tk_set_checks', { p_token: L1, p_items: [{ m: M1, d: 1, v: true }, { m: M1, d: 2, v: true }, { m: M1, d: 4, v: true }] });
  ok(r.status === 200 && r.body.n === 3, '본인 조 체크 저장', r.body);
  ok(sql(`select left(checks, 5) from app.members where id = ${M1};`) === '11010', '체크 결과 비트');
  r = await rpc('tk_set_checks', { p_token: L1, p_items: [{ m: M1, d: 2, v: false }] });
  ok(sql(`select left(checks, 5) from app.members where id = ${M1};`) === '10010', '체크 해제');
  r = await rpc('tk_set_checks', { p_token: L1, p_items: [{ m: M1, d: 3, v: true }] });
  ok(r.status === 400, '주일(3일차)은 체크 불가', r.status);
  r = await rpc('tk_set_checks', { p_token: L1, p_items: [{ m: M1, d: 152, v: true }] });
  ok(r.status === 400, '범위 밖 일차 거부', r.status);
  r = await rpc('tk_set_checks', { p_token: L1, p_items: [{ m: M2, d: 1, v: true }] });
  ok(r.status === 403, '다른 조 조원 체크 불가', r.status);
  r = await rpc('tk_set_checks', { p_token: L1, p_items: [{ m: M1, d: 5, v: true }, { m: M5, d: 1, v: true }] });
  ok(r.status === 403, '묶음 중 하나라도 남의 조면 전체 거부', r.status);
  ok(sql(`select left(checks, 5) from app.members where id = ${M1};`) === '10010', '거부된 묶음은 일부도 저장되지 않음');

  r = await rpc('tk_set_status', { p_token: L1, p_member_id: M1, p_status: 'dropped', p_dropped_day: 4 });
  ok(r.status === 200, '조장이 본인 조원 상태 변경(기본 허용)');
  ok(sql(`select status || ':' || dropped_day from app.members where id = ${M1};`) === 'dropped:4', '포기 일차 기록');
  r = await rpc('tk_set_status', { p_token: L1, p_member_id: M1, p_status: 'active' });
  ok(sql(`select status || ':' || coalesce(dropped_day::text, '-') from app.members where id = ${M1};`) === 'active:-', '다시 참여로 복구');
  r = await rpc('tk_set_status', { p_token: L1, p_member_id: M2, p_status: 'dropped' });
  ok(r.status === 403, '다른 조 조원 상태 변경 불가', r.status);
  r = await rpc('tk_save_member', { p_token: L1, p_member: { id: M1, name: '바꿈' } });
  ok(r.status === 403, '조장은 명단(이름) 수정 불가', r.status);
  r = await rpc('tk_save_member', { p_token: L1, p_member: { part_no: 4, group_no: 1, name: '추가' } });
  ok(r.status === 403, '조장은 조원 추가 불가', r.status);
  r = await rpc('tk_delete_member', { p_token: L1, p_member_id: M1 });
  ok(r.status === 403, '조장은 삭제 불가', r.status);
  r = await rpc('tk_accounts', { p_token: L1 });
  ok(r.status === 403, '조장은 계정 목록 불가', r.status);
  r = await rpc('tk_reset_password', { p_token: L1, p_login_id: 'p04g02' });
  ok(r.status === 403, '조장은 비밀번호 초기화 불가', r.status);
  for (const fn of ['tk_import_members', 'tk_import_checks']) {
    r = await rpc(fn, { p_token: L1, p_cohort_id: null, [fn === 'tk_import_members' ? 'p_rows' : 'p_data']: fn === 'tk_import_members' ? [] : {} });
    ok(r.status === 403, `조장은 ${fn} 불가`, r.status);
  }
  r = await rpc('tk_cohort_save', { p_token: L1, p_cohort: { id: 1, leader_can_set_status: true } });
  ok(r.status === 403, '조장은 기수 설정 불가', r.status);
  r = await rpc('tk_logs', { p_token: L1 });
  ok(r.status === 403, '조장은 기록 조회 불가', r.status);
  // 간부가 조장의 상태 변경을 막으면
  await rpc('tk_cohort_save', { p_token: EX, p_cohort: { id: 1, leader_can_set_status: false } });
  r = await rpc('tk_set_status', { p_token: L1, p_member_id: M1, p_status: 'dropped' });
  ok(r.status === 403, '설정을 끄면 조장은 상태 변경 불가', r.status);
  await rpc('tk_cohort_save', { p_token: EX, p_cohort: { id: 1, leader_can_set_status: true } });
}

section('파트장 권한');
{
  let r = await rpc('tk_get_part', { p_token: P4, p_part_no: 4 });
  ok(r.status === 200 && r.body.groups.length === 2, '담당 파트 조회');
  r = await rpc('tk_get_part', { p_token: P4, p_part_no: 5 });
  ok(r.status === 403, '다른 파트 조회 불가', r.status);
  r = await rpc('tk_get_group', { p_token: P4, p_part_no: 5, p_group_no: 1 });
  ok(r.status === 403, '다른 파트 조 조회 불가', r.status);
  r = await rpc('tk_overview', { p_token: P4 });
  ok(r.status === 403, '전체 현황 조회 불가', r.status);
  r = await rpc('tk_set_checks', { p_token: P4, p_items: [{ m: M2, d: 1, v: true }] });
  ok(r.status === 200, '담당 파트 체크 수정');
  r = await rpc('tk_set_checks', { p_token: P4, p_items: [{ m: M5, d: 1, v: true }] });
  ok(r.status === 403, '다른 파트 체크 수정 불가', r.status);
  r = await rpc('tk_save_member', { p_token: P4, p_member: { id: M2, name: '사이1정정' } });
  ok(r.status === 200 && r.body.member.name === '사이1정정', '이름 정정');
  ok(sql(`select left(checks, 1) from app.members where id = ${M2};`) === '1', '이름을 고쳐도 체크는 유지');
  r = await rpc('tk_save_member', { p_token: P4, p_member: { id: M2, group_no: 1 } });
  ok(r.status === 200, '파트 안에서 조 이동');
  ok(sql(`select g.no from app.members m join app.groups g on g.id = m.group_id where m.id = ${M2};`) === '1', '이동 결과');
  await rpc('tk_save_member', { p_token: P4, p_member: { id: M2, group_no: 2 } });
  r = await rpc('tk_save_member', { p_token: P4, p_member: { id: M2, part_no: 5, group_no: 1 } });
  ok(r.status === 403, '다른 파트로 이동 불가', r.status);
  r = await rpc('tk_save_member', { p_token: P4, p_member: { id: M5, name: '남의파트' } });
  ok(r.status === 403, '다른 파트 조원 수정 불가', r.status);
  r = await rpc('tk_save_member', { p_token: P4, p_member: { part_no: 4, group_no: 2, name: '새조원' } });
  ok(r.status === 200 && r.body.member.status === 'unknown' && r.body.member.c.length === 151, '조원 추가', r.body);
  const NEW = r.body.member.id;
  r = await rpc('tk_save_member', { p_token: P4, p_member: { part_no: 5, group_no: 1, name: '남의파트추가' } });
  ok(r.status === 403, '다른 파트에 추가 불가', r.status);
  r = await rpc('tk_save_member', { p_token: P4, p_member: { part_no: 4, group_no: 9, name: '없는조' } });
  ok(r.status === 404, '파트장은 없는 조를 새로 만들 수 없음', r.status);
  r = await rpc('tk_save_member', { p_token: P4, p_member: { id: NEW, code: '4040101' } });
  ok(r.status === 409, '고유번호 중복 거부', r.status);
  r = await rpc('tk_delete_member', { p_token: P4, p_member_id: NEW });
  ok(r.status === 403, '파트장은 삭제 불가', r.status);
  r = await rpc('tk_delete_member', { p_token: EX, p_member_id: NEW });
  ok(r.status === 200, '간부는 삭제 가능');

  r = await rpc('tk_accounts', { p_token: P4 });
  ok(r.status === 200 && r.body.length === 2 && r.body.every(x => x.role === 'leader' && x.part_no === 4), '계정 목록은 담당 파트 조장만', r.body);
  ok(!JSON.stringify(r.body).includes('pw_hash'), '계정 목록에 비밀번호 해시 없음');
  r = await rpc('tk_reset_password', { p_token: P4, p_login_id: 'p04g02' });
  ok(r.status === 200 && r.body.password.length === 8, '담당 파트 조장 비밀번호 초기화');
  let r2 = await rpc('tk_me', { p_token: L2 });
  ok(r2.status === 401, '초기화되면 기존 로그인은 끊김', r2.status);
  r2 = await rpc('tk_login', { p_login_id: 'p04g02', p_password: PW.p04g02 });
  ok(r2.body.ok === false, '이전 비밀번호로는 로그인 불가');
  PW.p04g02 = r.body.password;
  for (const target of ['p05g01', 'p05', 'p04', 'exec01', 'admin']) {
    r = await rpc('tk_reset_password', { p_token: P4, p_login_id: target });
    ok(r.status === 403, `파트장은 ${target} 초기화 불가`, r.status);
  }
  r = await rpc('tk_accounts_generate', { p_token: P4, p_part_no: 4 });
  ok(r.status === 403, '파트장은 계정 발급 불가', r.status);
  r = await rpc('tk_account_update', { p_token: P4, p_login_id: 'p04g01', p_active: false });
  ok(r.status === 403, '파트장은 계정 중지 불가', r.status);
  r = await rpc('tk_import_members', { p_token: P4, p_cohort_id: null, p_rows: [] });
  ok(r.status === 403, '파트장은 명단 일괄 올리기 불가', r.status);
}

section('간부 권한');
{
  let r = await rpc('tk_get_part', { p_token: EX, p_part_no: 5 });
  ok(r.status === 200, '모든 파트 조회');
  r = await rpc('tk_set_checks', { p_token: EX, p_items: [{ m: M5, d: 1, v: true }] });
  ok(r.status === 200, '모든 파트 체크 수정');
  r = await rpc('tk_reset_password', { p_token: EX, p_login_id: 'p05' });
  ok(r.status === 200, '파트장 비밀번호 초기화');
  PW.p05 = r.body.password;
  r = await rpc('tk_reset_password', { p_token: EX, p_login_id: 'admin' });
  ok(r.status === 403, '간부는 최고 관리자 초기화 불가', r.status);
  r = await rpc('tk_reset_password', { p_token: EX, p_login_id: 'exec01' });
  ok(r.status === 403, '본인 계정은 초기화가 아니라 비밀번호 변경으로', r.status);
  r = await rpc('tk_account_create', { p_token: EX, p_login_id: 'exec02', p_role: 'exec' });
  ok(r.status === 403, '간부는 간부 계정 생성 불가', r.status);
  r = await rpc('tk_account_create', { p_token: EX, p_login_id: 'p04g09', p_role: 'leader', p_part_no: 4, p_group_no: 9 });
  ok(r.status === 200, '간부는 조장 계정 직접 생성 가능');
  r = await rpc('tk_account_update', { p_token: EX, p_login_id: 'p04g09', p_active: false });
  ok(r.status === 200, '계정 사용 중지');
  r = await rpc('tk_login', { p_login_id: 'p04g09', p_password: 'x' });
  ok(r.body.ok === false, '중지된 계정은 로그인 불가');
  r = await rpc('tk_accounts', { p_token: EX });
  ok(r.body.length === 8, '전체 계정 목록', r.body.length);
  r = await rpc('tk_logs', { p_token: EX, p_limit: 5 });
  ok(r.status === 200 && r.body.length === 5, '기록 조회');
}

section('전체 현황 계산');
{
  // 알려진 값으로 맞춘다: 4파트 1조 5명, 기준 6일차(읽기일 1,2,4,5,6 = 5일)
  sql(`update app.members set checks = repeat('0', 151), status = 'active', dropped_day = null;`);
  const set = (code, days, status) => sql(`update app.members set status = '${status}',
    checks = (select string_agg(case when d = any(array[${days.join(',') || 'null'}]::int[]) then '1' else '0' end, '' order by d)
                from generate_series(1, 151) d) where code = '${code}';`);
  set('4040100', [1, 2, 4, 5, 6], 'active');   // 완주
  set('4040101', [1, 2, 4], 'active');         // 2일 밀림
  set('4040102', [1, 6], 'unknown');           // 미확인도 대상
  set('4040103', [1, 2], 'dropped');           // 포기: 참여자 통계에서 제외, 전체 대비에는 포함
  set('4040104', [], 'active');
  let r = await rpc('tk_overview', { p_token: EX, p_cohort_id: null, p_ref_day: 6 });
  ok(r.status === 200 && r.body.ref_day === 6 && r.body.reading_days === 5, '기준 6일차 → 읽기일 5일', r.body && [r.body.ref_day, r.body.reading_days]);
  const g = r.body.groups.find(x => x.part === 4 && x.group === 1);
  ok(g.initial === 5 && g.active === 3 && g.unknown === 1 && g.dropped === 1, '인원 분류', g);
  ok(g.done_ref === 2, '기준일 완료 2명(포기자 제외)', g.done_ref);
  ok(g.cum === 10 && g.cum_all === 12, '누적 체크: 참여자 10, 전체 12', [g.cum, g.cum_all]);
  ok(g.behind === 3, '밀린 인원 3명', g.behind);
  ok(g.behind3 === 2, '3일 이상 밀린 인원 2명', g.behind3);
  ok(JSON.stringify(r.body.daily['4']) === JSON.stringify([3, 2, 0, 2, 1, 2]), '일자별 완료 인원', r.body.daily['4']);
  r = await rpc('tk_overview', { p_token: EX, p_cohort_id: null, p_ref_day: 3 });
  ok(r.body.ref_day === 2 && r.body.reading_days === 2, '기준일이 주일이면 직전 읽기일로', [r.body.ref_day, r.body.reading_days]);
  ok(r.body.groups.length === 3, '조 3개 집계');
}

section('입력값 방어');
{
  let r = await rpc('tk_set_status', { p_token: L1, p_member_id: M1, p_status: null });
  ok(r.status === 400, '상태 값이 비면 400', r.status);
  r = await rpc('tk_account_create', { p_token: SUPER, p_login_id: 'nullrole', p_role: null });
  ok(r.status === 400 && !JSON.stringify(r.body).includes('$2a$'), '역할이 비면 400(해시 노출 없음)', r.body);
  r = await rpc('tk_get_group', { p_token: L1, p_part_no: null, p_group_no: null });
  ok(r.status === 403, '파트·조 번호가 비면 거부', r.status);
  r = await rpc('tk_save_member', { p_token: P4, p_member: { part_no: 4, group_no: 2, name: '포기자', status: 'dropped', dropped_day: 99999 } });
  ok(r.status === 200 && r.body.member.dd === 151, '포기 일차는 범위 안으로 보정', r.body);
  await rpc('tk_delete_member', { p_token: EX, p_member_id: r.body.member.id });
  r = await rpc('tk_save_member', { p_token: P4, p_member: { part_no: 4, group_no: 2, name: 'x'.repeat(41) } });
  ok(r.status === 400, '이름 길이 제한', r.status);
  ok(sql(`select app.auto_code('4', 100, 5, 103);`) === '410005103' && sql(`select app.auto_code('4', 4, 6, 0);`) === '4040600', '100 이상 번호도 잘리지 않음');
  r = await rpc('tk_import_members', { p_token: EX, p_cohort_id: null, p_rows: [{ part: 5, group: 1, name: '동명' }, { part: 5, group: 1, name: '동명' }] });
  ok(r.body.inserted === 2, '같은 조의 동명이인은 두 사람으로 등록', r.body);
  r = await rpc('tk_import_members', { p_token: EX, p_cohort_id: null, p_rows: [{ part: 5, group: 1, name: '동명' }, { part: 5, group: 1, name: '동명' }] });
  ok(r.body.inserted === 0 && r.body.unchanged === 2, '다시 올려도 늘어나지 않음', r.body);
  sql(`delete from app.members where name = '동명';`);
  r = await rpc('tk_cohort_save', { p_token: EX, p_cohort: { name: '잘못', start_date: '2027-01-01', schedule: 'x' } });
  ok(r.status === 400, '진도표 형식 오류는 400', r.status);
  r = await rpc('tk_cohort_save', { p_token: EX, p_cohort: { name: '정리', start_date: '2027-01-01', schedule: [{ t: 'a', s: true }, { t: 'b', s: 'x' }, { t: 'c' }] } });
  ok(sql(`select schedule::text from app.cohorts where name = '정리';`) === '[{"s": 1, "t": "a"}, {"s": 0, "t": "b"}, {"s": 0, "t": "c"}]', '진도표 값 정리(s 는 0/1)', sql(`select schedule::text from app.cohorts where name = '정리';`));
  sql(`delete from app.cohorts where name = '정리';`);
}

section('기존 체크 가져오기');
{
  let r = await rpc('tk_import_checks', { p_token: EX, p_cohort_id: null,
    p_data: { '4040104': [1, 2, 3, 4, 999], '9999999': [1] } });
  ok(r.status === 200 && r.body.checks === 3 && r.body.missing.length === 1, '3건 반영(주일·범위 밖 제외), 없는 번호 1건 보고', r.body);
  r = await rpc('tk_import_checks', { p_token: EX, p_cohort_id: null, p_data: { '4040104': [1, 2] } });
  ok(r.body.checks === 0, '다시 가져와도 중복 없음');
  ok(sql(`select left(checks, 5) from app.members where code = '4040104';`) === '11010', '가져온 체크 비트');
}

section('기수 관리');
{
  const sched = Array.from({ length: 10 }, (_, i) => ({ t: i % 7 === 2 ? '주일' : '본문 ' + (i + 1), s: i % 7 === 2 ? 1 : 0 }));
  let r = await rpc('tk_cohort_save', { p_token: EX, p_cohort: { name: '5기', code_prefix: '5', start_date: '2027-07-01', schedule: sched } });
  ok(r.status === 200, '새 기수 생성', r.body);
  const C5 = r.body.id;
  ok(sql(`select is_active from app.cohorts where id = ${C5};`) === 'f', '새 기수는 자동으로 진행 기수가 되지 않음');
  r = await rpc('tk_import_members', { p_token: EX, p_cohort_id: C5, p_rows: [{ part: 4, group: 1, name: '오기조원', leader: true }] });
  ok(r.body.inserted === 1, '새 기수에 명단 등록');
  ok(sql(`select code || ':' || length(checks) from app.members where name = '오기조원';`) === '5040100:10', '새 기수 고유번호·일차 수');
  r = await rpc('tk_me', { p_token: L1 });
  ok(r.body.cohort.name === '4기', '조장은 여전히 진행 기수(4기)');
  r = await rpc('tk_get_group', { p_token: L1, p_part_no: 4, p_group_no: 1, p_cohort_id: C5 });
  ok(r.body.group.members.length === 5, '조장이 기수 번호를 넣어도 진행 기수만 보임');
  r = await rpc('tk_get_group', { p_token: EX, p_part_no: 4, p_group_no: 1, p_cohort_id: C5 });
  ok(r.body.group.members.length === 1, '간부는 다른 기수 조회 가능');
  r = await rpc('tk_cohort_activate', { p_token: P4, p_cohort_id: C5 });
  ok(r.status === 403, '파트장은 기수 전환 불가', r.status);
  r = await rpc('tk_cohort_activate', { p_token: EX, p_cohort_id: C5 });
  ok(r.status === 200, '간부가 기수 전환');
  r = await rpc('tk_get_group', { p_token: L1, p_part_no: 4, p_group_no: 1 });
  ok(r.body.group.members.length === 1 && r.body.group.members[0].name === '오기조원', '같은 조장 계정이 새 기수 조를 봄');
  const OLD = Number(sql(`select id from app.members where code = '4040100';`));
  r = await rpc('tk_set_checks', { p_token: L1, p_items: [{ m: OLD, d: 1, v: false }] });
  ok(r.status === 403, '지난 기수 체크는 조장이 수정 불가', r.status);
  r = await rpc('tk_cohort_save', { p_token: EX, p_cohort: { id: C5, schedule: sched.slice(0, 8) } });
  ok(r.status === 200 && sql(`select length(checks) from app.members where name = '오기조원';`) === '8', '진도표를 줄이면 체크 길이도 맞춤');
  await rpc('tk_cohort_activate', { p_token: EX, p_cohort_id: 1 });
}

section('비밀번호 변경·잠금·로그아웃');
{
  let r = await rpc('tk_change_password', { p_token: L1, p_old: 'wrong', p_new: 'new-password-1' });
  ok(r.status === 400, '현재 비밀번호가 틀리면 거부', r.status);
  r = await rpc('tk_change_password', { p_token: L1, p_old: PW.p04g01, p_new: 'short' });
  ok(r.status === 400, '8자 미만 거부', r.status);
  r = await rpc('tk_change_password', { p_token: L1, p_old: PW.p04g01, p_new: 'p04g01' });
  ok(r.status === 400, '아이디와 같은 비밀번호 거부', r.status);
  const L1b = await login('p04g01', PW.p04g01);
  r = await rpc('tk_change_password', { p_token: L1, p_old: PW.p04g01, p_new: 'new-password-1' });
  ok(r.status === 200, '비밀번호 변경');
  r = await rpc('tk_me', { p_token: L1 });
  ok(r.status === 200 && r.body.me.must_change === false, '변경한 기기는 로그인 유지');
  r = await rpc('tk_me', { p_token: L1b });
  ok(r.status === 401, '다른 기기의 로그인은 끊김', r.status);
  for (let i = 0; i < 10; i++) await rpc('tk_login', { p_login_id: 'p04g01', p_password: 'bad' + i });
  r = await rpc('tk_login', { p_login_id: 'p04g01', p_password: 'new-password-1' });
  ok(r.body.ok === false && /1분/.test(r.body.error), '10회 실패하면 1분 잠금', r.body);
  r = await rpc('tk_me', { p_token: L1 });
  ok(r.status === 200, '잠금 중에도 이미 로그인한 기기는 계속 사용');
  sql(`update app.accounts set locked_until = now() - interval '1 second' where login_id = 'p04g01';`);
  r = await rpc('tk_login', { p_login_id: 'p04g01', p_password: 'new-password-1' });
  ok(r.body.ok === true, '잠금이 풀리면 로그인');
  sql(`update app.accounts set fail_count = 10, locked_until = now() - interval '1 second' where login_id = 'p04g01';`);
  await rpc('tk_login', { p_login_id: 'p04g01', p_password: 'bad' });
  ok(sql(`select fail_count || ':' || (locked_until is null) from app.accounts where login_id = 'p04g01';`) === '1:true', '잠금이 지나면 실패 횟수를 처음부터 다시 셈');
  await rpc('tk_logout', { p_token: L1 });
  r = await rpc('tk_me', { p_token: L1 });
  ok(r.status === 401, '로그아웃하면 토큰 무효', r.status);
  sql(`update app.sessions set expires_at = now() - interval '1 second' where account_id = (select id from app.accounts where login_id = 'p04');`);
  r = await rpc('tk_me', { p_token: P4 });
  ok(r.status === 401, '만료된 로그인은 무효', r.status);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
