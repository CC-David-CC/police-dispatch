-- Additive operations migration. Existing exercise and event history remain intact.
SET LOCAL search_path TO police, pg_catalog;

CREATE TABLE unit_update_receipt (
    exercise uuid NOT NULL,
    actor text NOT NULL,
    mutation uuid NOT NULL,
    call integer NOT NULL,
    unit text NOT NULL,
    previous_state text NOT NULL,
    target_state text NOT NULL,
    event bigint NOT NULL,
    PRIMARY KEY (exercise, actor, mutation),
    FOREIGN KEY (exercise, actor) REFERENCES seat,
    FOREIGN KEY (exercise, call, unit) REFERENCES assignment,
    FOREIGN KEY (exercise, event) REFERENCES event
);

CREATE TABLE shift_handover (
    exercise uuid NOT NULL,
    id bigint GENERATED ALWAYS AS IDENTITY,
    from_actor text NOT NULL,
    to_actor text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    note text NOT NULL,
    PRIMARY KEY (exercise, id),
    FOREIGN KEY (exercise, from_actor) REFERENCES seat,
    FOREIGN KEY (exercise, to_actor) REFERENCES seat,
    CHECK (from_actor <> to_actor)
);

-- A handed-over call carries its last location. Unit statuses are independent facts.
CREATE TABLE shift_handover_call (
    exercise uuid NOT NULL,
    handover bigint NOT NULL,
    call integer NOT NULL,
    location text,
    PRIMARY KEY (exercise, handover, call),
    FOREIGN KEY (exercise, handover) REFERENCES shift_handover,
    FOREIGN KEY (exercise, call) REFERENCES call
);

CREATE TABLE shift_handover_unit (
    exercise uuid NOT NULL,
    handover bigint NOT NULL,
    call integer NOT NULL,
    unit text NOT NULL,
    state text NOT NULL CHECK(state IN ('Assigned','Acknowledged','Arrived')),
    PRIMARY KEY (exercise, handover, call, unit),
    FOREIGN KEY (exercise, handover, call) REFERENCES shift_handover_call,
    FOREIGN KEY (exercise, call, unit) REFERENCES assignment
);

CREATE TABLE shift_handover_ack (
    exercise uuid NOT NULL,
    handover bigint NOT NULL,
    actor text NOT NULL,
    accepted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (exercise, handover),
    FOREIGN KEY (exercise, handover) REFERENCES shift_handover,
    FOREIGN KEY (exercise, actor) REFERENCES seat
);
