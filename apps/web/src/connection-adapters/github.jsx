import React, { useState } from "react";
import { Check, GitBranch, Github, RefreshCw } from "lucide-react";
import ConnectionCredential from "../ConnectionCredential";

function DestinationSettings({ github, busy, onSave }) {
  const [editing, edit] = useState(false);
  const destinations = new Map(github.destinations.map((item) => [item.projectId, item]));
  return <div className="integration-destinations">
    <div className="pc-row">
      <span className="pc-connection-mark"><GitBranch size={17} aria-hidden="true"/></span>
      <div className="pc-label"><strong>Pull request destinations</strong><small>{github.configured ? "Delivery enabled" : "A key and repository mapping enable delivery"}</small></div>
      {github.projects.length > 0 && <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy || editing} onClick={() => edit(true)}>Edit destinations</button>
        {github.managedMappings && <button type="button" className="secondary" disabled={busy || editing}
          onClick={() => onSave({ destinations: null }, "Environment destinations restored.")}>
          <RefreshCw size={14}/>Use environment
        </button>}
      </div>}
    </div>
    {editing ? <form className="pc-form integration-mappings" onSubmit={async (event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const mappings = Object.fromEntries(github.projects.flatMap(({ id }) => {
        const repo = String(values.get(`repo-${id}`) ?? "").trim();
        const base = String(values.get(`base-${id}`) ?? "").trim() || "main";
        return repo ? [[id, { repo, base }]] : [];
      }));
      if (await onSave({ destinations: mappings }, "GitHub destinations saved.")) edit(false);
    }}>
      {github.projects.map(({ id, name }) => <fieldset className="integration-mapping" key={id}>
        <legend>{name}{name !== id && <code>{id}</code>}</legend>
        <label>GitHub repository<input name={`repo-${id}`} defaultValue={destinations.get(id)?.repo} placeholder="owner/repository"
          maxLength={140} spellCheck={false} disabled={busy}/></label>
        <label>Base branch<input name={`base-${id}`} defaultValue={destinations.get(id)?.base} placeholder="main"
          maxLength={128} spellCheck={false} disabled={busy}/></label>
      </fieldset>)}
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit(false)}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}><Check size={15}/>{busy ? "Saving…" : "Save destinations"}</button>
      </div>
    </form> : github.destinations.length ? <ul className="integration-mapping-list">
      {github.destinations.map(({ projectId, repo, base }) => <li key={projectId}><strong>{projectId}</strong><code>{repo}</code><small>{base}</small></li>)}
    </ul> : <p className="pc-message">{github.projects.length ? "No GitHub destinations configured." : <>Register repositories in <code>BSF_PROJECTS</code> to map their pull request destinations.</>}</p>}
  </div>;
}

export default function GithubSettings({ data, busy, save }) {
  return <section className="pc-panel" aria-label="GitHub settings">
    <div className="pc-header"><span className="pc-mark"><Github size={19} aria-hidden="true"/></span><div>
      <h2>GitHub</h2><p>Set the token and project destinations used to publish draft pull requests.</p>
    </div></div>
    <ConnectionCredential status={data} secretName="GitHub access token" field="token" busy={busy}
      onSave={(body) => save(body, "PUT", "GitHub access token saved.")}
      onRemove={() => save({ token: null }, "PUT", "Stored GitHub token removed.")}/>
    <DestinationSettings github={data} busy={busy}
      onSave={(body, message) => save(body, "PUT", message)}/>
  </section>;
}
