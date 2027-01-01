import React, { useState } from "react";
import { KeyRound, Plug } from "lucide-react";

export const connection = {
  name: "Jira Cloud", Icon: Plug,
  description: "Make matching Jira issues available as a read-only automation feed.",
};

export default function JiraSettings({ data: jira, busy, save }) {
  const [editing, edit] = useState(false);
  return <>
    <div className="pc-row">
      <span className="pc-connection-mark"><KeyRound size={16}/></span>
      <div className="pc-label"><strong>{jira.site || "Jira intake"}</strong>
        {jira.configured && <small>{jira.id}{jira.matched !== undefined && ` · ${jira.matched} matched when tested`}</small>}</div>
      <small className={`pc-state${jira.configured ? " is-configured" : ""}`}>{jira.configured ? "Connected" : "Not connected"}</small>
      <div className="pc-actions"><button className="secondary" disabled={busy} onClick={() => edit(true)}>
        {jira.configured ? "Edit connection" : "Connect Jira"}
      </button></div>
    </div>
    {editing && <form className="pc-form pc-replace" onSubmit={async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const body = Object.fromEntries(new FormData(form));
      form.elements.token.value = "";
      if (await save(body, "PUT", "Jira search verified and connection saved.")) edit(false);
    }}>
      <label>Jira site<input type="url" name="site" required defaultValue={jira.site} placeholder="https://team.atlassian.net"/></label>
      <label>Account email<input type="email" name="email" required={!jira.managed} placeholder={jira.managed ? "Keep stored email" : undefined}/></label>
      <label>API token<input type="password" name="token" required={!jira.managed} autoComplete="off" maxLength={4096}
        placeholder={jira.managed ? "Keep stored token" : undefined}/></label>
      <label>Issue filter (JQL)<textarea name="jql" required maxLength={4000} rows={3}
        defaultValue={jira.jql || "labels = factory AND statusCategory != Done ORDER BY created ASC"}/></label>
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit(false)}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}>{busy ? "Testing…" : "Test and save"}</button>
      </div>
    </form>}
  </>;
}

