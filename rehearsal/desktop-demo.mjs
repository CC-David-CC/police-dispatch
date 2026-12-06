import fs from "node:fs";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const { browser, open, button, files, file, launch, register } = await import(
  process.env.WEBOS_BROWSER_HELPERS
    ? pathToFileURL(process.env.WEBOS_BROWSER_HELPERS).href
    : "./browser.mjs"
);
const codes = JSON.parse(fs.readFileSync(process.env.POLICE_SEATS));
const b = await browser();

const tag = Date.now();
async function seat(actor, app, roster = codes) {
  const ctx = await b.createBrowserContext(),
    p = await ctx.newPage();
  p.on("pageerror", (err) => console.log("browser error", err.message));
  await open(p);
  await register(p);
  await launch(p, "Public Safety", app);
  await p.waitForSelector(".police-workspace");
  await p.waitForFunction(
    () => document.querySelector(".window.focused")?.appView,
  );
  await p.$eval(".window.focused", async (n) => await n.appView.ready);
  if (await p.$("[data-op=leave]")) await p.click("[data-op=leave]");
  await p.waitForSelector("[name=code]", { timeout: 6000 });
  await submit(p, "Join", { code: roster[actor] });
  return p;
}
async function submit(p, action, fields = {}) {
  console.log("Action", action);
  await p.waitForSelector('form[data-action="' + action + '"]', {
    timeout: 5000,
  });
  const redraw = p.waitForResponse(
    (r) =>
      r.url().endsWith("/api/police") &&
      JSON.parse(r.request().postData()).action === "Read",
  );
  const pending = p.waitForResponse(
    (r) =>
      r.url().endsWith("/api/police") &&
      JSON.parse(r.request().postData()).action ===
        (action === "Join" ? "Read" : action),
  );
  await p.$eval(
    'form[data-action="' + action + '"]',
    (f, fields) => {
      for (const [k, v] of Object.entries(fields)) f.elements[k].value = v;
      f.requestSubmit();
    },
    fields,
  );
  const response = await pending;
  assert.equal(response.status(), 200, await response.text());
  await redraw;
  await p.waitForFunction(
    (msg) =>
      document.querySelector(".police-workspace output")?.textContent === msg,
    {},
    action === "Join" ? "Seat joined." : action + " saved.",
  );
}
async function refresh(p) {
  const pending = p.waitForResponse((r) => r.url().endsWith("/api/police"));
  await p.click("[data-op=refresh]");
  await pending;
  await p.evaluate(() => new Promise((r) => setTimeout(r, 80)));
}
try {
  const guard = await seat("Guard Lane", "Police Dispatch");
  if (await guard.$('form[data-action="Import signed round"]'))
    await submit(guard, "Import signed round");
  else
    await submit(guard, "File observation", {
      statement: "Empty bicycle rack with cut lock at library entrance",
    });
  await guard.close();
  const d = await seat("Desk A", "Police Dispatch");
  const src = await d.$eval("[name=source]", (e) => e.options[1].value);
  await submit(d, "Open call", {
    title: "Library bicycle " + tag,
    location: "Library",
    source: src,
  });
  const id = await d.$eval("[name=call]", (e) => e.value);
  await submit(d, "Caller statement", {
    caller: "Student Vale",
    statement: "Blue bicycle missing",
  });
  await submit(d, "Caller statement", {
    caller: "Library aide",
    statement: "Cut lock observed",
  });
  await submit(d, "Location", { detail: "Library east rack" });
  await submit(d, "Assign", { unit: "Campus 1" });
  await submit(d, "Assign", { unit: "Campus 2" });
  await submit(d, "Handoff", { detail: "Unit 2 collecting statement" });
  await d.screenshot({ path: "dispatch.png" });
  const o = await seat("Officer Lee", "Police Records");
  await o.select("[name=call]", id);
  await submit(o, "Start report", { title: "Bicycle report " + tag });
  await submit(o, "Party", { name: "Student Vale", partyRole: "Owner" });
  await submit(o, "Property", { description: "Blue bicycle" });
  await submit(o, "Draft", { body: "Blue bicycle. Private witness WREN-42." });
  await open(o);
  await launch(o, "Public Safety", "Police Records");
  await o.waitForSelector("form[data-action=Submitted]");
  await submit(o, "Submitted", {
    body: "Blue bicycle. Private witness WREN-42.",
  });
  const v = await seat("Sgt Ellis", "Police Records");
  await submit(v, "Returned", { body: "Specify rack location." });
  await refresh(o);
  await submit(o, "Submitted", { body: "East rack. Private witness WREN-42." });
  await refresh(v);
  await submit(v, "Approved", { body: "Location verified." });
  await refresh(o);
  await submit(o, "Supplement", { body: "Lock recovered." });
  const k = await seat("Clerk Vale", "Police Records");
  await k.click('[data-op="copy-narrative"]');
  await k.$eval("[name=public_text]", (field) => {
    const start = field.value.indexOf("WREN-42");
    if (start < 0) throw Error("Submitted narrative missing");
    field.setSelectionRange(start, start + 7);
  });
  await k.click('[data-op="redact"]');
  const extract = await k.$eval("[name=public_text]", (field) => field.value);
  assert.equal(extract, "East rack. Private witness [redacted].");
  await submit(k, "Release", {
    recipient: "Training liaison",
    public_text: extract,
  });
  await k.click("[data-op=export]");
  await button(k, "Use this folder", ".codi-file-picker ");
  await k.waitForFunction(() =>
    document
      .querySelector(".police-workspace output")
      .textContent.startsWith("Saved "),
  );
  const path = (
    await k.$eval(".police-workspace output", (n) => n.textContent)
  ).slice(6);
  const fid = await files(k),
    name = path.replace(/^\//, "");
  const snap = await file(k, fid, "snapshot", { path: name });
  const decoded = await k.$eval(
    '.window[data-window="' + fid + '"]',
    async (n, args) => {
      const out = await n.appView.execute("download", args);
      return new TextDecoder().decode(out.data);
    },
    {
      path: name,
      expectedRevision: snap.sha256,
      acceptedRevision: snap.acceptedRevision,
    },
  );
  assert.equal(decoded, extract);
  await file(k, fid, "open", { path: name });
  console.log("Verified exported bytes and reopened in Files", snap.sha256);
  await k.waitForFunction(
    (expected) =>
      [...document.querySelectorAll(".window.focused .cm-content")].some(
        (el) => el.innerText.trim() === expected,
      ),
    { timeout: 15000 },
    extract,
  );
  await k.screenshot({ path: "release-in-files.png" });
  await open(k);
  const reopened = await files(k);
  const persisted = await file(k, reopened, "snapshot", { path: name });
  assert.equal(persisted.sha256, snap.sha256);
  console.log("PASS signed Files release survives desktop reload");
  for (const unit of ["Campus 1", "Campus 2"])
    for (const state of ["Acknowledged", "Arrived", "Cleared"])
      await submit(d, "Unit status", { unit, state });
  await submit(d, "Close", { disposition: "Report filed" });
  console.log("PASS", id, path);
  for (const p of [o, v, k]) await p.browserContext().close();
  const host = await seat("Instructor", "Police Dispatch");
  await submit(host, "Start exercise", {
    profile: "Municipal",
    name: "Found keys",
  });
  const roster = await host.$$eval(".police-workspace tr", (rows) =>
    Object.fromEntries(
      rows
        .map((r) => [...r.querySelectorAll("td")].map((td) => td.textContent))
        .filter((r) => r.length === 2),
    ),
  );
  const officer = await seat("Officer Lee", "Police Records", roster);
  await submit(officer, "Start report", { title: "Walk-in · found keys" });
  await submit(officer, "Draft", {
    body: "Keys handed to the municipal desk.",
  });
  const desk = await seat("Desk A", "Police Dispatch", roster);
  await submit(desk, "Open call", {
    title: "Duplicate inquiry",
    location: "Town hall",
  });
  await submit(desk, "Close", { disposition: "Canceled duplicate" });
  assert(
    !(await desk.$eval(".police-workspace", (n) => n.innerText)).includes(
      "Library bicycle",
    ),
  );
  await refresh(d);
  assert(
    !(await d.$eval(".police-workspace", (n) => n.innerText)).includes(
      "Duplicate inquiry",
    ),
  );
  console.log(
    "PASS municipal walk-in, canceled call, instructor exercise start, two isolated desktops",
  );
} finally {
  await b.close();
}
