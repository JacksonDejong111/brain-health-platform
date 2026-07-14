-- 0022_aggregate_view_no_existence_leak.sql
-- Audit fix M1: the employer aggregate view returned a SUPPRESSED row for a micro-tenant (1-4 enrolled)
-- but NO row for a 0-enrolled tenant, letting an employer distinguish "1-4 people opted into the
-- brain-health/dementia benefit" from "nobody did" (GDPR Art. 9 / ADA voluntary-wellness re-identification
-- for tiny tenants). Rebuild the view to ALWAYS return exactly one row for the caller's tenant (aggregate
-- WITHOUT group by, so a count of 0 still yields a row), suppressed below the k-anonymity floor -- so a
-- 0-participant tenant and a 1-4-participant tenant are indistinguishable. Counts are still nulled below
-- the floor; at/above the floor the real aggregate shows. security_invoker=false unchanged.

create or replace view tenant_engagement_metrics
  with (security_invoker = false) as
  select
    app.jwt_tenant() as tenant_id,
    (cnt.enrolled < app.min_aggregate_cell()) as suppressed,
    case when cnt.enrolled >= app.min_aggregate_cell() then cnt.enrolled end       as enrolled,
    case when cnt.enrolled >= app.min_aggregate_cell() then cnt.active end          as active,
    case when cnt.enrolled >= app.min_aggregate_cell() then cnt.total_sessions end  as total_sessions
  from (
    select
      count(*) as enrolled,
      count(*) filter (where p.monitoring_status in ('active', 'baseline')) as active,
      (select count(*) from sessions s
         join participants pp on pp.id = s.participant_id
        where pp.tenant_id = app.jwt_tenant()) as total_sessions
    from participants p
    where p.tenant_id = app.jwt_tenant()
  ) cnt;

grant select on tenant_engagement_metrics to app_employer;
