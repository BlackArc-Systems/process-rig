import React, { useState } from "react";
import { KeyRound, Trash2 } from "lucide-react";

const credentialStatus = { managed: "Stored key", environment: "Server environment" };

export default function ConnectionCredential({ status, secretName, field, busy, onSave, onRemove }) {
  const [editing, edit] = useState(null);
  return <>
    <div className="pc-row">
      <span className="pc-connection-mark"><KeyRound size={16} aria-hidden="true"/></span>
      <div className="pc-label"><strong>{secretName}</strong></div>
      <small className={`pc-state${status.credential ? " is-configured" : ""}`}>{credentialStatus[status.credential] ?? "No key"}</small>
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit("key")}>
          <KeyRound size={14}/>{status.credential ? "Replace key" : "Add key"}
        </button>
        {status.credential === "managed" && <button type="button" className="secondary pc-danger" disabled={busy} onClick={() => edit("remove")}>
          <Trash2 size={14}/>Remove key
        </button>}
      </div>
    </div>
    {editing === "key" && <form className="pc-form pc-replace" onSubmit={async (event) => {
      event.preventDefault();
      const input = event.currentTarget.elements.credential;
      const value = input.value.trim();
      input.value = "";
      if (await onSave({ [field]: value })) edit(null);
    }}>
      <label>{secretName}<input type="password" name="credential" autoComplete="off" spellCheck={false} required maxLength={4096} disabled={busy}/></label>
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit(null)}>Cancel</button>
        <button type="submit" className="primary" disabled={busy}><KeyRound size={15}/>{busy ? "Saving…" : "Save key"}</button>
      </div>
    </form>}
    {editing === "remove" && <div className="pc-form pc-confirm">
      <p>Remove the stored key? The server uses an environment credential if one is configured.</p>
      <div className="pc-actions">
        <button type="button" className="secondary" disabled={busy} onClick={() => edit(null)}>Cancel</button>
        <button type="button" className="secondary pc-danger" disabled={busy}
          onClick={async () => { if (await onRemove()) edit(null); }}><Trash2 size={14}/>Remove key</button>
      </div>
    </div>}
  </>;
}

