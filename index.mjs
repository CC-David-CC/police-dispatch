import {
  mountWorkspace,
  choose,
  form,
  table,
  input,
  esc,
} from "./workspace.mjs";
import { agencyAdmin } from "./agency-admin.mjs";
const hidden = (name, value) => '<input type="hidden" name="' + esc(name) + '" value="' + esc(value) + '">';
const narrative = (label, name) => "<label>" + esc(label) +
  '<textarea required maxlength="4000" name="' + esc(name) + '" rows="3"></textarea></label>';
const statusButtons = {
  Assigned: ["Acknowledged", "Cleared"],
  Acknowledged: ["Arrived", "Cleared"],
  Arrived: ["Cleared"],
};
function unitControls(assignment) {
  const actions = statusButtons[assignment.state] ?? [];
  return actions.length ? form("Unit status", hidden("call", assignment.call) + hidden("unit", assignment.unit) +
    hidden("expectedState", assignment.state) + choose("Next status", "state", actions.map((state) => [state, state])),
    "Update " + assignment.unit) : "";
}
function operationalDispatch(s, nav) {
  const dispatcher = s.role === "dispatcher";
  const field = s.role === "officer";
  const tabs = dispatcher ? [["board", "Dispatch board"], ["intake", "Intake"], ["handovers", "Shift handover"]] :
    [["board", field ? "Field desk" : "My desk"]];
  const tab = tabs.some(([id]) => id === nav.tab) ? nav.tab : tabs[0][0];
  nav.tab = tab;
  const navControls = '<nav data-navigation>' + choose("View", "tab", tabs, tab) + '</nav>';
  const pending = nav.pendingUpdates?.length ? '<section class="police-outbox"><h3>Queued unit updates</h3>' +
    nav.pendingUpdates.map(({command, conflict}) => '<p>' +
      esc(command.unit + " · call #" + command.call + " · " + command.state + (conflict ? " · " + conflict : "")) +
      ' <button type="button" data-op="dismiss-update" data-mutation="' + esc(command.mutation) + '">Dismiss queued update</button></p>').join("") +
    '<button type="button" data-op="retry-updates">Retry updates</button></section>' : "";
  const header = navControls + pending;
  const events = new Map();
  for (const event of s.timeline) {
    if (!events.has(event.call)) events.set(event.call, []);
    events.get(event.call).push(event);
  }
  const status = (call) => {
    const timeline = events.get(call) ?? [];
    return timeline.find((event) => event.kind === "Closed");
  };
  const locationFor = (call) => (events.get(call) ?? []).findLast((event) => event.kind === "Location")?.detail;
  const openCalls = s.calls.filter((call) => !status(call.id));
  if (tab === "intake") return header + (s.placeOffers || []).map(place =>
    '<article class="police-card"><h3>'+esc(place.label)+'</h3><p>'+esc(place.latitude+', '+place.longitude+' · '+place.revision)+'</p>'+
    form("Review mapped place",hidden("offer",place.id)+choose("Public location decision","decision",
      [["Publish","Publish for residents"],["Decline","Decline location"]]),"Save location decision")+'</article>').join("") + renderIntake(s);
  if (tab === "handovers") {
    const recipients = (s.handoverRecipients ?? []).map((name) => [name, name]);
    const history = (s.handovers ?? []).map((handover) => {
      const calls = handover.open_calls ?? [];
      const recipient = handover.accepted_by || (handover.scheduled ? handover.scheduled.actor : handover.to_actor);
      const controls = recipient === s.actor && !handover.accepted_at && (!handover.scheduled || handover.scheduled.due)
        ? form("Accept shift handover", hidden("handover", handover.id), "Accept handover") : "";
      return '<article class="police-card"><h3>' + esc(handover.from_actor + " to " + (recipient || "Dispatch coverage gap")) +
        "</h3><p>" + esc(handover.created_at + " · " + (handover.accepted_at ? "Accepted " + handover.accepted_at : "Awaiting acceptance")) +
        "</p>" + (handover.scheduled ? "<p>"+esc((handover.scheduled.status||"Coverage gap")+" · published revision "+(handover.scheduled.version??"unavailable"))+"</p>" : "") + "<p>" + esc(handover.note) + "</p>" +
        table(["Call at handover", "Complaint", "Location", "Units"],
          calls.map((call) => [call.id, call.title, call.location,
            call.units.map((row) => row.unit + " · " + row.state).join(", ")])) + controls + "</article>";
    }).join("");
    const coverage = s.coverage?.length ? '<h3>Published dispatch coverage</h3>' +
      table(['Site','Start','End','Scheduled dispatcher','Duty status','Roster revision'],
        s.coverage.map(row => [row.site,row.starts,row.ends,row.actor,row.status,row.version])) : '';
    return header + "<h2>Shift handover</h2>" + coverage + (recipients.length
      ? form("Send shift handover", choose("Receiving dispatcher", "recipient", recipients) + narrative("Outstanding work", "note"), "Send handover")
      : "<p>No other dispatcher is available as a handover recipient.</p>") +
      (history || "<p>No handovers recorded.</p>");
  }
  let html = header + "<h2>" + esc(dispatcher ? "Dispatch board" : field ? "My calls" : "My desk") + "</h2>";
  if (field) html += form("Open field incident",
    input("Incident", "title") + input("Location", "location") + narrative("Initial field note", "detail"), "Start field incident");
  if (dispatcher) {
    html += form("Open call", input("Complaint", "title") + input("Location", "location"));
    html += table(["Unit", "Officer", "Call", "Status"], s.units.map((unit) => {
      const assigned = s.assignments.find((a) => a.unit === unit.name && a.state !== "Cleared");
      return [unit.name, unit.officer, assigned?.call, assigned?.state ?? "Available"];
    }));
  }
  if (s.role === "guard") {
    return html + (s.rounds ?? []).map((round) =>
      form("Import signed round", hidden("patrol", round.patrol) + hidden("round_no", round.round_no),
        "Import signed round " + round.round_no)).join("");
  }
  if (!s.calls.length) return html + "<p>No calls to show.</p>";
  if (dispatcher) {
    const owners = new Map(s.owners.map(row => [row.id,row]));
    html += table(["Incident", "Location", "Last update", "Responsible desk", "Outstanding action"], s.calls.map(call => {
      const history = events.get(call.id) || [], last = history.at(-1), closed = status(call.id);
      const owner = owners.get(call.id), active = s.assignments.filter(a=>a.call===call.id && a.state!=="Cleared");
      const note = history.findLast(event=>event.kind==="Handoff");
      const responsible = owner?.actor ? owner.actor+(owner.on_duty?"":" · off duty") : "Dispatch queue";
      let next;
      if (closed) next="Closed · "+closed.detail;
      else if (note) next=note.detail;
      else if (active.length) next=active.map(a=>a.unit+" · "+({Assigned:"acknowledge assignment",Acknowledged:"report arrival or clear",Arrived:"record disposition"}[a.state]||a.state)).join(", ");
      else next="Assign a unit or record a disposition";
      return ["#"+call.id+" "+call.title,locationFor(call.id),last ? last.kind+" · "+last.detail : "",closed?"":responsible,next];
    }));
  } else html += table(["Incident", "Complaint", "Location", "Disposition"], s.calls.map(call =>
    [call.id, call.title, locationFor(call.id), status(call.id)?.detail ?? "Open"]));
  const call = s.calls.find((row) => row.id === Number(nav.call)) ?? openCalls.at(-1) ?? s.calls.at(-1);
  nav.call = call.id;
  html += '<section data-navigation>' + choose("Selected call", "call", s.calls.map((row) => [row.id, "#" + row.id + " " + row.title]), call.id) +
    "</section>" + table(["Time", "Actor", "Action", "Detail", "Caller"],
      (events.get(call.id) ?? []).map((e) => [e.at, e.actor, e.kind, e.detail, e.caller]));
  for (const p of (s.places || []).filter(p=>p.call===call.id)) html += '<p>Reported mapped place · '+esc(p.label+' · '+p.latitude+', '+p.longitude+' · '+p.revision)+'</p>';
  if (field) html += '<button type="button" data-op="navigate" data-app="police-records" data-field="call" data-id="' +
    esc(call.id) + '">Open call in Records</button>';
  if (status(call.id)) return html;
  const assigned = s.assignments.filter((row) => row.call === call.id);
  html += assigned.filter((row) => dispatcher || s.units.some((unit) => unit.name === row.unit)).map(unitControls).join("");
  if (field) html += form("Field update", narrative("Field update", "detail"), "Add field update");
  if (dispatcher) {
    const owner = s.owners.find(r=>r.id===call.id);
    if (owner && !owner.on_duty) html += form("Cover incident",
      hidden("previousOwner",owner.actor || "") + input("Coverage reason","reason"),"Take dispatch responsibility");
    const available = s.units.filter((unit) => !s.assignments.some((assign) =>
      assign.unit === unit.name && (assign.state !== "Cleared" || assign.call === call.id)));
    html += form("Caller statement", input("Caller", "caller") + narrative("Statement", "statement")) +
      form("Location", input("Corrected location", "detail"), "Update location") +
      (available.length ? form("Assign", choose("Available unit", "unit", available.map((u) => [u.name, u.name]))) : "<p>No units available to assign.</p>") +
      form("Handoff", narrative("Outstanding actions", "detail"), "Add call handoff note") +
      (assigned.some((a) => a.state !== "Cleared") ? "<p>Clear assigned units before closing the call.</p>" :
        form("Close", input("Disposition", "disposition"), "Close call"));
  }
  return html;
}
function renderIntake(s) {
  const submissions = (s.intakes ?? []).map((intake) => {
    const receive = (outcome, label, extra = "") => form("Review intake",
      hidden("intake", intake.id) + hidden("outcome", outcome) + hidden("mutation", crypto.randomUUID()) + extra +
      '<label>Review note<input required maxlength="500" name="resolution"></label>', label);
    const choices = s.calls.map((call) => [call.id, "#" + call.id + " " + call.title]);
    return '<article class="police-card"><h3>' + esc(intake.title) + "</h3><p>" +
      esc([intake.display_label, intake.submitted_at, intake.location, intake.source].join(" · ")) +
      "</p><p>" + esc(intake.statement) + "</p>" +
      (intake.followups?.length ? "<h4>Recent follow-ups</h4>" +
        table(["Sent", "Message"], intake.followups.map((note) => [note.sent_at, note.body])) : "") +
      (intake.attachments?.length ? "<h4>Attachments</h4>" +
        table(["Filename", "Type", "Received", "SHA-256"],
          intake.attachments.map((attachment) => [attachment.filename, attachment.mime, attachment.uploaded_at, attachment.sha256])) : "") +
      "<p>" + esc(intake.state) +
      (intake.call ? " · Call #" + esc(intake.call) : "") + "</p>" +
      (intake.state === "received"
        ? receive("accepted", "Accept and open call") +
          (choices.length ? receive("duplicate", "Link duplicate", choose("Existing call", "call", choices)) : "") +
          receive("dismissed", "Dismiss submission")
        : "<p>" + esc([intake.reviewed_by, intake.reviewed_at, intake.resolution].filter(Boolean).join(" · ")) + "</p>") +
      "</article>";
  }).join("");
  const sources = s.sources.filter((src) => !s.calls.some((c) => c.source === src.id));
  const observations = sources.map((src) => '<article class="police-card"><h3>Patrol observation</h3><p>' +
    esc(src.author + " · " + src.at) + "</p><p>" + esc(src.statement) + "</p>" +
    form("Open call", hidden("source", src.id) +
      '<label>Complaint<input required name="title" maxlength="120" value="' + esc(src.statement.slice(0, 120)) +
      '"></label><label>Location<input required name="location" maxlength="200" value="' + esc(src.location) + '"></label>',
      "Open call from observation") + "</article>").join("");
  return "<h2>Intake</h2><h3>Resident submissions</h3>" + (submissions || "<p>No resident submissions.</p>") +
    "<h3>Patrol observations</h3>" + (observations || "<p>No unassigned patrol observations.</p>");
}
export function mount(host) {
  const workspace = mountWorkspace(host, (s, nav) => {
    if (s.mode) return operationalDispatch(s, nav);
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
  const admin = agencyAdmin(host);
  workspace.element.append(admin.element);
  return {
    element: workspace.element,
    ready: Promise.all([workspace.ready, admin.ready]),
    dispose() {
      admin.dispose?.();
      workspace.dispose();
    },
  };
}
