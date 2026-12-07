# Named dispatch workflows

Use a disposable agency in training mode. A signed-in account selects its own
rostered desk and starts a shift. The field desk shows calls for that officer's
own units and incidents the officer started. The dispatcher can see the full
agency board. End shift returns to the desk controls.

1. Two dispatchers open different fictional calls and select the same available
   unit. Submit both assignments. One succeeds and the stale desk reports the
   current call and status. The board refreshes for review.
2. The assigned officer opens the call, turns the browser offline and enters
   Acknowledged. The queue records the proposed transition and shows the
   connection status. Reconnect, then confirm the timeline has the update and
   the queue empties. A conflicting update stays visible for review until the
   officer dismisses it and chooses a legal next state from current state.
3. The officer starts a field incident, then adds a field note. The incident
   appears in Dispatch. A separate officer without an assignment only sees
   their own calls.
4. On the Intake tab accept a received resident submission, link a duplicate,
   or dismiss it with a reason. Accepted submissions open a call with the
   reported location and statement. The original intake and review remain
   independently attributable.
5. On Shift handover select a receiving dispatcher and write the outstanding
   work note. The handover records each open call's location and current unit
   states. The recipient accepts it from a separate signed-in desk.

Offline unit updates store a minimal per-account, per-agency replay queue in
the current browser tab. Other dispatch commands require a connection. The
queue stores unit and call identifiers, the previous and requested status, and
a mutation identifier. A successful database write can be replayed under the
same mutation identifier without adding a second timeline event.

## Qualification

After applying the source fixture, base schemas, and additive agency, dispatch,
Records and portal schemas to a disposable database:

```sh
PYTHONPATH=/path/to/police-dispatch python /path/to/police-dispatch/rehearsal/dispatch-ops.py
POLICE_ACCOUNTS=/private/fixture-accounts POLICE_BROWSER_AGENCY='Dispatch Workflow Check' \
  WEBOS_VIEWER_ORIGIN=http://127.0.0.1:18488 node rehearsal/dispatch-browser.mjs
```

The Chromium replay assumes four fictional accounts rostered as Desk A, Desk B,
Officer A, and Officer B. Assign Campus A to Officer A. Configure Chromium
using the rehearsal's browser helper or provide a compatible helper through
`WEBOS_BROWSER_HELPERS`.
