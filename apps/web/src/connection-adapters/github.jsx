import React, { useState } from "react";
import { Check, GitBranch, Github, Plus, RefreshCw } from "lucide-react";
import ConnectionCredential from "../ConnectionCredential";
import RepositoryForm from "../RepositoryForm";

export const connection = {
  name: "GitHub", Icon: Github,
  description: "Set the access token and repository destinations for draft pull requests.",
};

function DestinationSettings({ github, busy, onSave, reload }) {
  const [editing, edit] = useState(false);
  const [addingRepository, setAddingRepository] = useState(false);
  const [addedRepository, setAddedRepository] = useState(null);
  const projects = [...github.projects];
  if (addedRepository && !projects.some(({ id }) => id === addedRepository.id)) projects.push(addedRepository);
  const destinations = new Map(github.destinations.map((item) => [item.projectId, item]));
  return <div className="integration-destinations">
    <div className="pc-row">
      <span className="pc-connection-mark"><GitBranch size={17} aria-hidden="true"/></span>
      <div className="pc-label"><strong>Pull request destinations</strong><small>{github.configured ? "Delivery enabled" : "A key and repository mapping enable delivery"}</small></div>
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy || editing || addingRepository}
          onClick={() => setAddingRepository(true)}><Plus size={14}/>Add repository</button>
        {projects.length > 0 && <button type="button" className="secondary" disabled={busy || editing || addingRepository}
          onClick={() => edit(true)}>Edit destinations</button>}
        {github.managedMappings && <button type="button" className="secondary" disabled={busy || editing || addingRepository}
          onClick={() => onSave({ destinations: null }, "Environment destinations restored.")}>
          <RefreshCw size={14}/>Use environment
        </button>}
      </div>
    </div>
    {addingRepository && <RepositoryForm className="pc-form" onCancel={() => setAddingRepository(false)}
      onRegistered={(repository) => {
        setAddedRepository(repository);
        setAddingRepository(false);
        edit(true);
        reload();
      }}/>}
    {editing ? <form className="pc-form integration-mappings" onSubmit={async (event) => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const mappings = Object.fromEntries(projects.flatMap(({ id }) => {
        const repo = String(values.get(`repo-${id}`) ?? "").trim();
        const base = String(values.get(`base-${id}`) ?? "").trim() || "main";
        return repo ? [[id, { repo, base }]] : [];
      }));
      if (await onSave({ destinations: mappings }, "GitHub destinations saved.")) edit(false);
    }}>
      {projects.map(({ id, name }) => <fieldset className="integration-mapping" key={id}>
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
    </ul> : !addingRepository && <p className="pc-message">No GitHub destinations configured.</p>}
  </div>;
}

export default function GithubSettings({ data, busy, save, reload }) {
  return <>
    <ConnectionCredential status={data} secretName="GitHub access token" field="token" busy={busy}
      onSave={(body) => save(body, "PUT", "GitHub access token saved.")}
      onRemove={() => save({ token: null }, "PUT", "Stored GitHub token removed.")}/>
    <DestinationSettings github={data} busy={busy} reload={reload}
      onSave={(body, message) => save(body, "PUT", message)}/>
  </>;
}
