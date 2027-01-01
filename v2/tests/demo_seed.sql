-- 시연·성능 확인용 가짜 데이터(30파트 · 약 6,000명). 실제 DB에는 실행하지 마세요.
-- 파트마다 성실도가 다르고, 뒤로 갈수록 체크가 줄며, 일부는 중도 포기·미확인 상태입니다.
do $$
declare
  c app.cohorts; gid int; p int; g int; n int; upto int := 47; rate float;
begin
  select * into c from app.cohorts where name = '4기';
  delete from app.parts where cohort_id = c.id;
  perform setseed(0.42);
  for p in 1..30 loop
    rate := 0.55 + random() * 0.4;
    for g in 1..(9 + (p % 4)) loop
      gid := app.ensure_group(c, p, g);
      n := 14 + floor(random() * 10)::int;
      insert into app.members (cohort_id, group_id, seq, code, name, is_leader, status, dropped_day, checks)
      select c.id, gid, s, app.auto_code('4', p, g, s), '조원' || p || '-' || g || '-' || s, s = 0, st,
             case when st = 'dropped' then dd end,
             (select string_agg(case when d > upto or (c.schedule -> (d - 1) ->> 's')::int = 1 then '0'
                                     when st = 'dropped' and d >= dd then '0'
                                     when random() < least(0.98, rate * dil * (1.08 - d * 0.004)) then '1' else '0' end, '' order by d)
                from generate_series(1, 151) d)
        from (select s, case when r < 0.14 then 'dropped' when r < 0.14 + (case when p % 5 = 0 then 0.25 else 0.04 end) then 'unknown' else 'active' end as st,
                     5 + floor(random() * 35)::int as dd, 0.6 + random() * 0.5 as dil
                from (select s, random() as r from generate_series(0, n - 1) s) x) y;
    end loop;
  end loop;
end $$;
select app.bootstrap_super('admin', 'super-secret-1');
select count(*) as members from app.members;
