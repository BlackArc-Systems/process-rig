import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Markdown from "react-markdown";
import { questionsIn, typedMarkdown } from "./typed-output.js";
import { reworkOf } from "./rework.js";
import { notesByOutput } from "./stage-notes.js";
import remarkGfm from "remark-gfm";
import {
  Activity, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, BarChart3, Box, Check,
  ChevronDown, ChevronRight, CircleAlert, CircleCheck, Code2, Columns2, Compass, Copy, Diamond,
  FileDiff, Files, GitBranch, LayoutDashboard, Layers3, LockKeyhole, LogOut, MessageSquare, Moon, Paperclip, Plus,
  Search, Settings, ShieldCheck, Sparkles, Sun, Terminal, Waypoints, Workflow, X, PenLine,
} from "lucide-react";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/geist";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/space-grotesk";
import "./style.css";
import "./themes.css";
import BlueprintView from "./BlueprintView";
import { Improvements, Metrics, Projects, ProjectPicker, RevisionHistory, Workers, projectMatches, projectOptions } from "./Operations";
import ArtifactReview, { DeliverablePreview } from "./ArtifactReview";
import { request, threadPath, patchUrl, failedPatchUrl } from "./client";
import { attachmentAccept } from "../../attachment-formats.mjs";
import { readAttachments, validateAttachmentSelection } from "./attachments.js";

const pages = [
  ["inbox", "Overview", LayoutDashboard], ["projects", "Projects", GitBranch], ["threads", "Threads", Layers3], ["metrics", "Metrics", Activity],
  ["blueprint", "Blueprint", Workflow], ["workers", "Workers", Box], ["chat", "Worker Chat", MessageSquare],
  ["evaluation", "Evaluation", BarChart3], ["improvements", "Improve", Sparkles], ["factory", "Factory", Settings],
  ["governance", "Governance", ShieldCheck], ["settings", "Settings", Settings],
];
const FactoryStudio = React.lazy(() => import("./FactoryStudio"));
const FactoryResources = React.lazy(() => import("./FactoryResources"));
const SharedImports = React.lazy(() => import("./SharedImports"));
const ModelProviders = React.lazy(() => import("./ModelProviders"));
const Secrets = React.lazy(() => import("./Secrets"));
const ModelAccounts = React.lazy(() => import("./ModelAccounts"));
const ProviderCredentials = React.lazy(() => import("./ProviderCredentials"));
const IntegrationSettings = React.lazy(() => import("./IntegrationSettings"));
const Evaluation = React.lazy(() => import("./Evaluation"));
const StageResources = React.lazy(() => import("./OperationsResource").then(module => ({ default: module.StageResources })));
const RunnerResources = React.lazy(() => import("./OperationsResource").then(module => ({ default: module.RunnerResources })));
const WebhookResources = React.lazy(() => import("./OperationsResource").then(module => ({ default: module.WebhookResources })));
const GovernancePolicy = React.lazy(() => import("./OperationsResource").then(module => ({ default: module.GovernancePolicy })));
const GovernanceAudit = React.lazy(() => import("./OperationsResource").then(module => ({ default: module.GovernanceAudit })));
const labels = { waiting: "Needs approval", "needs-input": "Needs input", "hook-wait": "Waiting for hook", running: "Running", queued: "Queued", completed: "Completed",
  rejected: "Rejected", failed: "Failed", canceled: "Canceled" };
