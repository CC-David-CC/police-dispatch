export function agencyAdmin(host) {
  const element = document.createElement("section");
  element.hidden = true;
  const ready = (async () => {
    if (host.session()?.public?.kind !== "registered") return;
    const ctx = await host.storage.accountFileContext();
    const request = (op, data = {}) => {
      if (!ctx.valid()) throw Error("Reopen Dispatch with your current account.");
      return ctx.files.request(op, {resource: "police-operations", ...data});
    };
    const access = await request("admin-status");
    if (!access.admin || !ctx.valid()) return;
    element.hidden = false;
    element.innerHTML = `<details><summary>Provision an agency</summary><form>
      <label>Agency name<input name="name" required maxlength="120"></label>
      <label>Service area<input name="profile" required maxlength="120"></label>
      <label>Environment<select name="mode"><option>training</option>${access.trainingOnly ? "" : "<option>operational</option>"}</select></label>
      <label><input name="publicIntake" type="checkbox"> Enable a public resident report destination</label>
      <label>Destination label<input name="intakeLabel" maxlength="120" value="Community reports"></label>
      <fieldset><legend>Staff</legend></fieldset><button type="button" data-add="staff">Add staff member</button>
      <fieldset><legend>Units</legend></fieldset><button type="button" data-add="units">Add unit</button>
      <fieldset><legend>Vehicle Registry desks</legend></fieldset><button type="button" data-add="registryGrants">Add registry desk</button>
      ${access.custody ? '<fieldset><legend>Custody facility desks</legend></fieldset><button type="button" data-add="facilityDesks">Add facility desk</button>' : ''}
      ${access.partnerDesks ? '<fieldset><legend>Legal issuing desks</legend></fieldset><button type="button" data-add="issuingDesks">Add issuing desk</button><fieldset><legend>Fleet person transport</legend></fieldset><button type="button" data-add="transportDesks">Add transport desk</button>' : ''}
      <button>Create agency</button><output></output></form></details>`;
    const form = element.querySelector("form");
    const add = (kind) => {
      const row = document.createElement("div");
      row.dataset.kind = kind;
      row.innerHTML = kind === "staff" ?
        '<label>WebOS account ID<input name="subject" required></label><label>Staff name<input name="actor" required></label><label>Role<select name="role"><option>dispatcher</option><option>officer</option><option>supervisor</option><option>clerk</option><option>guard</option></select></label>' :
        '<label>Unit name<input name="name" required></label><label>Assigned officer name<input name="officer" required></label>';
      if (kind === "registryGrants") row.innerHTML =
        '<label>WebOS account ID<input name="subject" required></label><label>Registry role<select name="role"><option>applicant</option><option>registrar</option></select></label>';
      if (kind === "facilityDesks") row.innerHTML =
        '<label>Facility name<input name="facility" required maxlength="160"></label><label>Staff WebOS account ID<input name="subject" required></label>';
      if (kind === "issuingDesks" || kind === "transportDesks") {
        row.innerHTML='<label>WebOS account ID<input name="subject" required></label>';
        if (kind === "transportDesks") row.innerHTML+='<label>Transport duty<select name="duty"><option>coordinator</option><option>driver</option></select></label>';
      }
      const remove = document.createElement("button");
      remove.type = "button"; remove.textContent = "Remove";
      remove.onclick = () => row.remove();
      row.append(remove);
      form.querySelector('[data-add="'+kind+'"]').previousElementSibling.append(row);
    };
    add("staff");
    for (const b of form.querySelectorAll("[data-add]")) b.onclick = () => add(b.dataset.add);
    let exercise = crypto.randomUUID();
    form.onsubmit = async (event) => {
      event.preventDefault();
      const submit = event.submitter;
      if (submit) submit.disabled = true;
      const roster = {exercise};
      for (const k of ["name","profile","mode"]) roster[k] = form.querySelector('[name="'+k+'"]').value;
      roster.publicIntake = form.querySelector('[name="publicIntake"]').checked;
      roster.intakeLabel = roster.publicIntake ? form.querySelector('[name="intakeLabel"]').value : "";
      for (const kind of ["staff","units","registryGrants","facilityDesks","issuingDesks","transportDesks"]) roster[kind] = Array.from(form.querySelectorAll('[data-kind="'+kind+'"]'), row =>
        Object.fromEntries(Array.from(row.querySelectorAll("[name]"), el => [el.name,el.value])));
      try {
        const res = await request("provision",{roster});
        if (res.error) throw Error(res.error);
        form.querySelector("output").textContent = "Created agency " + res.exercise;
        exercise = crypto.randomUUID();
        form.reset();
      } catch (e) { form.querySelector("output").textContent = e.message; }
      finally { if (submit) submit.disabled = false; }
    };
    const coverage = document.createElement("details");
    coverage.innerHTML = '<summary>Dispatch coverage from Shifts</summary><form><label>Agency<select name="agency" required></select></label><label>Published staffing board<select name="board" required></select></label><label>Dispatch duty as published<input name="duty" required maxlength="120"></label><button>Link published coverage</button><output></output></form>';
    element.append(coverage);
    const cfg = coverage.querySelector("form"), notice = cfg.querySelector("output");
    coverage.ontoggle = async () => {
      if (!coverage.open) return;
      try {
        const data = await request("coverage-options");
        if (data.error) throw Error(data.error);
        cfg.elements.agency.replaceChildren(...data.agencies.map(a => new Option(a.name+" · "+a.mode,a.id)));
        cfg.elements.board.replaceChildren(...data.boards.map(b => new Option(b.site+" · "+b.week,b.id)));
        notice.textContent = data.boards.length ? "" : "Publish a staffing board in Shifts to link it here.";
      } catch (error) {notice.textContent=error.message;}
    };
    cfg.onsubmit = async event => {
      event.preventDefault();
      try {
        const data=await request("link-coverage",{exercise:cfg.elements.agency.value,board:cfg.elements.board.value,duty:cfg.elements.duty.value});
        if (data.error) throw Error(data.error);
        notice.textContent="Published staffing board linked.";
      } catch (error) {notice.textContent=error.message;}
    };
  })().catch(() => {});
  return {element,ready};
}
