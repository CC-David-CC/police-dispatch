-- Add to the existing police schema in the same transaction as the other upgrades.
SET search_path TO police, pg_catalog;
ALTER TABLE exercise DROP CONSTRAINT exercise_profile_check;
CREATE TABLE agency (
 exercise uuid PRIMARY KEY REFERENCES exercise,
 mode text NOT NULL CHECK (mode IN ('operational','training'))
);
CREATE TABLE staff_account (
 exercise uuid REFERENCES agency, subject text NOT NULL, actor text NOT NULL,
 PRIMARY KEY (exercise,subject), UNIQUE (exercise,actor),
 FOREIGN KEY (exercise,actor) REFERENCES seat
);
CREATE TABLE duty_shift (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, exercise uuid NOT NULL,
 actor text NOT NULL, started timestamptz NOT NULL DEFAULT clock_timestamp(),
 ended timestamptz, FOREIGN KEY (exercise,actor) REFERENCES staff_account(exercise,actor)
);
CREATE UNIQUE INDEX one_open_shift ON duty_shift(exercise,actor) WHERE ended IS NULL;