const roles = {
  plumb: { icon: Compass, title: "Design & strategy" },
  rivet: { icon: Code2, title: "Code & research" },
  folio: { icon: PenLine, title: "Writing & documentation" },
};
const sample = "Add CSV export to activity reports. Define the expected columns, empty states, and acceptance checks.";
const platformKey = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
const href = (id, chat = false) => (chat ? "#/chat/" : "#/threads/") + id;
const threadsHref = (filter, project) => "#/threads?" + new URLSearchParams({ view: filter, ...(project && { project }) });
const chatHref = (worker) => "#/chat?view=" + encodeURIComponent(worker);
const date = (value) => new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const running = (thread) => ["running", "queued", "hook-wait"].includes(thread.status);
const attention = (thread) => ["waiting", "needs-input", "failed"].includes(thread.status);
const deliverableUrl = (id, path) => "/api/v1" + threadPath(id) + "/file?path=" + encodeURIComponent(path);
const deliverableName = (path) => path.replace(/^deliverables\//, "");

function Mark() {
  return <span className="mark" aria-hidden="true"><span/><span/><span/></span>;
}

function WorkerIcon({ id, size = 19 }) {
  const Icon = roles[id]?.icon || Sparkles;
  return <span className={"worker-icon " + id}><Icon size={size}/></span>;
}

function Status({ status }) {
  return <span className={"status " + status}><i/>{labels[status] || status}</span>;
}

function Dialog({ title, onClose, kind, children }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className={"dialog-" + kind}
    onCancel={(event) => { event.preventDefault(); onClose(); }} aria-label={title}>
    <div className="dialog-content">
      <div className="section-heading"><h2>{title}</h2><button className="icon-button" aria-label="Close" onClick={onClose}><X size={19}/></button></div>
      {children}
    </div>
  </dialog>;
}

function RichText({ children }) {
  return <div className="rich"><Markdown remarkPlugins={[remarkGfm]} disallowedElements={["img"]}>{children}</Markdown></div>;
}

function shortTitle(prompt) {
  const line = prompt.trim().split("\n")[0].replace(/^#+\s*/, "");
  const sentence = line.split(/[.!?]\s/u)[0];
  const title = sentence.length >= 12 ? sentence : line;
  if (title.length <= 96) return title;
  const end = title.lastIndexOf(" ", 94);
  return title.slice(0, end > 68 ? end : 94) + "…";
}

function Composer({ factory, blueprints = factory.blueprints, initial = {}, create, busy, commands = [] }) {
  const [prompt, setPrompt] = useState(initial.prompt || "");
  const [blueprintId, setBlueprint] = useState(initial.blueprintId || blueprints[0]?.id);
  const [projectId, setProject] = useState(initial.projectId ?? factory.projects[0]?.id ?? "");
  const input = useRef(null);
  const [attachments, setAttachments] = useState([]);
  const [attachmentError, setAttachmentError] = useState("");
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [dragging, setDragging] = useState(false);
  const blueprint = blueprints.find((item) => item.id === blueprintId) || blueprints[0];
  const focusedChat = blueprints.length === 1 && Boolean(blueprint?.conversational);
  const managedProjects = (factory.managedProjects ?? []).filter(({ available }) => available);
  useEffect(() => {
    if (initial.focus && input.current) {
      const end = input.current.value.length;
      input.current.setSelectionRange(end, end);
    }
  }, [initial.focus]);
  async function addFiles(selected) {
    if (!selected.length || loadingFiles || busy) return;
    setAttachmentError("");
    setLoadingFiles(true);
    try {
      setAttachments(await readAttachments(selected, attachments));
    } catch (error) {
      setAttachmentError(error.message);
    } finally { setLoadingFiles(false); }
  }
  function submit(event) {
    event?.preventDefault();
    if (!blueprint || !prompt.trim() || busy || loadingFiles) return;
    const title = shortTitle(prompt) || "Untitled request";
    const target = managedProjects.some(({ id }) => id === projectId) ? { managedProjectId: projectId } : { projectId };
    create({ title, prompt: prompt.trim(), blueprintId: blueprint.id, ...target, attachments: attachments.map(({ name, text }) => ({ name, text })) });
  }
  return <form className={"composer" + (dragging ? " dragging" : "") + (focusedChat ? " focused-chat" : "")} onSubmit={submit}
    onDragOver={(event) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragging(true);
    }}
    onDragLeave={(event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    }}
    onDrop={(event) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      setDragging(false);
      addFiles([...event.dataTransfer.files]);
    }}>
    <textarea ref={input} autoFocus={Boolean(initial.focus)} aria-label="Describe your request"
      placeholder={blueprint?.conversational ? "Message " + blueprint.name + "…" : "Describe a feature, a bug, or an idea…"}
      rows={3} maxLength={12000} value={prompt} onChange={(event) => setPrompt(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit(event); }}/>
    {attachments.length > 0 && <div className="attachment-chips">{attachments.map((file) =>
      <button type="button" key={file.name} aria-label={"Remove " + file.name} disabled={loadingFiles} onClick={() => setAttachments((previous) => previous.filter(({ name }) => name !== file.name))}>
        <Paperclip size={13}/>{file.name}<X size={13}/>
      </button>)}</div>}
    {attachmentError && <p className="error attachment-error" role="alert">{attachmentError}</p>}
    <div className="composer-toolbar">
      {commands.length > 0 && <label className="picker"><Terminal size={15}/><select aria-label="Worker command"
        value={commands.find((name) => prompt.match(/^\/(\S+)/)?.[1] === name) ?? ""}
        onChange={(event) => {
          const command = event.target.value;
          const text = prompt.replace(/^\/[^\s]+\s*/, "");
          setPrompt(command ? "/" + command + " " + text : text);
          input.current?.focus();
        }}>
        <option value="">Choose command</option>
        {commands.map((name) => <option value={name} key={name}>/{name}</option>)}
      </select><ChevronDown size={12}/></label>}
      {!focusedChat && <label className="picker"><Waypoints size={15}/><select aria-label={blueprint?.conversational ? "Worker" : "Workflow"} value={blueprint?.id || ""} onChange={(event) => setBlueprint(event.target.value)}>
        {blueprints.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select><ChevronDown size={12}/></label>}
      <label className="picker"><GitBranch size={15}/><select aria-label="Project or workspace" value={projectId} onChange={(event) => setProject(event.target.value)}>
        <option value="">New workspace</option>
        {managedProjects.length > 0 && <optgroup label="Projects">
          {managedProjects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </optgroup>}
        {factory.projects.length > 0 && <optgroup label="Repositories">
          {factory.projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </optgroup>}
      </select><ChevronDown size={12}/></label>
      <label className="attach-picker" title="Attach input files"><Paperclip size={17}/>
        <input type="file" aria-label="Attach input files" multiple accept={attachmentAccept} disabled={loadingFiles}
          onChange={(event) => {
            const selected = [...event.target.files];
            event.target.value = "";
            addFiles(selected);
          }}/>
      </label>
      <button className="send" aria-label={blueprint?.conversational ? "Send message" : "Start run"} title="Submit (Ctrl or Command + Enter)" disabled={!blueprint || busy || loadingFiles || !prompt.trim()}>
        <span>{busy ? "Starting…" : blueprint?.conversational ? "Send" : "Start run"}</span><ArrowUpRight size={17}/>
      </button>
    </div>
  </form>;
}

function StageRail({ blueprint, thread }) {
  const stages = blueprint?.stages ?? [];
  const current = stages.findIndex(({ id }) => id === thread.stageId);
  const visited = new Set(thread.outputs?.map(({ stageId }) => stageId));
  const branching = Array.isArray(blueprint?.start) || stages.some((stage) => stage.parentId || Array.isArray(stage.to));
  return <span className="stage-rail" aria-label={"Workflow status: " + labels[thread.status]}>
    {stages.map((stage, index) => {
      const done = visited.has(stage.id) || (!branching && (thread.status === "completed" || index < current));
      const state = index === current ? thread.status : done ? "done" : "";
      return <i key={stage.id} className={state} title={stage.name}/>;
    })}
  </span>;
}

function ThreadRows({ factory, threads }) {
  return <div className="thread-rows">{threads.map((thread) => {
    const blueprint = factory.blueprints.find(({ id }) => id === thread.blueprintId);
    return <a className="thread-row" href={href(thread.id, thread.conversational)} key={thread.id}>
      <span className="row-icon">{thread.conversational ? <WorkerIcon id={thread.blueprintId} size={16}/> : <Layers3 size={18}/>}</span>
      <span className="row-title"><strong>{thread.title}</strong><small>{thread.project?.name ?? (thread.projectId || "New workspace")} <span>·</span> {date(thread.updatedAt)}</small></span>
      <StageRail blueprint={blueprint} thread={thread}/><Status status={thread.status}/><ChevronRight size={15} className="row-next"/>
    </a>;
  })}</div>;
}

function WorkerRoster({ factory, selected, select }) {
  const order = Object.keys(roles);
  const crew = factory.workers.filter((worker) => factory.blueprints.some((blueprint) => blueprint.conversational && blueprint.id === worker.id)).sort((left, right) => {
    const rank = (worker) => order.includes(worker.id) ? order.indexOf(worker.id) : order.length;
    return rank(left) - rank(right);
  });
  return <section className="panel roster">
    <div className="section-heading"><h2>Choose a worker</h2></div>
    <div className="worker-list">{crew.map((worker) => <button key={worker.id} className="worker-row"
      aria-pressed={selected === worker.id} onClick={() => select(worker.id)}>
      <WorkerIcon id={worker.id}/><span><strong>{worker.name}</strong><small>{roles[worker.id]?.title || worker.description || worker.role}</small></span><ArrowUpRight size={17}/>
    </button>)}{!crew.length && <p className="workspace-empty">Upload a worker in <a href="#/factory">Factory Studio</a> to start a chat.</p>}</div>
  </section>;
}

function WorkerChat({ factory, threads, create, busy, view }) {
  const workers = factory.blueprints.filter(({ conversational }) => conversational);
  const blueprint = workers.find(({ id }) => id === view) || workers[0];
  const conversations = threads.filter(({ blueprintId }) => blueprintId === blueprint?.id);
  const commands = factory.workers.find(({ id }) => id === blueprint?.id)?.commands;
  return <>
    <div className="page-heading"><div><h1>Worker Chat</h1><p>{factory.name}</p></div></div>
    <div className="chat-layout">
      <WorkerRoster factory={factory} selected={blueprint?.id} select={(id) => { location.hash = chatHref(id); }}/>
      {blueprint && <div className="chat-main">
        <section className="panel chat-compose">
          <div className="section-heading"><h2>Message {blueprint.name}</h2></div>
          <Composer key={blueprint.id} factory={factory} blueprints={[blueprint]} create={create} busy={busy} commands={commands}/>
        </section>
        <section className="panel">
          <div className="section-heading"><h2>Past conversations</h2></div>
          {conversations.length ? <ThreadRows factory={factory} threads={conversations}/> :
            <p className="workspace-empty">No conversations with {blueprint.name} yet.</p>}
        </section>
      </div>}
    </div>
  </>;
}

function Overview({ factory, threads, create, busy }) {
  const [draft, setDraft] = useState({ key: 0 });
  const pending = threads.filter(attention);
  const live = threads.filter(running);
  const completed = threads.filter((thread) => thread.status === "completed");
  const recent = [...threads].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const workflows = factory.blueprints.filter(({ conversational }) => !conversational);
  const indicators = [
    ["Running", live.length, Activity, "running"],
    ["Needs attention", pending.length, Diamond, "attention"],
    ["Completed", completed.length, CircleCheck, "finished"],
  ];
  return <div className="overview">
    <div className="overview-top"><div className="overview-heading">
      <h1>Factory overview</h1><p>{factory.name}</p>
    </div><a className="secondary overview-blueprint" href="#/blueprint"><Workflow size={17}/> View blueprint <ArrowUpRight size={15}/></a></div>
    <section className="hero">
      <div className="hero-art" aria-hidden="true"/>
      <div className="hero-content">
        <div className="hero-kicker"><span/><span>{workflows[0]?.specDriven ? "SPEC-DRIVEN WORKFLOW" : "WORKFLOW INTAKE"}</span></div>
        <h2>What should we build?</h2>
        <p>Describe the outcome you want, pick a workflow, and put it in motion.</p>
        {workflows.length ? <><Composer key={draft.key} initial={draft} factory={factory} blueprints={workflows} create={create} busy={busy}/>
        <div className="suggestions">
          <button onClick={() => setDraft({ key: draft.key + 1, prompt: sample, focus: true })}><Workflow size={14}/> {factory.mode === "demo" ? "Try a sample" : "Plan a change"}</button>
        </div></> : <a className="secondary" href="#/factory">Add a workflow</a>}
      </div>
    </section>
    <div className="dashboard">
      <div className="dashboard-main">
        <section className="panel recent">
          <div className="section-heading"><div><h2>Activity</h2></div><a className="quiet-button" href="#/threads">All threads <ArrowUpRight size={15}/></a></div>
          <div className="run-indicators" aria-label="Run status">
            {indicators.map(([name, count, Icon, id]) => <a key={id} href={threadsHref(id)} className={"run-indicator " + id}>
              <div><Icon size={15}/><span>{name}</span></div><strong>{count.toLocaleString()}</strong><ArrowUpRight size={13} className="indicator-arrow"/>
            </a>)}
          </div>
          {recent.length ? <ThreadRows factory={factory} threads={recent.slice(0, 5)}/> :
            <div className="empty activity-empty"><span><Layers3 size={20}/></span><div><strong>No threads yet</strong><p>Start a run to see its progress here.</p></div></div>}
        </section>
      </div>
    </div>
  </div>;
}

const groups = [
  ["all", "All", () => true],
  ["attention", "Needs attention", attention],
  ["running", "Running", running],
  ["finished", "Completed", (thread) => thread.status === "completed"],
  ["closed", "Closed", (thread) => ["rejected", "canceled"].includes(thread.status)],
];

function Threads({ factory, threads, start, view, project }) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("recent");
  const selected = groups.find(([id]) => id === view) ?? groups[0];
  const scoped = threads.filter((thread) => projectMatches(thread, project));
  const projects = projectOptions(factory, threads);
  const matches = scoped.filter((thread) => selected[2](thread) && [thread.id, thread.title, thread.project?.name, thread.projectId, thread.blueprintId]
    .join(" ").toLowerCase().includes(query.trim().toLowerCase())).sort((left, right) =>
    sort === "oldest" ? left.createdAt.localeCompare(right.createdAt) : right.updatedAt.localeCompare(left.updatedAt));
  return <>
    <div className="page-heading"><div><h1>Threads</h1><p>{scoped.length} {scoped.length === 1 ? "thread" : "threads"} in {factory.name}</p></div><button className="primary" onClick={() => start(undefined, undefined, project ? (factory.projects.some(({ id }) => id === project) ? project : "") : undefined)}><Plus size={17}/> New thread</button></div>
    <section className="panel threads-panel">
      <div className="section-heading filter-row"><div className="tabs">{groups.map(([id, label, matchesStatus]) =>
        <a aria-current={id === selected[0] ? "page" : undefined} href={threadsHref(id, project)} key={id}>{label}<small>{scoped.filter(matchesStatus).length}</small></a>)}</div>
        <div className="list-actions"><ProjectPicker projects={projects} value={projects.has(project) ? project : ""} onChange={(event) => { location.hash = threadsHref(selected[0], event.target.value); }}/><label className="search"><Search size={16}/><input type="search" aria-label="Search threads" placeholder="Search threads" value={query} onChange={(event) => setQuery(event.target.value)}/></label>
          <label className="picker"><select aria-label="Sort threads" value={sort} onChange={(event) => setSort(event.target.value)}><option value="recent">Last activity</option><option value="oldest">Oldest first</option></select><ChevronDown size={13}/></label></div>
      </div>
      {matches.length ? <ThreadRows factory={factory} threads={matches}/> : <div className="empty"><Layers3 size={25}/><strong>{scoped.length ? "No matching threads" : "No threads yet"}</strong>
        {query && <button className="secondary" onClick={() => setQuery("")}>Clear search</button>}</div>}
    </section>
  </>;
}

const factorySections = [
  ["source", "Blueprint & files"], ["imports", "Imports"], ["stages", "Stages"], ["models", "Worker models"], ["automation", "Automations"],
  ["tools", "Tools & skills"], ["runners", "Runners"], ["webhooks", "Webhooks"], ["runtime", "Runtime"], ["revisions", "Revisions"],
];
const settingsSections = [["providers", "Model providers"], ["secrets", "Secrets"], ["connections", "Connections"], ["appearance", "Appearance"]];
const evaluationSections = [["scores", "Scores"], ["benchmarks", "Benchmarks"]];
const governanceSections = [["policy", "Policy"], ["audit", "Audit trail"]];

function SectionNav({ page, label, sections, current }) {
  return <nav className="tabs workspace-sections" aria-label={label}>
    {sections.map(([id, name]) => <a key={id} href={`#/${page}?view=${id}`} aria-current={current === id ? "page" : undefined}>{name}</a>)}
  </nav>;
}

function Factory({ factory, activate, refresh, view, file, stage, hook }) {
  const section = factorySections.some(([id]) => id === view) ? view : "source";
  return <><div className="page-heading"><div><h1>Factory Studio</h1><p>{factory.name}</p></div></div>
    <SectionNav page="factory" label="Factory Studio sections" sections={factorySections} current={section}/>
    <div hidden={section !== "source"}>
      <React.Suspense fallback={<p role="status">Loading Factory Studio…</p>}>
        <FactoryStudio factoryId={factory.id} activeRevision={factory.revision} initialFile={section === "source" ? file : null}
          initialStage={section === "source" ? stage : null} availableWorkers={factory.workers}
          codingTemplateConfigured={factory.codingTemplateConfigured} onActivate={activate} onChanged={refresh}/>
      </React.Suspense>
    </div>
    <React.Suspense fallback={<p role="status">Loading factory configuration…</p>}>
      {section === "models" && <ModelProviders key={factory.id} factory={factory} onChanged={refresh}/>}
      {section === "imports" && <SharedImports key={factory.id} factory={factory} onChanged={refresh}/>}
      {["automation", "tools"].includes(section) && <FactoryResources key={factory.id} factory={factory} view={section} hook={hook}
        onChanged={refresh} onRun={(id) => { location.hash = href(id); }}/>}
      {section === "stages" && <StageResources key={factory.id} factory={factory}/>}
      {section === "runners" && <RunnerResources factory={factory}/>}
      {section === "webhooks" && <WebhookResources factory={factory}/>}
    </React.Suspense>
    {section === "revisions" && <RevisionHistory key={factory.id} factory={factory} onChanged={refresh}/>}
    {section === "runtime" && <div className="factory-grid"><section className="panel configuration"><div className="section-heading"><h2>Runtime</h2></div>
      <dl><dt>Definition</dt><dd>Open Factory Spec {factory.version}</dd><dt>Version pin</dt><dd><code>{factory.digest.slice(0, 16)}</code></dd>
        <dt>Execution</dt><dd>{factory.mode === "demo" ? "Scripted demo" : "Model endpoint"}</dd><dt>Verification</dt><dd>{factory.verification ? "Docker runner enabled" : "Docker runner disabled"}</dd></dl>
    </section><section className="panel configuration"><div className="section-heading"><h2>Repositories</h2><a className="quiet-button" href="#/projects">View projects <ArrowRight size={15}/></a></div>
      {factory.projects.length ? factory.projects.map((item) => <p key={item.id}><GitBranch size={16}/> {item.name}</p>) : <p>New threads use a fresh Git workspace.</p>}<p>Register local checkouts on the host with <code>BSF_PROJECTS</code>.</p>
    </section></div>}
  </>;
}

function EvaluationPage({ factory, threads, view }) {
  const section = view === "benchmarks" ? "benchmarks" : "scores";
  return <><div className="page-heading"><div><h1>Evaluation</h1><p>{factory.name}</p></div></div>
    <SectionNav page="evaluation" label="Evaluation sections" sections={evaluationSections} current={section}/>
    <React.Suspense fallback={<p role="status">Loading evaluation…</p>}>
      <Evaluation key={factory.id} factory={factory} threads={threads} view={section}/>
    </React.Suspense>
  </>;
}

function GovernancePage({ factory, view }) {
  const section = view === "audit" ? "audit" : "policy";
  return <><div className="page-heading"><div><h1>Governance</h1><p>{factory.name}</p></div></div>
    <SectionNav page="governance" label="Governance sections" sections={governanceSections} current={section}/>
    <React.Suspense fallback={<p role="status">Loading governance…</p>}>
      {section === "audit" ? <GovernanceAudit key={factory.id} factoryId={factory.id}/> : <GovernancePolicy factory={factory}/>}
    </React.Suspense>
  </>;
}

function SettingsPage({ view, refresh, brand, changeBrand }) {
  const section = ["jira", "composio", "github"].includes(view) ? "connections" :
    settingsSections.some(([id]) => id === view) ? view : "providers";
  return <><div className="page-heading"><div><h1>Settings</h1><p>{section === "appearance" ? "Appearance preferences for this browser." : "Connections shared by this ProcessRig instance."}</p></div></div>
    <SectionNav page="settings" label="Settings sections" sections={settingsSections} current={section}/>
    <React.Suspense fallback={<p role="status">Loading settings…</p>}>
      {section === "appearance" ? <section className="panel appearance-settings">
        <label htmlFor="workspace-theme">Theme</label>
        <select id="workspace-theme" className="secondary" value={brand} onChange={(event) => changeBrand(event.target.value)}>
          <option value="blackarc">BlackArc</option>
          <option value="processrig">Process Rig</option>
        </select>
      </section> : section === "secrets" ? <Secrets/> : section === "providers" ? <div className="pc-stack"><ModelAccounts onChanged={refresh}/><ProviderCredentials onChanged={refresh}/></div> :
        <IntegrationSettings onChanged={refresh}/>}
    </React.Suspense>
  </>;
}

// The frozen diff a write-back gate approves: per-key rows for state files, a text diff for plain files.
// Values come from the run folder on demand; the thread document holds keys only.
function WritebackChanges({ path, id }) {
  const [changeset, setChangeset] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    request(path + "/workspaces/" + id + "/changeset").then((data) => { if (!controller.signal.aborted) setChangeset(data); })
      .catch((failure) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [path, id]);
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!changeset) return <p role="status">Loading changes…</p>;
  const shown = (value) => value === undefined ? "(none)" : JSON.stringify(value);
  return <div className="writeback-changes">
    <h3>Workspace {id} <small>{changeset.files.length} files · base {changeset.baseVersion.slice(0, 19)}</small></h3>
    {!changeset.files.length && <p>No changes to write back.</p>}
    {changeset.files.map((file) => <div key={file.path}>
      <strong>{file.path}</strong>
      {file.kind === "state" ? <table><thead><tr><th>Key</th><th>Before</th><th>After</th></tr></thead><tbody>
        {file.keys.map((key) => <tr key={key.path}><td><code>{key.path}</code></td><td>{shown(key.before)}</td><td>{shown(key.after)}</td></tr>)}
      </tbody></table> : <pre className="diff">{file.diff}</pre>}
    </div>)}
  </div>;
}

function Artifact({ endpoint, patch }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [file, setFile] = useState(0);
  const [copyState, setCopyState] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const load = patch ? fetch(endpoint, { signal: controller.signal, cache: "no-store" }).then((response) => {
      if (!response.ok) throw new Error("Patch could not be loaded");
      return response.text();
    }) : request(endpoint);
    load.then((data) => { if (!controller.signal.aborted) setResult(data); })
      .catch((failure) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [endpoint, patch]);
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!result) return <p role="status">Loading…</p>;
  const files = patch
    ? result.split(/(?=^diff --git )/m).filter(Boolean).map((text) => {
      const target = text.match(/^\+\+\+ b\/(.*)$/m)?.[1] || text.match(/^--- a\/(.*)$/m)?.[1];
      return { name: target || text.split("\n")[0].replace(/^diff --git /, ""), text };
    })
    : result.documents.map(({ path, text }) => ({ name: path.split("/").slice(3).join("/"), text }));
  const selected = files[file];
  if (!selected) return <p>No files to preview.</p>;
  const lines = patch ? selected.text.split("\n") : [];
  async function copy() {
    try { await navigator.clipboard.writeText(selected.text); setCopyState("Copied"); }
    catch { setCopyState("Could not copy the selected file."); }
  }
  return <div className="artifact-view">
    <div className="artifact-actions">
      <label className="picker"><Files size={16}/><select aria-label={patch ? "Patch file" : "OpenSpec document"} value={file} onChange={(event) => { setFile(Number(event.target.value)); setCopyState(""); }}>
        {files.map(({ name }, index) => <option value={index} key={index}>{name}</option>)}</select><ChevronDown size={13}/></label>
      <div className="artifact-controls">
        <span className="sr-only" role="status">{copyState}</span>
        <button className="icon-button" aria-label="Copy selected file" title={copyState || "Copy selected file"} onClick={copy}>{copyState === "Copied" ? <Check size={16}/> : <Copy size={16}/>}</button>
        {patch && <a className="secondary" href={endpoint} download><ArrowDownToLine size={16}/> Download patch</a>}
      </div>
    </div>
    {patch ? <>
      <pre className="diff">{lines.slice(0, 8000).map((line, index) => <span key={index} className={line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : line.startsWith("@@") ? "hunk" : ""}>{line || " "}{"\n"}</span>)}</pre>
      {lines.length > 8000 && <p>Preview limited to 8,000 lines. Download the patch to see the full file.</p>}
    </> : <div className="spec-reader"><RichText>{selected.text}</RichText></div>}
  </div>;
}

