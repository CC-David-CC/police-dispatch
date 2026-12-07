CREATE OR REPLACE VIEW police.incident_responsibility AS
SELECT c.exercise,c.id,coalesce(relief.actor,origin.actor) AS actor,
        relief.accepted_at, duty.started IS NOT NULL AS on_duty
        FROM police.call c LEFT JOIN LATERAL (
          SELECT actor,accepted_at FROM (SELECT ack.actor,ack.accepted_at FROM police.shift_handover_call hc
          JOIN police.shift_handover_ack ack USING(exercise,handover)
          WHERE (hc.exercise,hc.call)=(c.exercise,c.id) UNION ALL SELECT e.actor,e.at FROM police.event e
          WHERE (e.exercise,e.call)=(c.exercise,c.id) AND e.kind='Dispatch coverage accepted'
          ) decisions ORDER BY accepted_at DESC LIMIT 1
        ) relief ON true LEFT JOIN LATERAL (
          SELECT e.actor FROM police.event e JOIN police.seat s USING(exercise,actor)
          WHERE (e.exercise,e.call)=(c.exercise,c.id) AND s.role='dispatcher' ORDER BY e.id LIMIT 1
        ) origin ON true LEFT JOIN police.duty_shift duty ON duty.exercise=c.exercise
        AND duty.actor=coalesce(relief.actor,origin.actor) AND duty.ended IS NULL;
