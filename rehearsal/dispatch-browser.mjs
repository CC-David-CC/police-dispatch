// Exercise the actual named desks in a loopback WebOS candidate.
import assert from "node:assert/strict";
import {readFile, writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";

const accounts = JSON.parse(await readFile(process.env.POLICE_ACCOUNTS, "utf8"));
const {browser, open, button, launch} = await import(process.env.WEBOS_BROWSER_HELPERS
  ? pathToFileURL(process.env.WEBOS_BROWSER_HELPERS) : "./browser.mjs");
const agency = process.env.POLICE_BROWSER_AGENCY;
const tag = Date.now().toString(36);
const bicycle = "Library bicycle " + tag, noise = "Library noise " + tag, umbrella = "Found umbrella " + tag;
const exe = await browser();
const workspace = ".window.focused .police-workspace ";
const problems = [];
function formSelector(action) { return workspace + 'form[data-action="' + action + '"]'; }
async function idle(page) {
  await page.waitForFunction((scope) => document.querySelector(scope)?.getAttribute("aria-busy") !== "true",
    {}, workspace.trim());
}
async function fill(page, action, values) {
  await idle(page);
  const form = await page.waitForSelector(formSelector(action));
  for (const [name, value] of Object.entries(values)) {
    const control = await form.$('[name="' + name + '"]');
    const type = await control.evaluate((el) => el.tagName);
    if (type === "SELECT") await control.select(value);
    else await control.type(value);
  }
  return form;
}
async function submit(page, action, values) {
  await page.bringToFront();
  const form = await fill(page,action,values);
  await form.evaluate((element) => element.requestSubmit());
}
async function contains(page, selector, text) {
  try {
    await page.waitForFunction((selector,text) => document.querySelector(selector)?.textContent.includes(text),
      {timeout:15000}, selector, text);
  } catch (error) {
    const current = await page.$eval(workspace + "output", (element) => element.textContent).catch(() => "(unavailable)");
    throw new Error("Expected " + text + ", active desk status was " + current, {cause:error});
  }
}
async function view(page, name) { await page.select(workspace + 'select[name="tab"]', name); }
async function selectCall(page, title) {
  await idle(page);
  const selector = workspace + '[data-navigation] select[name="call"]';
  await page.waitForSelector(selector);
  const id = await page.$eval(selector, (select, title) =>
    [...select.options].find((option) => option.textContent.includes(title))?.value, title);
  assert(id, "Call missing from selected desk");
  await page.select(selector, id);
  return id;
}
async function desk(account, actor, role) {
  const context = await exe.createBrowserContext();
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  await open(page);
  await page.click("button.account");
  await page.click("[data-account-action=signin]");
  await page.type('[aria-label="Username"]', accounts[account].username);
  await page.type('[aria-label="Password"]', accounts[account].password);
  await button(page, "Sign in", ".account-form ");
  await page.waitForFunction(() => !document.querySelector(".account-form") &&
    document.querySelector("button.account")?.ariaLabel?.startsWith("Session: "));
  await launch(page, "Public Safety", "Police Dispatch");
  await button(page, agency + " · " + actor + " · " + role, workspace);
  if (await page.$(workspace + '[data-op="start-shift"]')) await button(page, "Start shift", workspace);
  await contains(page, workspace + "header", actor);
  return page;
}
try {
  const a = await desk("dispatcher", "Desk A", "dispatcher");
  const b = await desk("relief", "Desk B", "dispatcher");
  const field = await desk("officer", "Officer A", "officer");
  await submit(a,"Open call",{title:bicycle,location:"North rack"});
  await contains(a,workspace + 'output',"Open call saved");
  await submit(b,"Open call",{title:noise,location:"Reading room"});
  await contains(b,workspace + 'output',"Open call saved");
  await button(a,"Refresh",workspace);
  await selectCall(a,bicycle);
  const staleForm = await fill(b,"Assign",{unit:"Campus A"});
  await staleForm.$eval("select", (el) => el.dispatchEvent(new Event("input",{bubbles:true})));
  await submit(a,"Assign",{unit:"Campus A"});
  await contains(a,workspace + 'output',"Assign saved");
  await staleForm.evaluate((element) => element.requestSubmit());
  await contains(b,workspace + 'output',"already assigned");
  await button(field,"Refresh",workspace);
  await selectCall(field,bicycle);
  assert(!await field.$eval(workspace + "article", (node, title) => node.textContent.includes(title), noise));
  await field.setOfflineMode(true);
  await submit(field,"Unit status",{state:"Acknowledged"});
  await contains(field,workspace + ".police-outbox","Acknowledged");
  await contains(field,workspace + "output","Offline");
  await field.setOfflineMode(false);
  await contains(field,workspace + "output","Unit update confirmed");
  await field.waitForFunction((scope) => [...document.querySelectorAll(scope + "td")]
    .some((cell) => cell.textContent === "Acknowledged" && cell.nextElementSibling?.textContent === "Campus A"),
    {}, workspace);
  assert.equal(await field.$(workspace + ".police-outbox"),null);

  await submit(field,"Open field incident",{title:umbrella,location:"West desk",detail:"Claim ticket recorded"});
  await contains(field,workspace + "output","Open field incident saved");
  await submit(field,"Field update",{detail:"Stored with lost property"});
  await contains(field,workspace + "output","Field update saved");
  await button(a,"Refresh",workspace);
  await view(a,"handovers");
  await submit(a,"Send shift handover",{recipient:"Desk B",note:"Confirm collection before closing"});
  await contains(a,workspace + "output","Send shift handover saved");
  await button(b,"Refresh",workspace);
  await view(b,"handovers");
  await submit(b,"Accept shift handover",{});
  await contains(b,workspace + "output","Accept shift handover saved");
  await contains(b,workspace + "article","Accepted");
  await contains(b,workspace + "article",umbrella);
  await b.screenshot({path: process.env.POLICE_HANDOVER_SCREENSHOT ?? "dispatch-handover.png"});
  await selectCall(field,bicycle);
  await field.setOfflineMode(true);
  await submit(field,"Unit status",{state:"Arrived"});
  await contains(field,workspace + ".police-outbox","Arrived");
  await view(a,"board");
  await selectCall(a,bicycle);
  await submit(a,"Unit status",{state:"Cleared"});
  await contains(a,workspace + 'output',"Unit update confirmed");
  if (!process.env.POLICE_BACKGROUND_RECONNECT) await field.bringToFront();
  await field.setOfflineMode(false);
  await contains(field,workspace + ".police-outbox","is now Cleared");
  await button(field,"Dismiss queued update",workspace);
  await field.waitForSelector(workspace + ".police-outbox",{hidden:true});
  await button(field,"End shift",workspace);
  await button(field,"Start shift",workspace);
  await field.waitForSelector(formSelector("Open field incident"));
  assert.deepEqual(problems,[]);
  console.log(JSON.stringify({namedDesks:true,assignmentConflict:true,officerCallScope:true,offlineRetried:true,offlineConflictReviewed:true,
    fieldIncident:true,handoverAccepted:true,shiftEndedAndReopened:true},null,2));
} finally { await exe.close(); }
