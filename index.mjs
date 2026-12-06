import {
  mountWorkspace,
  choose,
  form,
  table,
  input,
  esc,
} from "./workspace.mjs";
export function mount(host) {
  return mountWorkspace(host, (s, nav) => {
    const dispatcher = s.role === "dispatcher";
    const call =
      s.calls.find((x) => x.id === Number(nav.call)) || s.calls.at(-1);
    nav.call = call?.id;
    const source = s.sources.find((x) => x.id === call?.source);
    const options = s.units.map((u) => [u.name, u.name]);
    const queue = table(
      ["Call", "Complaint", "Latest location", "Disposition", "Report"],
      s.calls.map((c) => {
        const events = s.timeline.filter((e) => e.call === c.id);
        return [
          c.id,
          c.title,
          events.filter((e) => e.kind === "Location").at(-1)?.detail,
          events.find((e) => e.kind === "Closed")?.detail || "Open",
          s.reports.find((r) => r.call === c.id)?.id,
        ];
      }),
    );
    const units = table(
      ["Unit", "Officer", "Current call", "Status"],
      s.units.map((u) => {
        const a = s.assignments.find(
          (a) => a.unit === u.name && a.state !== "Cleared",
        );
        return [u.name, u.officer, a?.call, a?.state || "Available"];
      }),
    );
    let html = "<h2>Dispatch board</h2>" + queue + units;
    if (s.role === "instructor") {
      html += form(
        "Start exercise",
        choose("Profile", "profile", [
          ["Campus", "Campus"],
          ["Municipal", "Municipal"],
        ]) + input("New exercise name", "name"),
      );
      if (nav.codes)
        html += table(
          ["New exercise seat", "Private access code"],
          Object.entries(nav.codes),
        );
      html +=
        "<h3>Debrief</h3>" +
        table(
          ["Time", "Actor", "Action", "Details"],
          [
            ...s.timeline.map((e) => [e.at, e.actor, e.kind, e.detail]),
            ...s.versions.map((v) => [v.at, v.actor, v.kind, v.body]),
          ].sort((a, b) => a[0].localeCompare(b[0])),
        );
    }
    if (s.role === "guard" && s.fixture)
      html += form(
        "File observation",
        input("Patrol observation", "statement"),
      );
    for (const round of s.rounds)
      html += form(
        "Import signed round",
        '<input type="hidden" name="patrol" value="' +
          esc(round.patrol) +
          '"><input type="hidden" name="round_no" value="' +
          round.round_no +
          '">',
        "Import signed round " + round.round_no,
      );
    if (dispatcher)
      html +=
        "<h3>Call intake</h3>" +
        form(
          "Open call",
          input("Complaint", "title") +
            input("Location", "location") +
            choose("Source", "source", [
              ["", "New call"],
              ...s.sources.map((x) => [x.id, x.author + " · " + x.statement]),
            ]),
        );
    if (s.sources.length) {
      html +=
        "<h3>Patrol observations</h3>" +
        table(
          ["Observed", "Observation", "Call"],
          s.sources.map((src) => [
            src.at,
            src.statement,
            s.calls.find((c) => c.source === src.id)?.id || "Awaiting dispatch",
          ]),
        );
      if (dispatcher)
        for (const src of s.sources.filter(
          (src) => !s.calls.some((c) => c.source === src.id),
        )) {
          html += form(
            "Open call",
            '<input type="hidden" name="source" value="' +
              esc(src.id) +
              '"><label>Complaint<input required name="title" maxlength="120" value="' +
              esc(src.statement.slice(0, 120)) +
              '"></label>' +
              '<label>Location<input required name="location" maxlength="200" value="'+esc(src.location)+'"></label>',
            "Open call from observation",
          );
        }
    }
    if (!call) return html;
    html +=
      "<section data-navigation>" +
      choose(
        "Call",
        "call",
        s.calls.map((x) => [x.id, "#" + x.id + " " + x.title]),
        call.id,
      ) +
      "</section>";
    const linked = s.reports.find((r) => r.call === call.id);
    if (linked)
      html +=
        '<button data-op="navigate" data-app="police-records" data-field="report" data-id="' +
        linked.id +
        '">Open case #' +
        linked.id +
        "</button>";
    if (s.sharedDesk && !linked)
      html +=
        '<button data-op="officer-report" data-id="' +
        call.id +
        '">Write officer report for call #' +
        call.id +
        "</button>";
    if (source)
      html +=
        "<p>Original observation · " +
        esc(source.author) +
        " · " +
        esc(source.at) +
        " · " +
        esc(source.statement) +
        "</p>";
    html += table(
      ["Time", "Actor", "Action", "Detail", "Caller"],
      s.timeline
        .filter((x) => x.call === call.id)
        .map((x) => [x.at, x.actor, x.kind, x.detail, x.caller]),
    );
    if (s.timeline.some((e) => e.call === call.id && e.kind === "Closed"))
      return html;
    if (dispatcher)
      html +=
        form(
          "Caller statement",
          input("Caller", "caller") + input("Statement", "statement"),
        ) +
        form("Location", input("Corrected location", "detail")) +
        form("Assign", choose("Unit", "unit", options)) +
        form("Handoff", input("Outstanding actions", "detail"));
    const assigned = s.assignments.filter(
      (a) =>
        a.call === call.id &&
        a.state !== "Cleared" &&
        (dispatcher ||
          s.units.some((u) => u.name === a.unit && u.officer === s.actor)),
    );
    if (assigned.length)
      html += form(
        "Unit status",
        choose(
          "Assigned unit",
          "unit",
          assigned.map((x) => [x.unit, x.unit]),
        ) +
          choose(
            "New status",
            "state",
            ["Acknowledged", "Arrived", "Cleared"].map((x) => [x, x]),
          ),
      );
    if (dispatcher) html += form("Close", input("Disposition", "disposition"));
    return html;
  });
}
