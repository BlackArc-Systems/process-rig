import React, { useEffect, useState } from "react";
import { ArrowRight, ChevronDown, GitBranch, Plus } from "lucide-react";
import { request } from "./client";
import RepositoryForm from "./RepositoryForm";
import "./operations-pages.css";

const outcomes = [
  ["completed", "Completed"], ["failed", "Failed"], ["rejected", "Rejected"], ["canceled", "Canceled"],
  ["waiting", "Awaiting approval"], ["needs-input", "Needs input"], ["hook-wait", "Waiting for hook"],
  ["running", "Running"], ["queued", "Queued"],
];
const resolved = new Set(outcomes.slice(0, 4).map(([id]) => id));
const reviewable = new Set(["failed", "rejected", "needs-input"]);
const recent = (runs) => [...runs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
const workspace = "__workspace__";
const projectOf = (run) => run.project?.id || run.projectId || workspace;
const dateTime = (value) => new Date(value).toLocaleString();

export function projectOptions(factory, runs) {
  const ids = new Map([...(factory.managedProjects ?? []), ...factory.projects].map(({ id, name }) => [id, name]));
  for (const run of runs) {
    const id = projectOf(run);
    if (id !== workspace && !ids.has(id)) ids.set(id, run.project?.name ?? id + " (historical)");
  }
  ids.set(workspace, "Fresh workspace");
  return ids;
}

export function ProjectPicker({ projects, value, onChange }) {
  return <label className="picker"><GitBranch size={15}/><select aria-label="Filter by project" value={value} onChange={onChange}>
    <option value="">All projects</option>
    {[...projects].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
  </select><ChevronDown size={13}/></label>;
}

export function projectMatches(run, project) {
  return !project || projectOf(run) === project;
}

export function Projects({ factory, runs, start, refresh }) {
  const [editing, setEditing] = useState(null);
  const [addingRepository, setAddingRepository] = useState(false);
  const [repositoryId, setRepositoryId] = useState("");
  const [addedRepositories, setAddedRepositories] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const projects = new Map((factory.managedProjects ?? []).map((project) => [project.id, project]));
  const repositoryNames = new Map([...addedRepositories, ...(factory.projectRepositories ?? factory.projects)]
    .map(({ id, name }) => [id, name]));

  function edit(project) {
    setError("");
    setEditing(project);
    setRepositoryId(project?.repositoryId ?? "");
    setAddingRepository(false);
  }

  async function save(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const repositoryId = form.get("repositoryId");
    if (repositoryId === null) {
      setError("Select an available repository or an empty workspace.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const path = editing.id ? "/projects/" + encodeURIComponent(editing.id) : "/projects";
      await request(path, { name: form.get("name"), repositoryId: repositoryId || null }, editing.id ? "PUT" : "POST");
      refresh();
      edit(null);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <div className="page-heading"><div><h1>Projects</h1><p>Group runs around a project with an empty workspace or a registered repository.</p></div>
      <button className="primary" onClick={() => edit({})} disabled={Boolean(editing)}><Plus size={16}/> New project</button></div>
    {editing && <form className="panel project-form" key={editing.id ?? "new"} onSubmit={save}>
      <h2>{editing.id ? "Edit project" : "New project"}</h2>
      <label>Project name<input name="name" required maxLength={100} defaultValue={editing.name} disabled={busy} autoFocus/></label>
      <label>Starting workspace<select name="repositoryId" value={repositoryId} onChange={(event) => setRepositoryId(event.target.value)}
        disabled={busy || addingRepository}>
        <option value="">Empty workspace</option>
        {editing.repositoryId && !repositoryNames.has(editing.repositoryId) &&
          <option value={editing.repositoryId} disabled>{editing.repositoryId} (unavailable)</option>}
        {repositoryNames.size > 0 && <optgroup label="Registered repositories">
          {[...repositoryNames].map(([id, name]) => <option key={id} value={id}>{name === id ? id : name + " (" + id + ")"}</option>)}
        </optgroup>}
      </select></label>
      <p>Each run starts in its own folder. A repository supplies the starting files.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="ops-actions">
        <button className="secondary" type="button" onClick={() => setAddingRepository(true)} disabled={busy || addingRepository}><Plus size={15}/> Add repository</button>
        <button className="secondary" type="button" onClick={() => edit(null)} disabled={busy || addingRepository}>Cancel</button>
        <button className="primary" type="submit" disabled={busy || addingRepository}>{busy ? "Saving…" : "Save project"}</button>
      </div>
    </form>}
    {addingRepository && <RepositoryForm className="panel project-form" onCancel={() => setAddingRepository(false)}
      onRegistered={(repository) => {
        setAddedRepositories((previous) => [...previous, repository]);
        setRepositoryId(repository.id);
        setAddingRepository(false);
        setError("");
        refresh();
      }}/>}
    <div className="ops-grid">{[...projectOptions(factory, runs)].map(([id, name]) => {
      const project = projects.get(id);
      const projectRuns = runs.filter((run) => projectOf(run) === id);
      const available = project ? project.available : id === workspace || factory.projects.some((item) => item.id === id);
      return <section className="panel ops-card" key={id}>
        <h2><GitBranch size={18}/> {name}</h2>
        {project && <p>{project.repositoryId ? repositoryNames.get(project.repositoryId) ?? project.repositoryId : "Empty workspace"}
          {!available && " · Unavailable for this factory"}</p>}
        <p>{projectRuns.length} listed · {projectRuns.filter((run) => !resolved.has(run.status)).length} open</p>
        <div className="ops-actions"><a className="secondary" href={"#/threads?project=" + encodeURIComponent(id)}>View runs <ArrowRight size={15}/></a>
          {project && <button className="secondary" onClick={() => edit(project)} disabled={Boolean(editing)}>Edit</button>}
          {available && <button className="primary" onClick={() => start(undefined, undefined, id === workspace ? "" : id)}><Plus size={15}/> New run</button>}
        </div>
      </section>;
    })}</div>
  </>;
}

export function Metrics({ factory, runs, Rows }) {
  const [days, setDays] = useState("30");
  const [project, setProject] = useState("");
  const [workflow, setWorkflow] = useState("");
  const projects = projectOptions(factory, runs);
  const workflows = new Map(factory.blueprints.filter(({ conversational }) => !conversational).map(({ id, name }) => [id, name]));
  for (const { blueprintId } of runs) {
    if (!workflows.has(blueprintId)) workflows.set(blueprintId, blueprintId + " (historical)");
  }
  const since = days ? Date.now() - Number(days) * 86_400_000 : 0;
  const cohort = runs.filter((run) => Date.parse(run.createdAt) >= since && projectMatches(run, project) && (!workflow || run.blueprintId === workflow));
  const counts = new Map(outcomes.map(([id]) => [id, cohort.filter((run) => run.status === id).length]));
  const finished = cohort.filter((run) => resolved.has(run.status)).length;
  const rate = finished ? new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 }).format(counts.get("completed") / finished) : "—";
  return <>
    <div className="page-heading"><div><h1>Metrics</h1><p>Current outcomes for runs started in the selected period, based on the factory’s latest thread history.</p></div></div>
    <div className="ops-actions ops-filters">
      <label className="picker"><select aria-label="Run period" value={days} onChange={(event) => setDays(event.target.value)}>
        <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="">All time</option>
      </select><ChevronDown size={13}/></label>
      <ProjectPicker projects={projects} value={project} onChange={(event) => setProject(event.target.value)}/>
      <label className="picker"><select aria-label="Filter by workflow" value={workflow} onChange={(event) => setWorkflow(event.target.value)}>
        <option value="">All workflows</option>
        {[...workflows].map(([id, name]) => <option value={id} key={id}>{name}</option>)}
      </select><ChevronDown size={13}/></label>
    </div>
    <div className="ops-grid">
      <section className="panel ops-card"><h2>Runs started</h2><strong className="ops-number">{cohort.length}</strong></section>
      <section className="panel ops-card"><h2>Open runs</h2><strong className="ops-number">{cohort.length - finished}</strong></section>
      <section className="panel ops-card"><h2>Completion rate</h2><strong className="ops-number">{rate}</strong><p>Of {finished} closed {finished === 1 ? "run" : "runs"}</p></section>
    </div>
    <section className="panel ops-card ops-block">
      <h2>Run outcomes</h2>
      <dl className="ops-outcomes">{outcomes.map(([id, name]) => <div key={id}>
        <dt>{name}</dt><dd><span aria-hidden="true" style={{ width: (cohort.length ? counts.get(id) / cohort.length * 100 : 0) + "%" }}/><strong>{counts.get(id)}</strong></dd>
      </div>)}</dl>
    </section>
    <section className="panel ops-block">
      <div className="section-heading"><h2>Recent failed runs</h2><a className="quiet-button" href="#/improvements">Review evidence <ArrowRight size={15}/></a></div>
      {counts.get("failed") ? <Rows factory={factory} threads={recent(cohort.filter((run) => run.status === "failed")).slice(0, 8)}/> :
        <p className="workspace-empty">No failed runs in this selection.</p>}
    </section>
  </>;
}

export function Workers({ factory }) {
  return <>
    <div className="page-heading"><div><h1>Workers</h1><p>See who can run stages, which model they use, and which tools they can call.</p></div>
      <a className="secondary" href="#/factory?view=source">Add or import workers <ArrowRight size={15}/></a></div>
    <div className="ops-grid">{factory.workers.map((worker) => {
      const chat = factory.blueprints.some(({ id, conversational }) => id === worker.id && conversational);
      const path = "workers/" + worker.id + "/worker.md";
      const imported = worker.id.startsWith("@");
      return <section className="panel ops-card" key={worker.id}>
        <h2>{worker.name}</h2>
        {worker.description && <p>{worker.description}</p>}
        <dl className="ops-details">
          <dt>Role</dt><dd>{worker.role}</dd>
          <dt>Model</dt><dd>{worker.modelError || worker.model || "Factory default"}</dd>
          <dt>Runner</dt><dd>{worker.runner || "Factory default"}</dd>
          <dt>Tools</dt><dd>{worker.tools?.join(", ") || "Runtime defaults"}</dd>
        </dl>
        <div className="ops-actions">
          {chat && <a className="secondary" href={"#/chat?view=" + encodeURIComponent(worker.id)}>Chat</a>}
          <a className="secondary" href={imported ? "#/factory?view=imports" : "#/factory?view=source&file=" + encodeURIComponent(path)}>{imported ? "Shared source" : "Source"}</a>
          <a className="secondary" href="#/factory?view=models">Models</a>
          <a className="secondary" href="#/factory?view=tools">Tools &amp; skills</a>
        </div>
      </section>;
    })}</div>
  </>;
}

export function Improvements({ factory, runs, start }) {
  const candidates = recent(runs.filter((run) => reviewable.has(run.status)));
  return <>
    <div className="page-heading"><div><h1>Improve the factory</h1><p>Turn stalled or unsuccessful runs into follow-up work you can review and verify.</p></div></div>
    <div className="ops-grid">
      <section className="panel ops-card"><h2>Review runs</h2><p>Open the run to inspect its events, worker outputs and approval decisions before opening a follow-up.</p>
        <a className="quiet-button" href="#/metrics">Open metrics <ArrowRight size={15}/></a></section>
      <section className="panel ops-card"><h2>Measure a change</h2><p>Use scorer results and repeatable benchmark tasks to evaluate a change in the factory.</p>
        <div className="ops-actions"><a className="quiet-button" href="#/evaluation?view=scores">Scores <ArrowRight size={15}/></a>
          <a className="quiet-button" href="#/evaluation?view=benchmarks">Benchmarks <ArrowRight size={15}/></a></div></section>
      <section className="panel ops-card"><h2>Review factory revisions</h2><p>Compare the active source with a saved snapshot before restoring any change.</p>
        <a className="quiet-button" href="#/factory?view=revisions">Revision history <ArrowRight size={15}/></a></section>
    </div>
    <section className="panel ops-block">
      <div className="section-heading"><h2>Runs to investigate</h2><span>{candidates.length}</span></div>
      {candidates.length ? <ul className="ops-evidence">{candidates.slice(0, 20).map((run) => {
        const blueprint = factory.blueprints.find(({ id, conversational }) => id === run.blueprintId && !conversational);
        const stage = blueprint?.stages.find(({ id }) => id === run.stageId)?.name || run.stageId;
        const project = factory.projects.some(({ id }) => id === run.projectId) ? run.projectId : "";
        return <li key={run.id}><div>
          <a href={"#/threads/" + encodeURIComponent(run.id)}>{run.title} <ArrowRight size={13}/></a>
          <small>{[outcomes.find(([id]) => id === run.status)?.[1], stage, dateTime(run.updatedAt)].filter(Boolean).join(" · ")}</small>
        </div><button className="secondary" onClick={() => start(blueprint?.id,
          `Investigate a workflow improvement based on “${run.title}”.\n\nSource run ID ${run.id}\nWorkflow ${blueprint?.name || run.blueprintId}\nOutcome ${run.status}${stage ? "\nStage " + stage : ""}\n\nEvidence from the run\n\nExpected improvement and how to verify it\n`, project)}>
          Draft follow-up</button></li>;
      })}</ul> : <p className="workspace-empty">No failed, rejected, or input-blocked runs to investigate.</p>}
    </section>
  </>;
}

export function RevisionHistory({ factory, onChanged }) {
  const [history, setHistory] = useState(null);
  const [selected, setSelected] = useState(null);
  const [sources, setSources] = useState(null);
  const [file, setFile] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reload, setReload] = useState(0);
  const endpoint = "/factories/" + factory.id + "/revisions";
  const reset = () => { setHistory(null); setError(""); setConfirmed(false); setReload((value) => value + 1); };

  useEffect(() => {
    let current = true;
    request(endpoint).then((data) => { if (current) setHistory(data); },
      (error) => { if (current) setError(error.message); });
    return () => { current = false; };
  }, [endpoint, factory.revision, reload]);

  const active = history?.active;
  useEffect(() => {
    if (!active || !selected || selected === active) return;
    let current = true;
    const snapshot = (id) => request(endpoint + "?" + new URLSearchParams({ revision: id }));
    Promise.all([snapshot(active), snapshot(selected)]).then(([currentSource, saved]) => {
      if (current) setSources({ currentSource, saved });
    }, (error) => { if (current) setError(error.message); });
    return () => { current = false; };
  }, [endpoint, active, selected, reload]);

  async function restore() {
    setSaving(true);
    setError("");
    try {
      await request(endpoint, { target: selected, revision: active });
      setSelected(null);
      reset();
      onChanged();
    } catch (error) { setError(error.message); }
    finally { setSaving(false); }
  }

  const comparing = sources?.saved.revision === selected && sources?.currentSource.revision === active;
  const before = comparing ? sources.saved.files : {};
  const after = comparing ? sources.currentSource.files : {};
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((path) => before[path] !== after[path]).sort();
  const showing = paths.includes(file) ? file : paths[0];
  const oldPins = comparing ? sources.saved.pins : {};
  const newPins = comparing ? sources.currentSource.pins : {};
  const changedPins = [...new Set([...Object.keys(oldPins), ...Object.keys(newPins)])].filter((name) => oldPins[name] !== newPins[name]).sort();

  return <section className="panel ops-card">
    <h2>Factory revisions</h2>
    <p>Saved definitions are factory snapshots. Restoring one activates its source and import pins for future runs and scheduler activity.</p>
    {error && <p className="error" role="alert">{error} <button type="button" className="secondary" onClick={reset}>Refresh history</button></p>}
    {!history && !error && <p role="status">Loading revisions…</p>}
    {history && <>
      <p>Active revision <code>{active.slice(0, 12)}</code>{!history.editable && " · Managed on the host"}</p>
      <label className="picker"><select aria-label="Compare saved revision" disabled={saving} value={selected || ""} onChange={(event) => {
        setSelected(event.target.value || null); setConfirmed(false); setError(""); setFile("");
      }}>
        <option value="">Choose a saved revision</option>
        {history.revisions.filter(({ revision }) => revision !== active).map(({ revision, savedAt }) =>
          <option key={revision} value={revision}>{revision.slice(0, 12)} · {dateTime(savedAt)}</option>)}
      </select><ChevronDown size={13}/></label>
      {history.editable && history.revisions.length === 1 && <p>Save an edit in Blueprint &amp; files to create a second snapshot.</p>}
      {selected && selected !== active && !comparing && !error && <p role="status">Loading comparison…</p>}
      {comparing && <>
        {paths.length ? <>
          <p>{paths.length} changed {paths.length === 1 ? "file" : "files"}</p>
          <label className="picker"><select aria-label="Compare source file" value={showing} onChange={(event) => setFile(event.target.value)}>
            {paths.map((path) => <option key={path}>{path}</option>)}
          </select><ChevronDown size={13}/></label>
          <div className="ops-compare">
            <div><h3>Saved snapshot</h3><pre>{before[showing] ?? "(File absent)"}</pre></div>
            <div><h3>Active source</h3><pre>{after[showing] ?? "(File absent)"}</pre></div>
          </div>
        </> : <p>The source files are identical.</p>}
        {changedPins.length > 0 && <ul>{changedPins.map((name) => <li key={name}><code>{name}</code> · saved {oldPins[name]?.slice(0, 12) || "absent"} · active {newPins[name]?.slice(0, 12) || "absent"}</li>)}</ul>}
        {history.editable && (confirmed ? <div className="ops-actions">
          <button className="primary" disabled={saving} onClick={restore}>Confirm restore</button>
          <button className="secondary" disabled={saving} onClick={() => setConfirmed(false)}>Cancel</button>
        </div> : <button className="secondary" onClick={() => setConfirmed(true)}>Restore this revision</button>)}
      </>}
    </>}
  </section>;
}
