-- Run only in a fresh disposable database. Reproduces the consumed source keys and fields.
CREATE SCHEMA webos_helpdesk;
CREATE SCHEMA webos_shifts;
CREATE TABLE webos_helpdesk.incident_case (id uuid PRIMARY KEY, statement text, reporter text, filed_at timestamptz, location text);
CREATE TABLE webos_shifts.patrol_observation (nonce uuid PRIMARY KEY, note text, actor text, observed_at timestamptz);
CREATE SCHEMA police_rehearsal;
CREATE FUNCTION police_rehearsal.observe(text,text) RETURNS uuid LANGUAGE sql AS $$
 INSERT INTO webos_shifts.patrol_observation(nonce,actor,note,observed_at)
 VALUES(gen_random_uuid(),$1,$2,clock_timestamp()) RETURNING nonce
$$;
CREATE TABLE webos_helpdesk.incident_photo (
 id uuid PRIMARY KEY, incident uuid NOT NULL REFERENCES webos_helpdesk.incident_case,
 filename text NOT NULL, original bigint NOT NULL
);
CREATE TABLE webos_shifts.patrol_round (patrol uuid,ordinal integer,checkpoint text,PRIMARY KEY(patrol,ordinal));
ALTER TABLE webos_shifts.patrol_observation ADD COLUMN patrol uuid, ADD COLUMN round_no integer,
 ADD UNIQUE(patrol,round_no), ADD FOREIGN KEY(patrol,round_no) REFERENCES webos_shifts.patrol_round;
