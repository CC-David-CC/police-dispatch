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
    busy = false,
    closed = false;
  let dirty = false,
    polling = false,
    generation = 0;
  const owner = host.session()?.public?.sub;
  const selection = {};
  const deskButtons =
    '<button type="button" data-op="desk" data-role="dispatcher">Work as dispatcher</button> <button type="button" data-op="desk" data-role="officer">Work as officer</button>';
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
  root.addEventListener("input", () => {
    dirty = true;
    generation++;
  });
  function clearSeat() {
    code = "";
    state = null;
    dirty = false;
    generation++;
    for (const field of Object.keys(selection)) delete selection[field];
    status.textContent = "";
    draw();
  }
  window.addEventListener(
    "police-seat-changed",
    (event) => {
      if (event.detail === key && sessionStorage.getItem(key) !== code)
        clearSeat();
    },
    { signal: controller.signal },
  );
  async function api(data) {
    const requestCode = code;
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
    bar.textContent = state
      ? [
          state.exercise.profile,
          state.exercise.name,
          state.actor,
          state.role,
        ].join(" · ")
      : "Join a training exercise";
    if (
      !state &&
      host.session()?.public?.kind !== "registered" &&
      !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
    ) {
      content.innerHTML =
        "<p>Sign in to WebOS, then reopen this app to enter the shared training exercise.</p>";
      return;
    }
    content.innerHTML = state
      ? '<nav><button data-op="refresh">Refresh</button><button data-op="leave">Leave seat</button></nav>' +
        (state.sharedDesk ? deskButtons : "") +
        render(state, selection)
      : (host.session()?.public?.kind === "registered"
          ? deskButtons
          : "<p>Sign in to open the dispatch or officer desk.</p>") +
        form(
          "Join",
          '<label>Exercise code<input name="code" type="password" required autocomplete="off"></label>',
        );
  }
  async function refresh() {
    state = await api({ action: "Read" });
    const target = JSON.parse(
      sessionStorage.getItem(key + ".target") || "null",
    );
    if (target) {
      selection[target.field] = target.id;
      sessionStorage.removeItem(key + ".target");
    }
    draw();
  }
  root.addEventListener("change", (e) => {
    if (e.target.closest("[data-navigation]")) {
      selection[e.target.name] = e.target.value;
      draw();
    }
  });
  root.addEventListener("click", async (e) => {
    const op = e.target.dataset.op;
    if (busy || !op) return;
    try {
      if (op === "desk") {
        busy = true;
        try {
          await enterDesk(e.target.dataset.role);
          status.textContent = "";
        } finally {
          busy = false;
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
        generation++;
        dirty = false;
        await refresh();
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
        const release = state.releases.find(
          (x) => x.id === e.target.dataset.id,
        );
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
    e.preventDefault();
    if (busy) return;
    const data = Object.fromEntries(new FormData(e.target)),
      action = e.target.dataset.action;
    if (action === "Release")
      data.photos = new FormData(e.target).getAll("photos");
    busy = true;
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
        const result = await api({
          ...data,
          call: Number(selection.call) || null,
          report: Number(selection.report) || null,
          version: selection.version,
          action,
        });
        if (result.codes) selection.codes = result.codes;
        if (result.id && action === "Open call") selection.call = result.id;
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
      busy = false;
    }
  });
  draw();
  const timer = setInterval(async () => {
    if (host.session()?.public?.sub !== owner) {
      state = null;
      code = "";
      draw();
      clearInterval(timer);
      return;
    }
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
  const ready = code
    ? refresh()
        .then(async () => {
          if (defaultRole === "officer" && state.sharedDesk && !state.versions)
            await enterDesk("officer");
        })
        .catch((err) => {
          status.textContent = err.message;
        })
    : host.session()?.public?.kind === "registered"
      ? enterDesk(defaultRole).catch(() => {
          draw();
        })
      : Promise.resolve();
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
