// 화면 테스트 — 실제 브라우저(Playwright)로 로그인부터 체크·명단·계정까지 확인한다.
//   준비: 비어 있는 DB 에 01_install.sql, 02_seed_cohort4.sql 적용 + PostgREST, 그리고 v2 폴더를 정적 서버로 띄운다.
//   APP_URL=http://127.0.0.1:54331/ API_URL=http://127.0.0.1:54330 node e2e.test.mjs
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const APP = process.env.APP_URL || 'http://127.0.0.1:54331/';
const API = process.env.API_URL || 'http://127.0.0.1:54330';
const PSQL = process.env.PSQL || 'psql -h 127.0.0.1 -p 54329 -U postgres -d tongdok';
const SHOTS = process.env.SHOTS || '';
const sql = q => execSync(`${PSQL} -qtA -v ON_ERROR_STOP=1`, { input: q }).toString().trim();

let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) pass++; else { fail++; console.log('  ✗ ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } };
const section = n => console.log('· ' + n);

sql(`select app.bootstrap_super('admin', 'super-secret-1');`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.route('**/config.js', r => r.fulfill({ contentType: 'application/javascript',
  body: `window.TK_CONFIG = { API_BASE: ${JSON.stringify(API)}, APP_NAME: 'BBF 성경통독 체크표', ORG_NAME: 'BBF' };` }));
const shot = async name => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const toast = async re => { await page.waitForFunction(r => new RegExp(r).test((document.querySelector('#toast') || {}).textContent || ''), re.source, { timeout: 5000 }); };
const confirmOk = async () => { await page.click('#confirmOk'); };
async function login(id, pw) {
  await page.fill('input[name=id]', id);
  await page.fill('input[name=pw]', pw);
  await page.click('#loginForm button');
}
async function logout() {
  await page.click('[data-act=menu]');
  await page.click('.sheet [data-act=logout]');
  await page.waitForSelector('#loginForm');
}
const clip = () => page.evaluate(() => navigator.clipboard.readText());

// ---------------------------------------------------------------- 로그인
section('로그인 화면');
await page.goto(APP);
await page.waitForSelector('#loginForm');
ok(await page.isHidden('#top'), '로그인 전에는 머리말이 보이지 않음');
await login('admin', 'wrong-password');
await page.waitForFunction(() => document.querySelector('#loginErr').textContent.length > 0);
ok(/올바르지/.test(await page.textContent('#loginErr')), '틀린 비밀번호 안내');
await shot('01-login');
await login('admin', 'super-secret-1');
await page.waitForSelector('#execBody');
ok(page.url().endsWith('#/x'), '간부는 전체 대시보드로 이동', page.url());

// ---------------------------------------------------------------- 명단 올리기
section('명단 올리기(붙여넣기)');
await page.click('[data-act=tab][data-v=admin]');
await page.click('#sec-roster summary');
const lines = ['파트\t조\t이름\t구분'];
const names = '가나다라마바사아자차카타'.split('');
for (let g = 1; g <= 2; g++) for (let i = 0; i < 6; i++) lines.push(`4파트\t${g}조\t김${names[(g - 1) * 6 + i]}\t${i === 0 ? '조장' : '조원'}`);
for (let i = 0; i < 4; i++) lines.push(`5파트\t1조\t이${names[i]}\t${i === 0 ? '조장' : ''}`);
lines.push('\t\t\t');
lines.push('6파트\t\t조번호없음\t');
await page.fill('#impText', lines.join('\n'));
await page.click('[data-act=impparse]');
await page.waitForSelector('[data-act=imprun]');
ok(/16명 올리기/.test(await page.textContent('[data-act=imprun]')), '16명 인식(빈 줄 제외)', await page.textContent('[data-act=imprun]'));
ok(/건너뛰는 줄 1개/.test(await page.textContent('#impPreview')), '조 번호 없는 줄은 건너뛴다고 안내');
ok(/조장 3명/.test(await page.textContent('#impPreview')), '조장 3명 인식');
ok(await page.inputValue('[data-map=leader]') === '3', '"구분" 열을 조장 여부로 자동 연결');
await shot('02-roster-preview');
await page.click('[data-act=imprun]');
await confirmOk();
await toast(/새로 추가 16명/);
ok(sql(`select count(*) from app.members;`) === '16', 'DB 에 16명 등록');
ok(sql(`select count(*) from app.members where is_leader;`) === '3', '조장 3명');
ok(sql(`select count(*) from app.members where status = 'unknown';`) === '16', '처음 상태는 모두 미확인');

// ---------------------------------------------------------------- 계정 발급
section('계정 일괄 발급');
await page.click('#sec-accounts summary');
await page.click('[data-act=genall]');
await confirmOk();
await page.waitForSelector('.issued table');
const issued = await page.$$eval('.issued tbody tr', trs => trs.map(tr => Array.from(tr.children).map(td => td.textContent)));
ok(issued.length === 5, '파트장 2 + 조장 3 = 5개 발급', issued.length);
const PW = Object.fromEntries(issued.map(r => [r[2], r[3]]));
ok(PW.p04 && PW.p04g01 && PW.p04g02 && PW.p05 && PW.p05g01, '아이디 규칙');
await shot('03-accounts-issued');
await page.click('[data-act=genall]');
await confirmOk();
await page.waitForFunction(() => /새로 발급할 계정이 없어요/.test(document.querySelector('#issued').textContent));
ok(true, '다시 발급해도 중복 없음');
await logout();

// ---------------------------------------------------------------- 조장
section('조장: 첫 로그인·체크');
await login('p04g01', PW.p04g01);
await page.waitForSelector('#pwForm');
ok(await page.isHidden('#top'), '비밀번호를 바꾸기 전에는 다른 화면으로 갈 수 없음');
ok((await page.$('#pwForm input[name=old]')) === null, '방금 쓴 임시 비밀번호는 다시 묻지 않음');
await page.fill('#pwForm input[name=pw]', 'leader-pass-1');
await page.fill('#pwForm input[name=pw2]', 'leader-pass-2');
await page.click('#pwForm button');
ok(/서로 달라요/.test(await page.textContent('#pwErr')), '확인 칸이 다르면 안내');
await page.fill('#pwForm input[name=pw2]', 'leader-pass-1');
await page.click('#pwForm button');
await page.waitForSelector('.hero');
ok(page.url().endsWith('#/g/4/1'), '조장은 본인 조 화면으로', page.url());
ok(/4파트 1조/.test(await page.textContent('#hTitle')), '제목에 파트·조 표시');
ok((await page.$$('#tabBody .rows > .mrow')).length === 6, '조원 6명 표시');
ok(/확인이 필요한 조원 6명/.test(await page.textContent('.notice')), '미확인 안내');
await shot('04-leader-day');

const today = Number(sql(`select least(greatest((now() at time zone 'Asia/Seoul')::date - date '2027-01-01' + 1, 1), 151);`));
const todayRest = sql(`select coalesce((schedule -> ${today - 1} ->> 's')::int, 0) from app.cohorts where name = '4기';`) === '1';
const day = todayRest ? today - 1 : today;
if (todayRest) await page.click('.row-btns [data-act=day]');
await page.click('.mrow:nth-child(1) .check');
await page.click('.mrow:nth-child(2) .mmain');
await page.waitForFunction(() => document.querySelector('#syncText').textContent === '저장됨');
ok(sql(`select count(*) from app.members where substr(checks, ${day}, 1) = '1';`) === '2', '체크 2건이 서버에 저장', sql(`select count(*) from app.members where substr(checks, ${day}, 1) = '1';`));
ok(/^2/.test(await page.textContent('.hero-num b')), '상단 숫자 갱신');
await page.click('.mrow:nth-child(2) .check');
await page.waitForFunction(() => document.querySelector('#syncText').textContent === '저장됨');
ok(sql(`select count(*) from app.members where substr(checks, ${day}, 1) = '1';`) === '1', '체크 해제 저장');

await page.click('[data-act=kakao]');
await toast(/복사/);
const k = await clip();
ok(new RegExp(`^1조 .*${day}일차\\n완료 1/6\\(${day}일차 완독률17%\\)\\n4040100\\n\\n미완료 5/6\\n4040101`).test(k), '카톡 문구 양식', k);
ok(!/김/.test(k), '카톡 문구에 실명 없음');

section('조장: 참여 상태');
await page.click('.mrow:nth-child(6) [data-act=member]');
await page.waitForSelector('.sheet .seg');
await page.click('.sheet [data-act=status][data-v=dropped]');
await toast(/중도 포기/);
await page.click('.sheet-x');
ok((await page.$$('#tabBody > .rows > .mrow')).length === 5, '포기자는 체크 목록에서 빠짐');
ok(/중도 포기 1명/.test(await page.textContent('.dropped')), '접힌 포기자 구역에 표시');
ok(/ \/ 5명/.test(await page.textContent('.hero-num')), '대상 인원이 5명으로');
ok((await page.$('.sheet [data-act=editmember]')) === null, '조장에게는 이름 수정 버튼 없음');
for (const tab of ['member', 'matrix', 'plan']) { await page.click(`[data-act=tab][data-v=${tab}]`); await page.waitForTimeout(80); }
ok((await page.$$('.plan li')).length === 151, '진도표 151일');
await page.click('[data-act=tab][data-v=matrix]');
ok((await page.$$('.matrix tbody tr')).length === 5, '전체표 5명');
await shot('05-leader-matrix');

section('조장: 범위 밖 접근');
await page.goto(APP + '#/g/4/2');
await page.waitForFunction(() => location.hash === '#/g/4/1');
ok(true, '다른 조 주소를 넣어도 본인 조로 돌아옴');
await page.goto(APP + '#/x');
await page.waitForFunction(() => location.hash === '#/g/4/1');
ok(true, '간부 화면 주소를 넣어도 본인 조로 돌아옴');

section('오프라인 보관');
await page.click('[data-act=tab][data-v=day]');
await page.route(API + '/rpc/tk_set_checks', r => r.abort());
await page.click('.mrow:nth-child(3) .check');
await page.waitForFunction(() => /보관 중/.test(document.querySelector('#syncText').textContent));
ok(/1건은 이 기기에 보관/.test(await page.textContent('#syncText')), '저장 실패 시 기기에 보관 표시');
await page.reload();
await page.waitForSelector('.hero');
ok(await page.$eval('.mrow:nth-child(3)', el => el.classList.contains('on')), '새로 열어도 보관한 체크가 화면에 유지');
await page.unroute(API + '/rpc/tk_set_checks');
await page.click('[data-act=refresh]');
await page.waitForFunction(() => document.querySelector('#syncText').textContent === '저장됨');
ok(sql(`select count(*) from app.members where substr(checks, ${day}, 1) = '1';`) === '2', '연결되면 자동으로 저장');
await logout();

// ---------------------------------------------------------------- 파트장
section('파트장: 대시보드');
await login('p04', PW.p04);
await page.waitForSelector('#pwForm');
await page.fill('#pwForm input[name=pw]', 'part-pass-01');
await page.fill('#pwForm input[name=pw2]', 'part-pass-01');
await page.click('#pwForm button');
await page.waitForSelector('.tiles');
ok(page.url().endsWith('#/p/4'), '파트장은 담당 파트 대시보드로', page.url());
ok((await page.$$('.grouplist li')).length === 2, '조 2개 표시');
ok(/2 \/ 11명/.test(await page.textContent('.tiles')), '기준일 완료 2/11(포기 1명 제외)', await page.textContent('.tiles .tile'));
ok(/92%/.test(await page.textContent('.tile:nth-child(4)')), '유지율 11/12 = 92%', await page.textContent('.tile:nth-child(4)'));
ok((await page.$('#trend svg')) !== null, '추이 그래프 표시');
await page.click('[data-act=kakaoall]');
await toast(/복사/);
ok(/4기 4파트 현황[\s\S]*전체 완독 2\/11명 \(18%\)[\s\S]*1조 2\/5 \(40%\)/.test(await clip()), '전체 조 요약 카톡 문구', await clip());
await shot('06-part-dash');

section('파트장: 명단 수정');
await page.click('[data-act=tab][data-v=roster]');
await page.click('section:nth-of-type(3) .mrow:nth-child(2) .mmain');
await page.waitForSelector('#pmForm');
await page.fill('#pmForm input[name=name]', '김개명');
await page.selectOption('#pmForm select[name=group_no]', '1');
await page.selectOption('#pmForm select[name=status]', 'active');
await page.click('#pmForm .key');
await toast(/수정했어요/);
ok(sql(`select g.no || ':' || m.status from app.members m join app.groups g on g.id = m.group_id where m.name = '김개명';`) === '1:active', '이름 정정 + 조 이동 + 상태 변경');
await page.click('section:nth-of-type(2) [data-act=addto]');
await page.fill('#pmForm input[name=name]', '새조원');
await page.click('#pmForm .key');
await toast(/추가했어요/);
ok(sql(`select count(*) from app.members where name = '새조원';`) === '1', '조원 추가');
ok((await page.$('#pmForm [data-act=del]')) === null, '파트장에게는 삭제 버튼 없음');
await shot('07-part-roster');

section('파트장: 조장 비밀번호 초기화');
await page.click('[data-act=tab][data-v=accounts]');
await page.waitForSelector('[data-act=resetpw]');
ok((await page.$$('[data-act=resetpw]')).length === 2, '담당 파트 조장 2명만 표시');
await page.click('[data-act=resetpw][data-v=p04g02]');
await confirmOk();
await page.waitForSelector('.pw-box');
const newPw = await page.textContent('.pw-box div:nth-child(2) b');
ok(newPw.length === 8 && newPw !== PW.p04g02, '새 임시 비밀번호 표시');
await page.click('.sheet-x');
await page.goto(APP + '#/p/5');
await page.waitForFunction(() => location.hash === '#/p/4');
ok(true, '다른 파트 주소를 넣어도 담당 파트로 돌아옴');
await page.goto(APP + '#/g/4/2');
await page.waitForSelector('.hero');
ok(/4파트 2조/.test(await page.textContent('#hTitle')), '파트장은 담당 파트의 조 화면을 열 수 있음');
await logout();
await login('p04g02', PW.p04g02);
await page.waitForFunction(() => document.querySelector('#loginErr').textContent.length > 0);
ok(true, '초기화 전 비밀번호로는 로그인 불가');
await login('p04g02', newPw);
await page.waitForSelector('#pwForm');
ok(true, '새 임시 비밀번호로 로그인');
await page.click('[data-act=logout]');
await page.waitForSelector('#loginForm');

// ---------------------------------------------------------------- 간부
section('간부: 전체 현황');
await login('admin', 'super-secret-1');
await page.waitForSelector('.hbars');
ok((await page.$$('.hbar')).length === 2, '파트 2개 막대');
ok((await page.$$('table.data tbody tr')).length === 2 && (await page.$('#trend svg')) !== null, '표와 추이 그래프');
await page.selectOption('#cmp', '4');
ok((await page.$$('#trend .ln')).length === 2 || (await page.$$('#trend circle.dot:not(.ring)')).length === 2, '파트 비교 시 2개 계열');
ok((await page.$('#trend .legend')) !== null, '2개 계열이면 범례 표시');
await shot('08-exec-over');
await page.click('[data-act=tab][data-v=collect]');
await page.waitForSelector('.tiles');
ok(/미확인이 남은 조/.test(await page.textContent('#execBody')), '취합 현황');
await shot('09-exec-collect');
await page.click('.hbar');
await page.waitForFunction(() => location.hash === '#/p/4');
await page.waitForSelector('#partBody .tiles');
ok((await page.isVisible('#hBack')), '간부가 파트 화면을 열면 뒤로 가기 표시');

section('간부: 이전 체크 가져오기·기수');
await page.goto(APP + '#/x');
await page.click('[data-act=tab][data-v=admin]');
await page.click('#sec-legacy summary');
await page.fill('#legacyText', JSON.stringify({ ok: true, checks: { '4040100': [1, 2, 3, 4], '4070300': [1, 2], '4070301': [2], 'zzz': [1] } }));
await page.click('[data-act=legacyrun]');
await confirmOk();
await page.waitForFunction(() => /완료:/.test(document.querySelector('#legacyMsg').textContent), null, { timeout: 8000 });
const lm = await page.textContent('#legacyMsg');
ok(/명단 자동 추가 2명/.test(lm) && /건너뜀 1명/.test(lm), '없는 고유번호 자동 추가·형식 밖은 건너뜀', lm);
ok(sql(`select p.no || '-' || g.no || ':' || m.is_leader from app.members m join app.groups g on g.id = m.group_id join app.parts p on p.id = g.part_id where m.code = '4070300';`) === '7-3:true', '고유번호에서 파트·조·조장 해석');
ok(sql(`select left(checks, 4) from app.members where code = '4040100';`).replace(/0/g, '').length >= 3, '기존 체크에 합쳐짐(주일 제외)');

await page.click('#sec-cohort summary');
await page.click('#sec-cohort details.sub summary');
await page.fill('#cohortForm input[name=name]', '5기');
await page.fill('#cohortForm input[name=prefix]', '5');
await page.fill('#cohortForm input[name=start]', '2027-07-01');
await page.click('[data-act=fillschedule]');
const filled = (await page.inputValue('#cohortForm textarea')).split('\n');
ok(filled.filter(x => x !== '주일').length === 129 && filled[3] === '주일', '본문 129일을 새 시작일에 맞춰 배치(7/4 일요일은 쉬는 날)', [filled.length, filled[3]]);
await page.click('#cohortForm .key');
await confirmOk();
await toast(/기수를 만들었어요/);
ok(sql(`select count(*) from app.cohorts;`) === '2' && sql(`select name from app.cohorts where is_active;`) === '4기', '새 기수 생성, 진행 기수는 그대로');
await page.waitForFunction(() => /5기/.test(document.querySelector('#hSub').textContent));
ok(/지난 기수 보기|5기/.test(await page.textContent('#hSub')), '새 기수를 보는 중으로 전환');
await shot('10-exec-admin');

ok(errors.length === 0, '브라우저 오류 없음', errors.slice(0, 5));
await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
