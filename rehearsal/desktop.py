"""Assemble a separate rehearsal desktop from a built WebOS viewer."""

import hashlib, json, os, shutil, sys
from pathlib import Path

base, dest, records = map(lambda p: Path(p).resolve(), sys.argv[1:])
dispatch = Path(__file__).resolve().parents[1]
shutil.copytree(base, dest, copy_function=os.link)


def replace(path, content):
    temp = path.with_suffix(".stage-tmp")
    temp.write_text(content)
    temp.replace(path)


profile = dest / "viewer-profile.json"
registry = dest / "assets/desktop/apps.json"
apps = json.loads(registry.read_text())
settings = json.loads(profile.read_text())
for repo in (dispatch, records):
    files = {
        name: (repo if name == "index.mjs" else dispatch).joinpath(name).read_bytes()
        for name in ("index.mjs", "workspace.mjs", "style.css")
    }
    inventory = {
        name: {"sha256": hashlib.sha256(content).hexdigest(), "bytes": len(content)}
        for name, content in files.items()
    }
    bundle = hashlib.sha256(json.dumps(inventory, sort_keys=True).encode()).hexdigest()
    folder = Path("assets/desktop/apps") / repo.name / bundle
    (dest / folder).mkdir(parents=True)
    for name, content in files.items():
        (dest / folder / name).write_bytes(content)
    apps["apps"].append(
        dict(
            id=repo.name,
            kind="browser",
            path=str(folder / "index.mjs"),
            **inventory["index.mjs"],
            bundleSHA256=bundle,
            files=inventory,
            styles=["style.css"],
        )
    )
    settings["apps"].append(repo.name)
replace(registry, json.dumps(apps))
replace(profile, json.dumps(settings))
path = dest / "app.js"
js = path.read_text()
anchors = {
    "const threeDApps=": "const policeApps={'police-dispatch':'Police Dispatch','police-records':'Police Records'};\nconst threeDApps=",
    "  ...(Object.keys(threeDApps)": "  {name:'Public Safety',icon:'help',children:Object.values(policeApps).map(name=>({name,icon:'help'}))},\n  ...(Object.keys(threeDApps)",
    "const applicationIds=Object.freeze({": "const applicationIds=Object.freeze({...Object.fromEntries(Object.entries(policeApps).map(([id,name])=>[name,id])),",
    "const applicationDisplayNames=Object.freeze({": "const applicationDisplayNames=Object.freeze({...Object.fromEntries(Object.entries(policeApps).map(([id,name])=>[id,[name,name]])),",
}
for a, b in anchors.items():
    if js.count(a) != 1:
        raise ValueError("Unsupported desktop baseline: " + a)
    js = js.replace(a, b)
replace(path, js)
