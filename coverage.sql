SET LOCAL search_path=police,pg_catalog;
CREATE TABLE coverage_board (
 board uuid PRIMARY KEY REFERENCES webos_shifts.staffing_board(id),
 exercise uuid NOT NULL REFERENCES agency, duty text NOT NULL CHECK(length(duty) BETWEEN 1 AND 120),
 linked_by text NOT NULL, linked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Limit the roster picker to boards the signed administrator manages in Shifts.
CREATE FUNCTION managed_coverage(who text)
RETURNS TABLE(id uuid,site text,week date) LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog AS $$
 SELECT b.id,b.site_name,b.week FROM webos_shifts.staffing_board b
 WHERE webos_shifts.staffing_manager(b,who)
 AND EXISTS(SELECT FROM webos_shifts.staffing_publication p WHERE p.board=b.id)
 ORDER BY b.week DESC,b.site_name,b.id
$$;
REVOKE ALL ON FUNCTION managed_coverage(text) FROM PUBLIC;

-- Resolve the published roster and its employee/account binding together. No private
-- leave, case or attendance narratives cross into the dispatch desk.
CREATE FUNCTION published_dispatch_duties(agency_id uuid, instant timestamptz)
RETURNS TABLE(board uuid,site text,version bigint,slot text,starts timestamptz,ends timestamptz,actor text,status text,site_key jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE cfg record; issue jsonb;
BEGIN
 FOR cfg IN SELECT b AS roster,cb.duty FROM police.coverage_board cb
   JOIN webos_shifts.staffing_board b ON b.id=cb.board
   WHERE cb.exercise=agency_id AND b.week BETWEEN (instant AT TIME ZONE b.zone)::date-7 AND (instant AT TIME ZONE b.zone)::date+1
 LOOP
   BEGIN
     issue:=webos_shifts.staffing_published(cfg.roster,NULL);
   EXCEPTION WHEN SQLSTATE 'WF409' OR SQLSTATE 'WF404' OR no_data_found THEN
     RETURN QUERY SELECT (cfg.roster).id,(cfg.roster).site_name,NULL::bigint,NULL::text,NULL::timestamptz,NULL::timestamptz,NULL::text,'Roster unavailable'::text,NULL::jsonb;
     CONTINUE;
   END;
   RETURN QUERY SELECT (cfg.roster).id,(cfg.roster).site_name,(issue->>'revision')::bigint,
     x->>'id',lower(span),upper(span),staff.actor,
     CASE WHEN staff.actor IS NULL THEN 'Uncovered'
          WHEN d.id IS NULL THEN 'Scheduled' ELSE 'On duty' END,
     jsonb_build_array((cfg.roster).business,(cfg.roster).item,(cfg.roster).site)
   FROM jsonb_array_elements(issue->'rows') x
   CROSS JOIN LATERAL webos_shifts.staffing_span(x,(cfg.roster).zone) span
   LEFT JOIN webos_shifts.staffing_person p ON p.board=(cfg.roster).id AND p.employee=x->>'assigneeId'
   LEFT JOIN webos_teams.member member ON member.business=(cfg.roster).business AND member.subject=p.worker AND member.role='worker'
   LEFT JOIN (police.staff_account staff JOIN police.seat s USING(exercise,actor))
     ON staff.exercise=agency_id AND staff.subject=member.subject AND s.role='dispatcher'
   LEFT JOIN police.duty_shift d ON d.exercise=agency_id AND d.actor=staff.actor AND d.ended IS NULL
   WHERE x->>'role'=cfg.duty AND upper(span)>instant AND lower(span)<=instant+interval '1 day';
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION published_dispatch_duties(uuid,timestamptz) FROM PUBLIC;
