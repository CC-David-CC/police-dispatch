export const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export function choose(label, key, pairs, selected) {
  return (
    "<label>" +
    esc(label) +
    '<select name="' +
    esc(key) +
    '">' +
    pairs
      .map(
        ([value, text]) =>
          '<option value="' +
          esc(value) +
          '" ' +
          (String(value) === String(selected) ? "selected" : "") +
          ">" +
          esc(text) +
          "</option>",
      )
      .join("") +
    "</select></label>"
  );
}
export const input = (label, key) =>
  "<label>" +
  esc(label) +
  '<input required maxlength="4000" name="' +
  esc(key) +
  '"></label>';
export function form(action, fields = "", label = action) {
  return (
    '<form data-action="' +
    esc(action) +
    '">' +
    fields +
    "<button>" +
    esc(label) +
    "</button></form>"
  );
}
export function table(headers, rows) {
  return (
    "<table><thead><tr>" +
    headers.map((x) => "<th>" + esc(x) + "</th>").join("") +
    "</tr></thead><tbody>" +
    rows
      .map(
        (row) =>
          "<tr>" + row.map((x) => "<td>" + esc(x) + "</td>").join("") + "</tr>",
      )
      .join("") +
    "</tbody></table>"
  );
}
export function mountWorkspace(host, render, defaultRole = "dispatcher") {
  const root = document.createElement("section");
  root.className = "window-content police-workspace";
  const bar = document.createElement("header"),
    content = document.createElement("article"),
    status = document.createElement("output");
  status.setAttribute("role", "status");
  root.append(bar, status, content);
  const controller = new AbortController();
  const key =
    "police.training." +
    (host.session()?.public?.kind === "anonymous"
      ? "training-guest"
      : host.session()?.public?.sub);
  let code =
      sessionStorage.getItem(key + "." + defaultRole) ||
      sessionStorage.getItem(key) ||
      "",
    state,
    desks = [],
    desk = null,
    outbox = [],
    showTraining = false,
    busy = false,
    closed = false;
  let dirty = false,
    polling = false,
    generation = 0;
  const owner = host.session()?.public?.sub;
  const selection = {};
  function setBusy(value) {
    busy = value;
    root.setAttribute("aria-busy", String(value));
  }
  const kind = host.session()?.public?.kind;
  const registered = kind === "registered";
  const sameAccount = () => !closed && host.session()?.public?.kind === kind && host.session()?.public?.sub === owner;
  let deskPhase = registered ? "loading" : "ready";
  const office = defaultRole === "officer";
  const appName = office ? "Police Records" : "Police Dispatch";
  const roles = office ? "officer, supervisor or clerk" : "dispatcher, officer or guard";
  const allowedRoles = office ? ["officer", "supervisor", "clerk"] : ["dispatcher", "officer", "guard"];
  const resource = "police-operations";
  const outboxKey = () => key + ".outbox." + desk.exercise + "." + desk.actor;
  const deskKey = key + ".operations." + defaultRole;
  const appendControl = (op, text, attrs = "") =>
    '<button type="button" data-op="' + op + '" ' + attrs + ">" + esc(text) + "</button>";
  const deskButtons =
    '<button type="button" data-op="desk" data-role="dispatcher">Work as dispatcher</button> <button type="button" data-op="desk" data-role="officer">Work as officer</button>';
  async function accountOperation(operation, fields = {}) {
    if (!registered || !sameAccount()) throw Error("Sign in to use a named desk.");
    const ctx = await host.storage.accountFileContext();
    if (!sameAccount() || !ctx.valid()) throw Error("The signed-in workspace changed.");
    const result = await ctx.files.request(operation, { resource, ...fields });
    if (!sameAccount() || !ctx.valid()) throw Error("The signed-in workspace changed.");
    if (result?.error) throw Error(result.error);
    return result;
  }
  async function readDesks() {
    desks = [];
    deskPhase = "loading";
    draw();
    try {
      const response = await accountOperation("desks");
      desks = response.desks.filter((entry) => allowedRoles.includes(entry.role));
      deskPhase = "ready";
      status.textContent = "";
      return true;
    } catch {
      deskPhase = "failed";
      draw();
      return false;
    }
  }
  function savedTarget() {
    try {
      return JSON.parse(sessionStorage.getItem(key + ".target") || "null");
    } catch {
      return null;
    }
  }
  function readOutbox() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(outboxKey()) ?? "[]");
      if (!Array.isArray(saved)) return [];
      return saved.slice(0, 30).filter((item) => {
        const command = item?.command;
        return command?.action === "Unit status" && Number.isSafeInteger(command.call) && command.call > 0 &&
          typeof command.unit === "string" && /^[0-9a-f-]{36}$/i.test(command.mutation) &&
          ["Assigned", "Acknowledged", "Arrived"].includes(command.expectedState) &&
          ["Acknowledged", "Arrived", "Cleared"].includes(command.state);
      });
    } catch {
      return [];
    }
  }
  function persistOutbox(update) {
    // Read the current tab queue to preserve entries written by another Dispatch window.
    const next = update(readOutbox());
    const scope = outboxKey();
    if (next.length) sessionStorage.setItem(scope, JSON.stringify(next));
    else sessionStorage.removeItem(scope);
    outbox = next;
    selection.pendingUpdates = outbox;
    window.dispatchEvent(new CustomEvent("police-outbox-changed", {detail:scope}));
  }
  window.addEventListener("police-outbox-changed", (event) => {
    if (!desk || event.detail !== outboxKey()) return;
    outbox = readOutbox();
    selection.pendingUpdates = outbox;
    if (!busy && !dirty) draw();
  }, {signal: controller.signal});
  async function selectDesk(exercise) {
    const selected = desks.find((row) => row.exercise === exercise);
    if (!selected) throw Error("Choose a desk assigned to this account.");
    clearSeat();
    desk = selected;
    showTraining = false;
    sessionStorage.setItem(deskKey, exercise);
    outbox = readOutbox();
    selection.pendingUpdates = outbox;
    if (desk.onDuty) await openShift();
    else draw();
  }
  async function openShift() {
    try {
      await refresh();
    } catch {
      // An unavailable desk must not start the reconnect loop or retry
      // mutations. Keep the per-desk queue in this tab for later recovery.
      deskPhase = "unavailable";
      clearSeat();
      return;
    }
    await refreshQueued();
  }
  async function changeShift(onDuty) {
    if (!onDuty && readOutbox().length) throw Error("Send or dismiss queued unit updates before ending your shift.");
    const result = await accountOperation(onDuty ? "start-shift" : "end-shift", {exercise: desk.exercise});
    desk.onDuty = result.onDuty;
    state = null;
    if (desk.onDuty) await openShift();
    else {
      outbox = [];
      for (const field of Object.keys(selection)) delete selection[field];
      status.textContent = "Shift ended.";
      draw();
    }
  }
  function offline(err) {
    return !navigator.onLine || err?.name === "TypeError" || /network ?error|failed to fetch|network request failed/i.test(err?.message ?? "");
  }
  async function syncOutbox() {
    if (!desk?.onDuty) return false;
    let applied = false;
    for (const entry of readOutbox()) {
      if (entry.conflict) continue;
      const match = (item) => item.command.mutation === entry.command.mutation;
      try {
        const result = await api(entry.command);
        if (result?.conflict) {
          persistOutbox((current) => current.map((item) => match(item) ? {...item, conflict: result.conflict.message} : item));
          status.textContent = result.conflict.message;
        } else {
          persistOutbox((current) => current.filter((item) => !match(item)));
          applied = true;
        }
      } catch (error) {
        if (offline(error)) {
          status.textContent = "Offline. Unit update kept in this tab.";
          break;
        }
        status.textContent = error.message;
        break;
      }
    }
    return applied;
  }
  async function refreshQueued() {
    if (!desk?.onDuty || !readOutbox().length) return;
    if (await syncOutbox()) {
      await refresh();
      if (!outbox.length) status.textContent = "Unit update confirmed.";
    } else draw();
  }
  async function enterDesk(role) {
    const grant = state?.sharedDesk
      ? await api({ action: "Enter desk", role })
      : await (
          await host.storage.accountFileContext()
        ).files.request("enter-desk", { resource: "police-training", role });
    if (!grant?.code) throw Error("This desktop has no shared training desk.");
    code = grant.code;
    // The two apps retain independent roles so a dispatcher can open the officer's report.
    sessionStorage.setItem(key + "." + defaultRole, code);
    await refresh();
  }
  function recordsFilter(field) {
    return office && state && ["search", "call", "report"].includes(field.name) &&
      field.closest("[data-navigation]");
  }
  root.addEventListener("input", (e) => {
    // Navigation invalidates an older read but does not edit the record.
    if (!recordsFilter(e.target)) dirty = true;
    generation++;
  });
  function clearSeat() {
    code = "";
    state = null;
    desk = null;
    outbox = [];
    dirty = false;
    generation++;
    for (const field of Object.keys(selection)) delete selection[field];
    status.textContent = "";
    draw();
  }
  window.addEventListener(
    "police-seat-changed",
    (event) => {
      if (!desk && event.detail === key && sessionStorage.getItem(key) !== code)
        clearSeat();
    },
    { signal: controller.signal },
  );
  async function api(data) {
    const requestCode = code;
    const requestDesk = desk;
    if (requestDesk) {
      const result = await accountOperation("desk-command", {exercise:requestDesk.exercise, command:data});
      if (desk !== requestDesk) throw Error("Desk changed.");
      return result;
    }
    if (host.session()?.public?.sub !== owner)
      throw Error("The desktop identity changed. Reopen this app.");
    if (host.session()?.public?.kind === "registered") {
      const ctx = await host.storage.accountFileContext();
      const value = await ctx.files.request("desk-command", {
        resource: "police-training",
        seat: requestCode,
        command: data,
      });
      if (closed || code !== requestCode || !ctx.valid())
        throw Error("Seat changed.");
      if (value.error) throw Error(value.error);
      return value;
    }
    const response = await fetch("/api/police", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + code,
      },
      body: JSON.stringify(data),
      signal: controller.signal,
    });
    const value = await response.json();
    if (closed || code !== requestCode || host.session()?.public?.sub !== owner)
      throw Error("Seat changed.");
    if (!response.ok) throw Error(value.error || "Request failed.");
    return value;
  }
  function draw() {
    if (closed) return;
    if (!sameAccount()) {
      bar.textContent = appName;
      status.textContent = "";
      content.textContent = "The WebOS account changed. Reopen this app.";
      return;
    }
    bar.textContent = state ? [state.exercise.profile, state.exercise.name, state.actor, state.role,
      state.mode === "operational" ? "Operational" : "Training"].join(" · ")
      : desk ? [desk.profile, desk.name, desk.actor, desk.role, desk.mode].join(" · ") : appName;
    if (!state && !registered && !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) {
      const desktop = host.desktop;
      content.innerHTML = "<h2>Staff access</h2><p>Use the WebOS account assigned to your " + roles +
        " desk. Open Session → Sign in, then reopen Apps → Public Safety → " + appName + ".</p>" +
        (desktop?.showStatus && desktop.closePopups ? appendControl("account", "Account options") : "") +
        "<p>For a community report or a private receipt, use Apps → Public Safety → Public Safety Portal.</p>" +
        (desktop?.launch ? appendControl("portal", "Open Public Safety Portal") : "");
      return;
    }
    if (registered && deskPhase !== "ready") {
      const loading = deskPhase === "loading";
      status.textContent = loading ? "Loading your desks…" : deskPhase === "unavailable"
        ? "Couldn’t open this shift. Retry to check your desks."
        : "Couldn’t load your desks. Check your connection and try again.";
      content.innerHTML = loading ? "" : appendControl("retry-desks", "Retry");
      return;
    }
    if (desk) {
      const controls = '<nav>' + appendControl("desk-list", "My desks") +
        (desk.onDuty
          ? appendControl("refresh", "Refresh") + (state?.incidentOverview && desk.role!=="guard" ? appendControl("overview", "Incident overview") : "") + appendControl("end-shift", "End shift")
          : appendControl("start-shift", "Start shift")) + '</nav>';
      content.innerHTML = controls + (state ? render(state, selection) :
        '<p>' + (desk.onDuty ? "Refresh to open the current shift." : "Start your shift to open this desk.") + '</p>');
      return;
    }
    if (state) {
      content.innerHTML = '<nav><button data-op="refresh">Refresh</button><button data-op="leave">Leave seat</button></nav>' +
        (state.sharedDesk ? deskButtons : "") + render(state, selection);
      return;
    }
    const entries = desks.map((entry) => '<li>' +
      appendControl("named-desk", entry.name + " · " + entry.actor + " · " + entry.role + " · " + entry.mode,
        'data-exercise="' + esc(entry.exercise) + '"') + ' <span>' +
      esc(entry.onDuty ? "On duty" : "Off duty") + '</span></li>').join("");
    const named = registered ? '<h2>My desks</h2>' +
      (entries ? '<ul class="police-desk-list">' + entries + '</ul>' :
        "<p>No desks assigned for " + appName + ". This app uses " + roles +
        " desks. Check the signed-in account or ask your agency administrator.</p>" + appendControl("retry-desks", "Check again") +
        (owner ? " " + appendControl("account-id", "Show my WebOS account ID", 'aria-expanded="false"') +
          "<code hidden></code>" : "")) : "";
    const training = "<details" + (showTraining || !registered ? " open" : "") + "><summary>Training exercise</summary>" +
      (registered ? deskButtons : "") +
      form("Join", '<label>Exercise code<input name="code" type="password" required autocomplete="off"></label>') +
      "</details>";
    content.innerHTML = named + training;
  }
  async function refresh(version) {
    const next = await api({ action: "Read" });
    if (version !== undefined && version !== generation) return false;
    state = next;
    const target = savedTarget();
    if (target && (!target.exercise || target.exercise === desk?.exercise)) {
      selection[target.field] = target.id;
      sessionStorage.removeItem(key + ".target");
    }
    draw();
    return true;
  }
  async function discardRecordEdits() {
    const version = generation;
    if (!host.ui?.confirm) {
      status.textContent = "Finish editing before changing this view.";
      return false;
    }
    try {
      const confirmed = await host.ui.confirm("Changing this view will discard unsaved form edits.", {
        title: "Unsaved changes", confirmLabel: "Discard changes", cancelLabel: "Keep editing",
        danger: true, signal: controller.signal,
      });
      return confirmed === true && sameAccount() && generation === version;
    } catch {
      return false;
    }
  }
  async function changeRecordsFilter(name, value, field) {
    const previous = String(selection[name] ?? "");
    if (value === previous) return;
    const focus = !field || document.activeElement === field;
    if (field && (busy || dirty)) field.value = previous;
    if (busy || !sameAccount()) return;
    if (dirty) {
      setBusy(true);
      try {
        if (!await discardRecordEdits()) return;
      } finally { setBusy(false); }
    }
    generation++;
    dirty = false;
    selection[name] = value;
    draw();
    if (name === "search" && focus) content.querySelector('input[name="search"]')?.focus();
  }
  root.addEventListener("change", (e) => {
    if (recordsFilter(e.target)) return changeRecordsFilter(e.target.name, e.target.value, e.target);
    if (e.target.closest("[data-navigation]")) {
      selection[e.target.name] = e.target.value;
      draw();
    }
  });
  root.addEventListener("click", async (e) => {
    const button = e.target.closest("button[data-op]");
    const op = button?.dataset.op;
    if (busy || !op || !sameAccount()) return;
    try {
      if (op === "account" && !registered) {
        host.desktop.closePopups();
        host.desktop.showStatus("account", button);
        return;
      }
      if (op === "portal" && !registered) {
        host.desktop.launch("public-safety-portal");
        return;
      }
      if (op === "clear-search" && office && state) {
        return changeRecordsFilter("search", "");
      }
      if (op === "account-id" && registered && !desk && !state && !desks.length && deskPhase === "ready") {
        const id = button.nextElementSibling;
        id.hidden = !id.hidden;
        id.textContent = id.hidden ? "" : owner;
        button.textContent = (id.hidden ? "Show" : "Hide") + " my WebOS account ID";
        button.setAttribute("aria-expanded", String(!id.hidden));
        return;
      }
      if (["named-desk", "start-shift", "end-shift", "desk-list", "retry-desks", "retry-updates", "dismiss-update"].includes(op)) {
        setBusy(true);
        try {
          switch (op) {
            case "named-desk": await selectDesk(button.dataset.exercise); break;
            case "start-shift": await changeShift(true); break;
            case "end-shift": await changeShift(false); break;
            case "desk-list":
              sessionStorage.removeItem(deskKey);
              clearSeat();
              if (await readDesks()) draw();
              break;
            case "retry-desks":
              // Retry the list only. Opening a prior shift can send queued updates.
              if (registered && !desk && !state && await readDesks()) draw();
              break;
            case "retry-updates": await refreshQueued(); break;
            case "dismiss-update":
              persistOutbox((current) => current.filter((item) => item.command.mutation !== button.dataset.mutation));
              status.textContent = "Queued update dismissed.";
              await refresh();
              break;
          }
        } finally { setBusy(false); }
        return;
      }
      if (op === "desk") {
        setBusy(true);
        try {
          showTraining = true;
          await enterDesk(button.dataset.role);
          status.textContent = "";
        } finally {
          setBusy(false);
        }
      }
      if (op === "leave") {
        sessionStorage.removeItem(key + "." + defaultRole);
        sessionStorage.removeItem(key);
        sessionStorage.removeItem(key + ".target");
        clearSeat();
        window.dispatchEvent(
          new CustomEvent("police-seat-changed", { detail: key }),
        );
      }
      if (op === "refresh") {
        setBusy(true);
        generation++;
        try {
          if (office && state && dirty && !await discardRecordEdits()) return;
          if (!await refresh(office ? generation : undefined)) return;
          dirty = false;
          if (desk) await refreshQueued();
        } finally { setBusy(false); }
      }
      if (op === "overview" && desk?.onDuty) {
        const {showIncidentOverview}=await import('./incident-overview.mjs');
        const agency=desk.exercise;
        await showIncidentOverview(root,()=>accountOperation("overview",{resource:"worldos-public-safety",agency}));
      }
      if (op === "officer-report") {
        const grant = await api({ action: "Enter desk", role: "officer" });
        sessionStorage.setItem(key + ".officer", grant.code);
        sessionStorage.setItem(
          key + ".target",
          JSON.stringify({ field: "call", id: e.target.dataset.id }),
        );
        host.desktop.launch("police-records");
      }
      if (op === "navigate") {
        sessionStorage.setItem(
          key + ".target",
          JSON.stringify({
            field: e.target.dataset.field,
            id: e.target.dataset.id,
            exercise: desk?.exercise,
          }),
        );
        host.desktop.launch(e.target.dataset.app);
      }
      if (op === "copy-narrative" || op === "redact") {
        const field = e.target.form.elements.public_text;
        if (op === "copy-narrative") {
          const submitted = state.versions
            .filter(
              (v) => v.report === selection.report && v.kind === "Submitted",
            )
            .at(-1);
          field.value = submitted?.body || "";
        } else {
          if (field.selectionEnd <= field.selectionStart)
            throw Error("Select the text to redact.");
          field.setRangeText(
            "[redacted]",
            field.selectionStart,
            field.selectionEnd,
            "end",
          );
        }
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.focus();
      }
      if (op === "export") {
        const release = state.releases?.find(
          (x) => String(x.id) === button.dataset.id,
        );
        if (state.role !== "clerk" || !release || state.operationalRecords && !release.intake)
          throw Error("Choose a release available to this clerk.");
        const ctx = await host.storage.workspaceFileContext();
        const folder = await host.storage.pickWorkspaceFile({
          foldersOnly: true,
          signal: controller.signal,
        });
        if (folder == null) return;
        if (!ctx.valid()) throw Error("Files session ended.");
        const path =
          (folder === "/" ? "" : folder) +
          "/case-" +
          release.report +
          "-" +
          release.id +
          ".txt";
        await ctx.files.write(
          path.replace(/^\//, ""),
          new Blob([release.public_text], { type: "text/plain" }),
          null,
          { signal: controller.signal, previousRevision: null },
        );
        status.textContent = "Saved " + path;
      }
    } catch (err) {
      status.textContent = err.message;
    }
  });
  root.addEventListener("submit", async (e) => {
    // The separate agency administration forms submit through their own handlers.
    if (!e.target.dataset.action) return;
    e.preventDefault();
    if (busy || !sameAccount()) return;
    const data = Object.fromEntries(new FormData(e.target)),
      action = e.target.dataset.action;
    if (["Release", "Prepare resident release"].includes(action))
      data.photos = new FormData(e.target).getAll("photos");
    setBusy(true);
    generation++;
    status.textContent = "Saving…";
    try {
      if (action === "Join") {
        code = data.code;
        await refresh();
        sessionStorage.setItem(key, code);
        window.dispatchEvent(
          new CustomEvent("police-seat-changed", { detail: key }),
        );
      } else {
        const command = {
          ...data,
          call: Number(data.call ?? selection.call) || null,
          report: Number(data.report ?? selection.report) || null,
          version: selection.version,
          action,
        };
        if (desk && action === "Unit status") {
          const {call, unit, state: nextState, expectedState} = command;
          persistOutbox((current) => {
            if (current.length >= 30) throw Error("Send pending unit updates before recording more.");
            if (current.some((item) => item.command.call === call && item.command.unit === unit)) {
              throw Error("Send or dismiss the queued update for that unit first.");
            }
            return [...current, {command: {action, call, unit, state: nextState, expectedState,
              mutation: crypto.randomUUID()}}];
          });
          dirty = false;
          await refreshQueued();
          return;
        }
        const result = await api(command);
        if (result?.conflict) {
          const message = result.conflict.message;
          await refresh();
          status.textContent = message;
          return;
        }
        if (result.codes) selection.codes = result.codes;
        if (result.id && ["Open call", "Open field incident", "Review intake"].includes(action)) selection.call = result.id;
        if (result.id && action === "Start report")
          selection.report = result.id;
        await refresh();
      }
      dirty = false;
      status.textContent =
        action === "Join" ? "Seat joined." : action + " saved.";
    } catch (err) {
      status.textContent = err.message;
    } finally {
      setBusy(false);
    }
  });
  async function retryWhenOnline() {
    if (busy || dirty || !navigator.onLine || !desk?.onDuty || !outbox.some((entry) => !entry.conflict)) return false;
    setBusy(true);
    try { await refreshQueued(); }
    catch (error) { status.textContent = error.message; }
    finally { setBusy(false); }
    return true;
  }
  window.addEventListener("online", retryWhenOnline, {signal: controller.signal});
  draw();
  const timer = setInterval(async () => {
    if (!sameAccount()) {
      state = null;
      code = "";
      desk = null;
      desks = [];
      outbox = [];
      for (const field of Object.keys(selection)) delete selection[field];
      draw();
      clearInterval(timer);
      return;
    }
    // A reconnect can arrive while the outbound request is still settling.
    if (await retryWhenOnline()) return;
    if (
      !state ||
      busy ||
      dirty ||
      polling ||
      (root.contains(document.activeElement) &&
        document.activeElement.matches("input,select,textarea"))
    )
      return;
    polling = true;
    const ticket = generation,
      previous = state;
    try {
      const next = await api({ action: "Read" });
      if (
        !closed &&
        !dirty &&
        !busy &&
        ticket === generation &&
        state === previous &&
        JSON.stringify(next) !== JSON.stringify(previous)
      ) {
        state = next;
        draw();
      }
    } catch (err) {
      if (!closed) status.textContent = err.message;
    } finally {
      polling = false;
    }
  }, 5000);
  const ready = (async () => {
    if (registered) {
      if (!await readDesks() || !sameAccount()) return;
      const prior = savedTarget()?.exercise ?? sessionStorage.getItem(deskKey);
      if (desks.some((entry) => entry.exercise === prior)) {
        await selectDesk(prior);
        return;
      }
    }
    if (code && !desks.length) {
      try {
        await refresh();
        if (office && state.sharedDesk && !state.versions) await enterDesk("officer");
      } catch {
        clearSeat();
        if (sameAccount()) status.textContent = "Couldn’t reopen the training seat. Check your exercise code.";
      }
    } else draw();
  })().catch((error) => { status.textContent = error.message; });
  return {
    element: root,
    ready,
    dispose() {
      closed = true;
      clearInterval(timer);
      controller.abort();
      root.remove();
    },
  };
}
