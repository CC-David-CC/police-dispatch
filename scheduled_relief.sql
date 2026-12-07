CREATE TABLE police.scheduled_relief (
 exercise uuid, handover bigint, shift bigint NOT NULL UNIQUE REFERENCES police.duty_shift(id),
 board uuid NOT NULL REFERENCES police.coverage_board, slot text NOT NULL,
 expected_start timestamptz NOT NULL, version bigint NOT NULL,
 PRIMARY KEY(exercise,handover), FOREIGN KEY(exercise,handover) REFERENCES police.shift_handover
);