function Inspector({ factory, thread, blueprint, open }) {
  const delivery = thread.artifact?.delivery;
  const priorReviews = (thread.reviewHistory || []).filter(item => item.id !== thread.review?.id);
  const modelEvents = thread.events.filter((event) => event.type === "model.finished");
  const total = (...names) => modelEvents.reduce((sum, event) => sum + names.reduce((part, name) => part + (Number(event.data?.[name]) || 0), 0), 0);
  const usage = total("inputTokens", "outputTokens");
  const cached = total("cachedInputTokens");
  return <aside className="thread-inspector">
    <section className="panel configuration"><div className="section-heading"><h2>Run details</h2><Layers3 size={16}/></div>
      <dl>{thread.project && <><dt>Project</dt><dd>{thread.project.name}</dd></>}
        <dt>Workspace</dt><dd>{thread.projectId || "New workspace"}</dd><dt>Runtime</dt><dd>{thread.mode === "demo" ? "Demo" : "Model"}</dd>
        <dt>Definition</dt><dd><code>{thread.definitionDigest.slice(0, 9)}</code></dd>
        {modelEvents.length > 0 && <><dt>Model calls</dt><dd>{modelEvents.length}</dd>{usage > 0 && <><dt>Reported tokens</dt><dd>{usage.toLocaleString()}</dd></>}{cached > 0 && <><dt>Read from cache</dt><dd>{cached.toLocaleString()} ({Math.round(100 * cached / total("inputTokens"))}% of input)</dd></>}</>}</dl>
    </section>
    <section className="panel configuration"><div className="section-heading"><h2>Workflow</h2><a className="quiet-button" href="#/blueprint" aria-label="Open blueprint"><ArrowUpRight size={15}/></a></div>
      <ol className="inspection-stages">{blueprint?.stages.map((stage) => {
        const state = thread.stageId === stage.id ? thread.status : thread.outputs.some((item) => item.stageId === stage.id) ? "completed" : null;
        return <li key={stage.id}>{stage.kind === "behavior" ? <span className="worker-icon code-icon" title="Runs in code. No model."><Code2 size={15}/></span> : <WorkerIcon id={stage.worker} size={15}/>}<span><strong>{stage.name}</strong><small>{stage.kind === "behavior" ? "Code · " + stage.behavior?.use : factory.workers.find((worker) => worker.id === stage.worker)?.name || stage.worker}</small></span>{state === "completed" ? <Check size={15}/> : state && <Status status={state}/>}</li>;
      })}</ol>
    </section>
    {thread.data?.length > 0 && <section className="panel configuration"><div className="section-heading"><h2>Stage data</h2><Code2 size={16}/></div>
      <ol className="stage-data">{thread.data.map((record) => <li key={record.name + ":" + record.version}>
        <details><summary><code>{record.name}</code> <span>v{record.version}</span>
          <small>{record.producer === "behavior" ? "code" : "worker"}{record.demo ? " · demo" : ""}</small></summary>
          <pre>{JSON.stringify(record.value, null, 2)}</pre></details>
      </li>)}</ol>
    </section>}
    {(thread.review || priorReviews.length > 0 || thread.hasSpec || thread.artifact?.changed || thread.artifact?.files?.length > 0) && <section className="panel configuration"><div className="section-heading"><h2>Artifacts</h2><Files size={16}/></div>
      {thread.review && <button className="artifact-link" onClick={() => open("review", thread.review.id)}><Files size={16}/>Review history · v{thread.review.revision} <ChevronRight size={15}/></button>}
      {priorReviews.map(item => <button className="artifact-link" key={item.id} onClick={() => open("review", item.id)}><Files size={16}/>
        <span>{blueprint?.stages.find(stage => stage.id === item.stageId)?.name || item.stageId} · {item.gateId} · v{item.revision}</span><ChevronRight size={15}/></button>)}
      {thread.hasSpec && <button className="artifact-link" onClick={() => open("spec")}><Files size={16}/>OpenSpec change <ChevronRight size={15}/></button>}
      {thread.artifact?.changed && <button className="artifact-link" onClick={() => open("patch")}><FileDiff size={16}/>Git patch <ChevronRight size={15}/></button>}
      {thread.artifact?.files?.map(({ path }) => <div className="ar-deliverable-row" key={path}>
        <button className="artifact-link" onClick={() => open("deliverable", path)}><Files size={16}/>{deliverableName(path)}<ChevronRight size={15}/></button>
        <a className="icon-button" href={deliverableUrl(thread.id, path)} aria-label={"Download " + deliverableName(path)}
          title={"Download " + deliverableName(path)} download><ArrowDownToLine size={16}/></a>
      </div>)}
      {delivery?.pull && <a className="artifact-link" href={delivery.pull.url} target="_blank" rel="noreferrer"><ArrowUpRight size={16}/>Draft pull request #{delivery.pull.number}</a>}
      {["available","failed"].includes(delivery?.status) && <button className="artifact-link" onClick={() => open("delivery")}><GitBranch size={16}/>{delivery.status === "failed" ? "Retry GitHub delivery" : "Publish draft pull request"}</button>}
      {["queued","running"].includes(delivery?.status) && <p>GitHub delivery {delivery.status}…</p>}
    </section>}
  </aside>;
}

function JsonBlock({ label, value }) {
  if (value === undefined) return null;
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return <details><summary>{label}</summary><pre>{text}</pre></details>;
}

function BehaviorRow({ event, data }) {
  const record = data.find(({ name, version }) => name === event.data.dataName && version === event.data.dataVersion);
  let input = event.data.input;
  try { input = JSON.stringify(JSON.parse(input), null, 2); } catch { /* a cut copy stays as text */ }
  return <div className="trace-behavior">
    <p><span className="code-badge"><Code2 size={11}/>Code</span> {event.data.behavior}@{event.data.version}
      {event.data.cached && " · reused saved result"}{event.data.demo && " · demo fixture"}
      {event.data.calls != null && " · " + event.data.calls + " host call" + (event.data.calls === 1 ? "" : "s")}
      {" · digest "}<code>{event.data.digest?.slice(0, 9)}</code></p>
    <JsonBlock label="Input" value={input}/>
    <JsonBlock label={"Output · " + event.data.dataName + " v" + event.data.dataVersion} value={record?.value}/>
  </div>;
}

function Trace({ events, data = [] }) {
  const [filter, setFilter] = useState("all");
  const categories = [
    ["all", "All events", () => true],
    ["tools", "Tools", (event) => event.type.startsWith("tool")],
    ["checks", "Verification", (event) => event.data?.name === "verify"],
    ["models", "Model & routing", (event) => /^(model|routing)\./.test(event.type)],
    ["behaviors", "Code", (event) => event.type.startsWith("behavior.")],
    ["review", "Review", (event) => /^(review|gate)\./.test(event.type)],
    ["hooks", "Hooks", (event) => event.type.startsWith("hook.")],
  ];
  const items = events.filter(categories.find(([id]) => id === filter)[2]);
  return <div className="trace-view">
    <div className="trace-toolbar" role="group" aria-label="Filter activity">
      {categories.map(([id, label, check]) => <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>
        {label} <small>{events.filter(check).length}</small>
      </button>)}
    </div>
    {!items.length && <p className="trace-empty" role="status">No matching events in this run.</p>}
    <ol className="trace">{items.map((event) => <li key={event.id}>
    <div><span className={"trace-icon " + (event.data?.ok === false ? "error" : "")}>{event.type.startsWith("behavior.") ? <Code2 size={15}/> : event.type.startsWith("tool") ? <Terminal size={15}/> : (event.type.startsWith("model") || event.type.startsWith("routing")) ? <Sparkles size={15}/> : <Activity size={15}/>}</span>
      <div><strong>{event.message}</strong><small>{event.stageId || "Thread"} · {date(event.time)}{event.data?.durationMs != null && " · " + event.data.durationMs + " ms"}{event.data?.provider && " · " + event.data.provider}{event.data?.model && " · " + event.data.model}</small></div></div>
    {event.data?.note && <p>{event.data.note}</p>}
    {event.data?.target && <p><code>{event.data.target}</code>{event.data.error && " · " + event.data.error}</p>}
    {event.type === "input.answering" && <p>{event.data.question}</p>}
    {event.type === "direction.sent" && <p>{event.data.text}</p>}
    {event.type === "input.answered" && <p>{event.data.answer}{event.data.why && " · " + event.data.why}</p>}
    {event.type === "input.escalated" && <p>{{ declined: "The answering worker declined.", flagged: "The answering worker was not sure." }[event.data.cause] ?? "The answering worker failed."}{event.data.failure && " " + event.data.failure}</p>}
    {event.type === "hook.dispatched" && <p><a href={href(event.data.childId)}>Open triggered run</a></p>}
    {event.type === "hook.dispatch_failed" && <p>{event.data.reason}</p>}
    {event.type === "routing.finished" && event.data?.ok && <p>{event.data.selected === null ? "No matching condition" :
      event.data.condition || "Matched option " + (event.data.selected + 1)}{event.data.simulated && " · Demo"}</p>}
    {event.type === "behavior.finished" && <BehaviorRow event={event} data={data}/>}
    {event.data?.exitCode != null && event.type !== "behavior.finished" && <details><summary>Exit code {event.data.exitCode}</summary><pre>{[event.data.command, event.data.stdout, event.data.stderr].filter(Boolean).join("\n\n")}</pre></details>}
    </li>)}</ol>
  </div>;
}

function Message({ worker, name, time, children }) {
  return <article className="message">
    {worker ? <WorkerIcon id={worker}/> : <span className="user-avatar">Y</span>}
    <div className="message-body"><div className="message-label"><strong>{name}</strong>{time && <small>{date(time)}</small>}</div>{children}</div>
  </article>;
}

function ReviewFeedback({ thread }) {
  const isCurrent = event => !event.data?.reviewId || event.data.reviewId === thread.review?.id;
  const feedback = thread.events.findLast(event => event.type === "review.changes_requested" && isCurrent(event));
  if (!feedback) return null;
  const result = thread.events.findLast(event => /^review\.(revised|failed)$/.test(event.type) && isCurrent(event));
  const failed = result?.type === "review.failed" && result.id > feedback.id;
  const title = thread.review?.pending ? "Changes requested" : failed ? "Revision failed" : result?.id > feedback.id ? "Draft revised" : "Changes requested";
  return <div className="ar-review-feedback" role={failed ? "alert" : "status"}>
    <strong>{title}</strong>
    {feedback.data?.note && <p>{feedback.data.note}</p>}
    {thread.review?.pending && <small>The worker is preparing the next revision.</small>}
    {failed && result.message && <small>{result.message}</small>}
  </div>;
}

function AnsweredInputs({ answers = [], workerName }) {
  return answers.map((answer) => <div className={"answered-input" + (answer.flag ? " flagged" : "")} key={answer.time + answer.stageId}>
    <strong><MessageSquare size={14} aria-hidden="true"/> {workerName(answer.worker)} asked</strong>
    <RichText>{answer.question}</RichText>
    <strong>Answer</strong>
    <RichText>{answer.answer}</RichText>
    {answer.why && <><strong>Why</strong><RichText>{answer.why}</RichText></>}
    <small>{answer.answeredBy === "operator" ? "Answered by you" : "Answered by " + workerName(answer.answeredBy) + " · " + answer.confidence + " confidence"}
      {answer.flag && <span className="answered-flag"><CircleAlert size={13} aria-hidden="true"/> Flagged for you to check</span>}</small>
  </div>);
}

// Answers and operator messages at one place in the conversation, oldest first.
const noteHints = {
  workers: "The next workers read this note, also when you approve.",
  stage: "Approve keeps this note with this stage, because its workspace is private.",
  none: "This is the last step, so Approve keeps this note with your decision.",
};

function RunAgain({ messages = 0, busy, onRun }) {
  const [send, setSend] = useState(true);
  return <>
    {messages > 0 && <label className="check-row"><input type="checkbox" checked={send} onChange={(event) => setSend(event.target.checked)}/>
      Send my {messages === 1 ? "message" : messages + " messages and notes"} from this run to the new one</label>}
    <button className="primary" disabled={busy} onClick={() => onRun(send)}>Run again</button>
  </>;
}

function DirectionStatus({ direction, thread }) {
  return direction && <>
    {direction.earlierRun && <small>From an earlier run of this request.</small>}
    {!direction.received && !(direction.gateId && direction.stages) && <small>{running(thread) ? "The next worker reads this message." : thread.status === "completed" ? "The run ended before a worker read this message." : "No worker has read this message yet."}</small>}
    {direction.received && direction.gateId && <small>A worker received this note.</small>}
    {direction.stages && <small>Only this stage reads the message, because its workspace is private.</small>}
  </>;
}

function StageNotes({ notes = [], thread, workerName }) {
  return notes.map(({ answer, direction }) => answer
    ? <AnsweredInputs key={answer.time + answer.stageId} answers={[answer]} workerName={workerName}/>
    : <Message key={direction.id} name="You" time={direction.time}><div className="user-text">{direction.text}</div>
      <DirectionStatus direction={direction} thread={thread}/>
    </Message>);
}

function ReplyForm({ label, placeholder, busy, message, setMessage, send }) {
  function submit(event) {
    event.preventDefault();
    if (message.trim() && !busy) send();
  }
  return <form className="reply" onSubmit={submit}>
    <textarea rows={2} aria-label={label} placeholder={placeholder} maxLength={12000}
      value={message} onChange={(event) => setMessage(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit(event); }}/>
    <button className="send" aria-label={"Send " + label.toLowerCase()} disabled={!message.trim() || busy}><ArrowUp size={20}/></button>
  </form>;
}

function InputRequest({ input, worker, workerName, busy, respond }) {
  const [response, setResponse] = useState("");
  const [files, setFiles] = useState([]);
  const [fileError, setFileError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (submitting || busy || (!response.trim() && !files.length)) return;
    setSubmitting(true);
    setFileError("");
    try {
      const attachments = await readAttachments(files);
      await respond({ id: input.id, response: response.trim(), attachments: attachments.map(({ name, text }) => ({ name, text })) });
    } catch (error) {
      setFileError(error.message);
    } finally {
      setSubmitting(false);
    }
  }
  function choose(event) {
    const selected = [...event.target.files];
    try {
      validateAttachmentSelection(selected);
      setFileError("");
      setFiles(selected);
    } catch (error) {
      setFiles([]);
      event.target.value = "";
      setFileError(error.message);
    }
  }
  return <form className="gate-box input-request" onSubmit={submit}>
    <span className="eyebrow"><MessageSquare size={14}/> {worker} needs input</span>
    <RichText>{input.question}</RichText>
    <RichText>{input.reason}</RichText>
    {input.suggestion && <div className="answered-input flagged">
      <strong>{workerName(input.suggestion.answeredBy)} was not sure and suggests:</strong>
      <RichText>{input.suggestion.answer}</RichText>
      {input.suggestion.why && <p className="answered-why">Why: {input.suggestion.why}</p>}
      <small>{input.suggestion.confidence} confidence</small>
      <button type="button" className="secondary" disabled={busy || submitting} onClick={() => setResponse(input.suggestion.answer)}>Use this answer</button>
    </div>}
    <label>Response<textarea value={response} onChange={(event) => setResponse(event.target.value)} maxLength={4000} rows={3}/></label>
    <label>Attach files<input type="file" multiple accept={attachmentAccept} onChange={choose} disabled={busy || submitting}/></label>
    {fileError && <p className="error" role="alert">{fileError}</p>}
    <div className="gate-actions"><button className="primary" disabled={busy || submitting || (!response.trim() && !files.length)}>Send and resume</button></div>
  </form>;
}

function ThreadDetail({ thread, factory, busy, act, open }) {
  const [tab, setTab] = useState("Conversation");
  const [inspect, setInspect] = useState(!thread.conversational);
  const [message, setMessage] = useState("");
  const [note, setNote] = useState("");
  const [jump, setJump] = useState(false);
  const gate = useRef(null);
  const blueprint = thread.blueprint || factory.blueprints.find((item) => item.id === thread.blueprintId);
  const path = threadPath(thread.id);
  const review = thread.review;
  const workerName = (id) => factory.workers.find((item) => item.id === id)?.name || id;
  const stage = blueprint?.stages.find((item) => item.id === thread.stageId);
  const rework = reworkOf(thread.outputs, blueprint?.stages);
  const notes = notesByOutput(thread);
  const questions = questionsIn(thread.outputs);
  useEffect(() => {
    if (jump && gate.current) {
      gate.current.focus({ preventScroll: true });
      gate.current.scrollIntoView({ block: "center" });
      setJump(false);
    }
  }, [jump, tab, thread.gate]);
  async function reply() {
    if (await act(path + "/messages", { message })) setMessage("");
  }
  async function decide(decision) {
    if (await act(path + "/gate", { gateId: thread.gate.id, instance: thread.gate.instance, decision, note })) setNote("");
  }
  async function requestChanges() {
    if (!review?.canRequestChanges || !note.trim()) return;
    if (await act(path + "/review", { id: review.id, revision: review.revision, note: note.trim() })) setNote("");
  }
  return <div className="detail">
    <a href={thread.conversational ? chatHref(thread.blueprintId) : "#/threads"} className="back"><ArrowLeft size={15}/> {thread.conversational ? "Worker Chat" : "All threads"}</a>
    <div className="page-heading"><div><div className="detail-meta"><Status status={thread.status}/><span>{blueprint?.name}</span></div><h1>{thread.title}</h1></div>
      <div className="detail-actions">
        {thread.gate && <button className="primary review-jump" onClick={() => { setTab("Conversation"); setJump(true); }}><Diamond size={15}/> Review</button>}
        {thread.retryStageId && <button className="primary" disabled={busy} onClick={() => open("retry-stage", thread.retryStageId)}>Retry stage</button>}
        {thread.canRunAgain && <button className="secondary" disabled={busy} onClick={() => open("run-again")}>Run again</button>}
        {(running(thread) || thread.gate || thread.inputRequest) && <button className="secondary" disabled={busy} onClick={() => open("cancel")}>Cancel</button>}
        <button className="secondary" aria-pressed={inspect} aria-label="Toggle run inspector" onClick={() => setInspect(!inspect)}><Columns2 size={17}/></button></div>
    </div>
    <div className={"detail-grid " + (inspect ? "" : "wide")}>
      <section className="panel conversation">
        <div className="section-heading"><div className="tabs">{["Conversation", "Trace"].map((label) =>
          <button key={label} aria-pressed={tab === label} onClick={() => setTab(label)}>{label}{label === "Trace" && <small>{thread.events.length}</small>}</button>)}</div>
          {!thread.conversational && <StageRail blueprint={blueprint} thread={thread}/>}
        </div>
        {tab === "Trace" ? <Trace events={thread.events} data={thread.data}/> : <div className="messages">
          <Message name="You" time={thread.createdAt}><div className="user-text">{thread.prompt}</div>
            {thread.intake?.kind === "jira" && <p><a href={thread.intake.url} target="_blank" rel="noreferrer">Open Jira issue {thread.intake.key}<ArrowUpRight size={13}/></a></p>}
            {thread.attachments?.length > 0 && <div className="attachment-chips">{thread.attachments.map(({ name }) => <span key={name}><Paperclip size={13}/>{name}</span>)}</div>}
          </Message>
          {thread.outputs.map((output, index) => <React.Fragment key={index}>
            {thread.messages?.[index - 1] && <Message name="You" time={thread.messages[index - 1].time}><div className="user-text">{thread.messages[index - 1].text}</div></Message>}
            <StageNotes notes={notes.get(index)} thread={thread} workerName={workerName}/>
            <Message worker={output.worker} name={workerName(output.worker)}><RichText>{typedMarkdown(output.text, questions)}</RichText></Message>
            {output.decisions?.map((decision) => <div className="decision-record" key={decision.gateId}><Diamond size={14}/><span>{decision.approved ? "Approved" : blueprint?.stages.find(({ id }) => id === output.stageId)?.rejectTo ? "Returned for rework" : "Rejected"}{decision.response && " · " + decision.response}
              <DirectionStatus thread={thread} direction={thread.directions?.find(({ gateId, turn }) => gateId === decision.gateId && turn === index + 1)}/></span></div>)}
          </React.Fragment>)}
          {thread.conversational && thread.messages?.length > 0 && thread.messages.length >= thread.outputs.length &&
            <Message name="You" time={thread.messages.at(-1).time}><div className="user-text">{thread.messages.at(-1).text}</div></Message>}
          {thread.hookParent && <p className="hook-parent"><a href={href(thread.hookParent.id)}>Open parent run</a></p>}
          {thread.hookWait && <div className="working hook-waiting" role="status"><span className="live-dot"/><div>
            <strong>Waiting for required hooks</strong>
            {thread.hookWait.children.map(({ id, name }) => <a key={id} href={href(id)}>{name}</a>)}
          </div></div>}
          <StageNotes notes={notes.get(-1)} thread={thread} workerName={workerName}/>
          {running(thread) && !thread.hookWait && <div className="working" role="status"><span className="live-dot"/>{thread.status === "queued" ? "Queued for a worker" : stage ? workerName(stage.worker) + " is working…" : "Exporting patch…"}
            {rework && <span>Reworking from your feedback. “{rework.name}” opens again when the new version is ready.</span>}</div>}
          <ReviewFeedback thread={thread}/>
          {thread.status === "failed" && <div className="error" role="alert"><CircleAlert size={17}/>{thread.events.at(-1)?.message}</div>}
          {thread.inputRequest && <InputRequest key={thread.inputRequest.id} input={thread.inputRequest}
            worker={workerName(thread.inputRequest.worker)} workerName={workerName} busy={busy} respond={(body) => act(path + "/input", body)}/>}
          {thread.failedAttempts?.some(({ hasWorkspace }) => hasWorkspace) && <details className="failed-attempts">
            <summary>Failed attempt patches</summary>
            {thread.failedAttempts.filter(({ hasWorkspace }) => hasWorkspace).map((attempt, index) => <div key={attempt.id}>
              <a href={failedPatchUrl(thread.id, attempt.id)} download>Attempt {index + 1} · {blueprint?.stages.find(({ id }) => id === attempt.stageId)?.name ?? attempt.stageId}</a>
              {attempt.branches?.map(({ stageId }) => <a key={stageId} href={failedPatchUrl(thread.id, attempt.id, stageId)} download>
                {blueprint?.stages.find(({ id }) => id === stageId)?.name ?? stageId} branch patch
              </a>)}
            </div>)}
          </details>}
          {thread.workspacePins?.length > 0 && <details className="workspace-pins"><summary>Workspaces</summary>
            {thread.workspacePins.map((pin) => <p key={pin.id + pin.pin}>
              <strong>{pin.id}</strong> pin {pin.pin} · {pin.files.length} files · <code>{pin.version.slice(0, 19)}</code>
              {thread.writebackResults?.[pin.id] && <span className={"badge " + thread.writebackResults[pin.id].status}> {thread.writebackResults[pin.id].status}</span>}
            </p>)}
          </details>}
          {thread.gate && <section className="gate-box" ref={gate} tabIndex={-1} aria-label="Approval required">
            <span className="eyebrow"><Diamond size={14}/> APPROVAL REQUIRED</span><h2>{thread.gate.prompt}</h2>
            <div className="ar-draft-action">
              <button className="secondary" onClick={() => open("review", review?.id)}><Files size={16}/> {review?.canEdit ? "Review and edit" : "Review draft"}</button>
              {review && <small className="ar-revision-label">Latest revision · v{review.revision}</small>}
            </div>
            {Object.entries(thread.pendingWriteback ?? {}).filter(([, pending]) => pending.stageId === thread.stageId)
              .map(([id]) => <WritebackChanges key={id} path={path} id={id}/>)}
            <label><span className="sr-only">Approval note</span><textarea placeholder={stage?.rejectTo ? "Explain what needs to change before returning this work" : "Add a decision note (optional)"} value={note} onChange={(event) => setNote(event.target.value)} maxLength={4000} rows={2}/></label>
            <small>{noteHints[thread.noteReaders]}{review?.canRequestChanges && " To have this worker revise the draft, choose Request changes."}</small>
            <div className="gate-actions">
              <button className="secondary" disabled={busy || review?.pending || (stage?.rejectTo && !note.trim())}
                onClick={() => decide("reject")}>{stage?.rejectTo ? "Return for rework" : "Reject"}</button>
              {review?.canRequestChanges && <button className="secondary" disabled={busy || !note.trim()} onClick={requestChanges}>Request changes</button>}
              <button className="primary" disabled={busy || review?.pending} onClick={() => decide("approve")}><Check size={16}/> Approve</button>
            </div>
          </section>}
        </div>}
        {(thread.canSteer || (thread.conversational && thread.status === "completed")) && tab === "Conversation" &&
          <ReplyForm label={thread.canSteer ? "Message to this run" : "Follow-up message"} busy={busy} message={message} setMessage={setMessage} send={reply}
            placeholder={thread.canSteer ? "Change the direction of this run…" : "Message " + workerName(thread.blueprintId) + "…"}/>}
      </section>
      {inspect && <Inspector factory={factory} thread={thread} blueprint={blueprint} open={open}/>}
    </div>
  </div>;
}

function BlueprintPage({ factory, threads, start }) {
  const workflows = factory.blueprints.filter(({ conversational }) => !conversational);
  const [selected, select] = useState(workflows[0]?.id);
  const blueprint = workflows.find(({ id }) => id === selected) || workflows[0];
  return <><div className="page-heading"><div><h1>Blueprint</h1><p>Inspect the workflow and see where each thread is running.</p></div>
    {blueprint && <label className="picker"><Workflow size={16}/><select aria-label="View blueprint" value={blueprint.id} onChange={(event) => select(event.target.value)}>{workflows.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><ChevronDown size={13}/></label>}</div>
    {blueprint ? <BlueprintView key={blueprint.id} blueprint={blueprint} threads={threads} workers={factory.workers} hostTimeoutMinutes={factory.workerTimeoutMinutes} start={start} editable={factory.editable}/> :
      <p>Add a workflow in <a href="#/factory">Factory Studio</a> to see its blueprint here.</p>}
  </>;
}

function Palette({ threads, factory, start, close }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const go = (hash) => { location.hash = hash; close(); };
  const commands = [
    { id: "new", label: "New thread", icon: <Plus size={18}/>, run: () => start() },
    ...pages.map(([id, label, Icon]) => ({ id, label: "Go to " + label, icon: <Icon size={18}/>, run: () => go("#/" + id) })),
    ...factory.blueprints.filter((item) => item.conversational).map((item) => ({
      id: "worker-" + item.id, label: "Ask " + item.name, icon: <WorkerIcon id={item.id} size={15}/>, run: () => start(item.id),
    })),
    ...threads.filter((item) => item.title.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8).map((item) => ({
      id: item.id, label: item.title, icon: <Layers3 size={18}/>, status: item.status, run: () => go(href(item.id, item.conversational)),
    })),
  ].filter(({ label }) => label.toLowerCase().includes(query.trim().toLowerCase()));
  const current = Math.min(active, Math.max(0, commands.length - 1));
  function keyboard(event) {
    if (event.key === "Enter" && commands[current]) { event.preventDefault(); commands[current].run(); }
    if (!["ArrowDown", "ArrowUp"].includes(event.key) || !commands.length) return;
    event.preventDefault();
    const next = (current + (event.key === "ArrowDown" ? 1 : -1) + commands.length) % commands.length;
    setActive(next);
    document.getElementById("command-" + commands[next].id)?.scrollIntoView({ block: "nearest" });
  }
  return <div className="palette">
    <label className="search"><Search size={20}/><input type="search" autoFocus role="combobox" aria-autocomplete="list"
      aria-expanded={Boolean(commands.length)} aria-controls="command-results"
      aria-activedescendant={commands[current] ? "command-" + commands[current].id : undefined}
      aria-label="Search commands and threads" placeholder="Find a thread, worker, or action…" value={query}
      onChange={(event) => { setQuery(event.target.value); setActive(0); }} onKeyDown={keyboard}/></label>
    <div className="palette-items" id="command-results" role="listbox" aria-label="Search results">
      {commands.map((item, index) => <button key={item.id} type="button" role="option" id={"command-" + item.id}
        aria-selected={index === current} tabIndex={-1} onClick={item.run} onPointerMove={() => setActive(index)}>
        {item.icon}<span>{item.label}</span>{item.status && <Status status={item.status}/>}
      </button>)}
    </div>
    {!commands.length && <p className="palette-empty" role="status">No matching commands or threads.</p>}
    <div className="palette-footer"><span><kbd>↑</kbd> <kbd>↓</kbd> Navigate</span><span><kbd>↵</kbd> Open</span><span><kbd>Esc</kbd> Close</span></div>
  </div>;
}

function App() {
  const [route, setRoute] = useState(location.hash);
  const [factoryId, setFactoryId] = useState(localStorage.blackarcFactory || "default");
  const [light, setLight] = useState(document.documentElement.dataset.theme === "light");
  const [brand, setBrand] = useState(document.documentElement.dataset.brand);
  const [snapshot, setSnapshot] = useState(null);
  const [locked, setLocked] = useState(false);
  const [modal, setModal] = useState(null);
  const [reviewDirty, setReviewDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [failure, setFailure] = useState("");
  const [revision, refresh] = useState(0);
  const [routePath, routeQuery] = route.split("?");
  const [, routePage, id] = routePath.split("/");
  const params = new URLSearchParams(routeQuery);
  const view = params.get("view");
  const page = pages.find(([key]) => key === routePage) || pages[0];
  const path = ["threads", "chat"].includes(page[0]) && id && /^[\w-]+$/.test(id) ? threadPath(id) : null;
  const start = (blueprintId, prompt, projectId) => { setError(""); setModal({ type: "new", blueprintId, prompt, projectId }); };
  function activate(id) {
    localStorage.blackarcFactory = id;
    setFactoryId(id);
    setModal(null);
    if (path) location.hash = "#/inbox";
  }
  const scope = (endpoint, id = factoryId) => endpoint + "?factory=" + encodeURIComponent(id);
  const close = () => { setModal(null); setError(""); setReviewDirty(false); };
  const closeDialog = () => {
    if (modal?.type === "review" && reviewDirty && !window.confirm("Discard unsaved review edits?")) return;
    close();
  };
  const lock = () => { close(); setSnapshot(null); setLocked(true); };
  function changeBrand(value) {
    document.documentElement.dataset.brand = localStorage.processRigBrand = value;
    setBrand(value);
  }
  function toggleMode() {
    document.documentElement.dataset.theme = localStorage.theme = light ? "dark" : "light";
    setLight(!light);
  }
  useEffect(() => {
    const navigate = () => { setRoute(location.hash); setModal(null); setError(""); setFailure(""); };
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  useEffect(() => {
    function hotkey(event) {
      if (locked || !snapshot || (modal?.type === "review" && reviewDirty)) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setModal({ type: "search" });
      } else if (event.key.toLowerCase() === "n" && !event.metaKey && !event.ctrlKey && !event.altKey &&
        !event.target.closest?.("input,textarea,select,button,a,[contenteditable]") && !modal) start();
    }
    window.addEventListener("keydown", hotkey);
    return () => window.removeEventListener("keydown", hotkey);
  }, [locked, Boolean(snapshot), modal, reviewDirty]);
  useEffect(() => {
    if (locked) return;
    let stale = false, delay, pending = false, again = false;
    async function update() {
      if (stale) return;
      if (pending) { again = true; return; }
      pending = true;
      try {
        const [registry, thread] = await Promise.all([request("/factories"), path ? request(path) : null]);
        const selected = thread?.factoryId || (registry.factories.some((item) => item.id === factoryId && !item.unavailable) ? factoryId : "default");
        const [factory, list] = await Promise.all([request(scope("/factory", selected)), request(scope("/threads", selected))]);
        if (!stale) {
          if (selected !== factoryId) { localStorage.blackarcFactory = selected; setFactoryId(selected); }
          setSnapshot({ factory, factories: registry.factories, threads: list.threads, path, thread });
          setFailure("");
        }
      } catch (failure) {
        if (!stale) {
          if (failure.status === 401) lock();
          else setFailure(failure.message);
        }
      } finally {
        pending = false;
        if (again && !stale) { again = false; update(); }
      }
    }
    const events = new EventSource("/api/v1/events");
    const queue = () => { clearTimeout(delay); delay = setTimeout(update, 90); };
    events.addEventListener("ready", queue);
    events.addEventListener("change", queue);
    const backup = setInterval(update, 15000);
    update();
    return () => { stale = true; clearTimeout(delay); clearInterval(backup); events.close(); };
  }, [path, locked, revision, factoryId]);

  async function act(endpoint, body, method) {
    setBusy(true);
    setError("");
    try {
      const result = await request(endpoint === "/threads" ? scope(endpoint) : endpoint, body, method);
      if (method === "DELETE") lock();
      else if (endpoint === "/session") setLocked(false);
      else if (endpoint === "/threads" || endpoint.endsWith("/run-again")) location.hash = href(result.id, result.conversational);
      else if (path && result.id) setSnapshot((prior) => prior?.path === path ? { ...prior, thread: result } : prior);
      setModal(null);
      refresh((value) => value + 1);
      return true;
    } catch (failure) {
      if (failure.status === 401 && !locked) lock();
      else if (failure.status === 409 && path) refresh((value) => value + 1);
      setError(failure.message);
      return false;
    } finally { setBusy(false); }
  }
  const create = (body) => act("/threads", body);
  const { factory, factories = [], threads = [], thread } = snapshot || {};
  const runs = threads.filter((item) => !item.conversational);
  const conversations = threads.filter((item) => item.conversational);
  const isNewChat = Boolean(factory?.blueprints.find((blueprint) => blueprint.id === modal?.blueprintId)?.conversational);
  const composerBlueprints = factory?.blueprints.filter((blueprint) => isNewChat ? blueprint.id === modal.blueprintId : !blueprint.conversational);
  const activePage = page[0];
  const Theme = light ? Moon : Sun;
  const errorBanner = error && <p className="error" role="alert"><CircleAlert size={16}/>{error}</p>;
  if (locked) return <main className="login panel"><Mark/><h1>Sign in to ProcessRig</h1>
    <form onSubmit={(event) => { event.preventDefault(); act("/session", { token: new FormData(event.currentTarget).get("token") }); }}>
      <label>Access token<input type="password" name="token" required autoFocus/></label>
      {errorBanner}<button className="primary" disabled={busy}><LockKeyhole size={16}/> Sign in</button>
    </form></main>;
  return <div className="shell">
    <a className="skip-link" href="#workspace-content" onClick={(event) => {
      event.preventDefault();
      document.getElementById("workspace-content")?.focus();
    }}>Skip to workspace</a>
    <aside className="rail">
      <a className="brand" aria-label="ProcessRig overview" href="#/inbox"><Mark/><span><strong>ProcessRig</strong><small>BY BLACKARC</small></span></a>
      <div className="rail-actions"><button className="rail-create" aria-label="New thread" disabled={!factory} onClick={() => start()}><Plus size={18}/> <span>New thread</span><kbd>N</kbd></button>
        <button className="rail-search" aria-label="Quick search" disabled={!factory} onClick={() => setModal({ type: "search" })}><Search size={17}/><span>Quick search</span><kbd>{platformKey} K</kbd></button></div>
      <div className="rail-label">Workspace</div>
      <nav aria-label="Workspace">{pages.map(([key, label, Icon]) => <a href={"#/" + key} aria-current={activePage === key ? "page" : undefined} aria-label={label} key={key}><Icon size={19}/><span>{label}</span>{key === "threads" && runs.some(attention) && <b>{runs.filter(attention).length}</b>}</a>)}</nav>
      {runs.length > 0 && <div className="rail-recent"><div className="rail-label">Recent threads</div>
        {runs.slice(0, 4).map((item) => <a key={item.id} href={href(item.id)} aria-current={thread?.id === item.id ? "page" : undefined} title={item.title}>
          <span className={"rail-thread-dot " + item.status}/><span>{item.title}</span>
        </a>)}
      </div>}
      <div className="rail-footer"><span className="instance-icon"><Terminal size={17}/></span><span><strong>Self-hosted</strong><small>OFS {factory?.version || "workspace"}</small></span></div>
    </aside>
    <div className="workspace">
      <header className="topbar"><div className="breadcrumb">
        <a href="#/inbox" className="mobile-brand" aria-label="ProcessRig overview"><Mark/></a>
        <span className="breadcrumb-base"><Box size={16}/> Workspace</span><ChevronRight size={13}/><strong>{page[1]}</strong>
      </div>
        <div className="top-actions">
          {factories.length > 1 && <label className="picker factory-switch"><Box size={15}/><select aria-label="Active factory" value={factoryId} onChange={(event) => activate(event.target.value)}>
            {factories.map((entry) => <option key={entry.id} value={entry.id} disabled={Boolean(entry.unavailable)}>{entry.name}{entry.unavailable ? " (unavailable)" : ""}</option>)}
          </select><ChevronDown size={12}/></label>}
          <span className="runtime"><i className={failure ? "bad-dot" : "live-dot"}/>{failure ? "Connection issue" : factory?.mode === "demo" ? "Demo mode" : factory ? "Model configured" : "Connecting"}</span>
          <button className="icon-button mobile-search" aria-label="Quick search" disabled={!factory} onClick={() => setModal({ type: "search" })}><Search size={19}/></button>
          <button className="icon-button" aria-label={light ? "Use dark mode" : "Use light mode"} title={light ? "Use dark mode" : "Use light mode"} onClick={toggleMode}><Theme size={18}/></button>
          {factory?.authEnabled && <button className="icon-button" disabled={busy} aria-label="Sign out" onClick={() => act("/session", undefined, "DELETE")}><LogOut size={18}/></button>}
        </div>
      </header>
      <main className="content" id="workspace-content" tabIndex={-1}>
        {failure && <div className="error" role="alert"><CircleAlert size={17}/>{failure}<button className="secondary" onClick={() => refresh((value) => value + 1)}>Retry</button></div>}
        {!modal && errorBanner}
        {!factory || factory.id !== factoryId || snapshot.path !== path ? (!failure && <p className="loading" role="status">Loading workspace…</p>) : thread ?
          <ThreadDetail key={thread.id} thread={thread} factory={factory} act={act} busy={busy} open={(type, asset) => { setError(""); setModal({ type, asset }); }}/> :
          activePage === "factory" ? <Factory factory={factory} view={view} file={params.get("file")} stage={params.get("stage")} activate={activate}
            hook={params.has("hookStage") ? { event: params.get("hookEvent"),
              filter: { stage: params.get("hookStage"), blueprint: params.get("hookBlueprint") } } : null}
            refresh={() => refresh((value) => value + 1)}/> :
          activePage === "evaluation" ? <EvaluationPage factory={factory} threads={threads} view={view}/> :
          activePage === "governance" ? <GovernancePage factory={factory} view={view}/> :
          activePage === "settings" ? <SettingsPage view={view} refresh={() => refresh((value) => value + 1)} brand={brand} changeBrand={changeBrand}/> :
          activePage === "chat" ? <WorkerChat key={factory.id} factory={factory} threads={conversations} create={create} busy={busy} view={view}/> :
          activePage === "blueprint" ? <BlueprintPage key={factory.id} factory={factory} threads={runs} start={start}/> :
          activePage === "projects" ? <Projects factory={factory} runs={runs} start={start} refresh={() => refresh((value) => value + 1)}/> :
          activePage === "metrics" ? <Metrics key={factory.id} factory={factory} runs={runs} Rows={ThreadRows}/> :
          activePage === "workers" ? <Workers factory={factory}/> :
          activePage === "improvements" ? <Improvements factory={factory} runs={runs} start={start}/> :
          activePage === "threads" ? <Threads factory={factory} threads={runs} start={start} view={view} project={params.get("project")}/> :
          <Overview key={factory.id} factory={factory} threads={runs} create={create} busy={busy}/>}
      </main>
    </div>
    {modal && factory && <Dialog key={modal.type + (modal.asset || "")} kind={modal.type} title={{ new: isNewChat ? "New conversation" : "New thread", search: "Quick search", spec: "OpenSpec change", patch: "Git patch", review: "Draft review", deliverable: "Deliverable preview", cancel: "Cancel thread", delivery: "Publish draft pull request", "retry-stage": "Retry stage", "run-again": "Run again" }[modal.type]} onClose={closeDialog}>
      {modal.type === "new" && (composerBlueprints.length ?
        <Composer factory={factory} blueprints={composerBlueprints} initial={{ blueprintId: modal.blueprintId, prompt: modal.prompt, projectId: modal.projectId, focus: true }} create={create} busy={busy}/> :
        <p>Add a workflow in <a href="#/factory">Factory Studio</a> to start a run.</p>)}
      {modal.type === "search" && <Palette factory={factory} threads={threads} start={start} close={close}/>}
      {modal.type === "spec" && <Artifact endpoint={path + "/spec"}/>}
      {modal.type === "patch" && <Artifact endpoint={patchUrl(thread.id)} patch/>}
      {modal.type === "review" && <ArtifactReview endpoint={path + "/review"} reviewId={modal.asset} summary={thread?.review}
        onUpdated={() => refresh((value) => value + 1)} onDirtyChange={setReviewDirty} renderMarkdown={(text) => <RichText>{text}</RichText>}/>}
      {modal.type === "deliverable" && thread && <DeliverablePreview endpoint={deliverableUrl(thread.id, modal.asset)} path={deliverableName(modal.asset)}
        renderMarkdown={(text) => <RichText>{text}</RichText>}/>}
      {modal.type === "cancel" && <><p>Stop this run? Its conversation and activity will remain available.</p><button className="danger" disabled={busy} onClick={() => act(path + "/cancel", {})}>Cancel thread</button></>}
      {modal.type === "run-again" && <><p>Start a new run of the same request with the factory as it is now. This run stays available. Check any external actions that already ran.</p>
        <RunAgain messages={thread?.earlierMessages} busy={busy} onRun={(messages) => act(path + "/run-again", { messages })}/></>}
      {modal.type === "retry-stage" && <><p>Restart the stage from its workspace checkpoint. The failed attempt stays available. Check any external actions that already ran before retrying.</p>
        <button className="primary" disabled={busy} onClick={() => act(path + "/retry-stage", { attemptId: modal.asset })}>Retry stage</button></>}
      {modal.type === "delivery" && <><p>Publish the completed patch as a draft pull request to <strong>{thread.artifact.delivery.repo}</strong>.</p>
        {thread.artifact.delivery.error && <p className="error">{thread.artifact.delivery.error}</p>}
        <button className="primary" disabled={busy} onClick={() => act(path + "/delivery", {})}><GitBranch size={16}/> Publish draft</button></>}
      {errorBanner}
    </Dialog>}
  </div>;
}
document.documentElement.dataset.brand = localStorage.processRigBrand === "processrig" ? "processrig" : "blackarc";
document.documentElement.dataset.theme = localStorage.theme === "dark" ? "dark" : "light";
createRoot(document.getElementById("root")).render(<App/>);
