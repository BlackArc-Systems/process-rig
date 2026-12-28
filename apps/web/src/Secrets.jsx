import React, { useEffect, useState } from "react";
import { Check, CircleAlert, KeyRound, Plus, Trash2 } from "lucide-react";
import { request } from "./client";
import "./provider-credentials.css";

const keyPattern = "[A-Z][A-Z0-9_]{0,63}";

function SecretRow({ name, busy, onSave, onRemove, onCancel }) {
  const [replacing, setReplacing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const editing = !name || replacing;
  return <form className="pc-secret" onSubmit={event => {
    event.preventDefault();
    const form = event.currentTarget;
    const key = name ?? form.elements.key.value.trim();
    const value = form.elements.value.value.trim();
    onSave(key, value).then(saved => { if (saved) { form.reset(); setReplacing(false); } });
  }}>
    {name ? <code>{name}</code> : <input name="key" aria-label="Key" placeholder="KEY_NAME" required pattern={keyPattern} maxLength={64}
      title="Capital letters, numbers and underscores" autoFocus autoCapitalize="characters" autoComplete="off" spellCheck={false} disabled={busy}
      onChange={event => { event.target.value = event.target.value.toUpperCase().replace(/[\s-]/g, "_"); }}/>}
    {editing ? <input name="value" aria-label={name ? `New value for ${name}` : "Value"} placeholder={name ? "New value" : "Value"} type="password" required
      maxLength={4096} autoComplete="new-password" spellCheck={false} autoFocus={Boolean(name)} disabled={busy}/>
      : <span className="pc-secret-value" aria-label="Value is hidden">••••••••••••</span>}
    <div className="pc-actions">
      {editing ? <>
        <button type="submit" className="primary" disabled={busy}>Save</button>
        <button type="button" className="secondary" disabled={busy} onClick={name ? () => setReplacing(false) : onCancel}>Cancel</button>
      </> : confirming ? <>
        <button type="button" className="secondary pc-danger" disabled={busy} onClick={() => onRemove(name)}>Remove {name}</button>
        <button type="button" className="secondary" disabled={busy} onClick={() => setConfirming(false)}>Keep</button>
      </> : <>
        <button type="button" className="secondary" aria-label={`Replace ${name}`} disabled={busy} onClick={() => setReplacing(true)}>Replace</button>
        <button type="button" className="secondary pc-danger" aria-label={`Remove ${name}`} disabled={busy} onClick={() => setConfirming(true)}><Trash2 size={14}/></button>
      </>}
    </div>
  </form>;
}

export default function Secrets() {
  const [names, setNames] = useState(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const show = result => setNames(result.secrets.map(({ name }) => name));
  useEffect(() => { request("/secrets").then(show, failure => setError(failure.message)); }, []);

  async function change(name, body, method, message) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      show(await request("/secrets/" + encodeURIComponent(name), body, method));
      setNotice(message);
      return true;
    } catch (failure) {
      const detail = String(failure.message);
      setError(body?.value ? detail.replaceAll(body.value, "[redacted]") : detail);
      return false;
    } finally { setBusy(false); }
  }

  return <section className="pc-panel" aria-label="Secrets">
    <div className="pc-header">
      <span className="pc-mark"><KeyRound size={19} aria-hidden="true"/></span>
      <div><h2>Secrets</h2><p>Every factory shares these. Tools use them by key, and workers never see the values.</p></div>
      {names && !adding && <button type="button" className="primary pc-add" disabled={busy} onClick={() => { setNotice(""); setAdding(true); }}><Plus size={15}/> Add line</button>}
    </div>
    {error && <p className="pc-error" role="alert"><CircleAlert size={16}/>{error}</p>}
    {notice && <p className="pc-notice" role="status"><Check size={16}/>{notice}</p>}
    {!names && !error && <p className="pc-message" role="status">Loading secrets…</p>}
    {names?.map(name => <SecretRow key={name} name={name} busy={busy}
      onSave={(key, value) => change(key, { value }, "PUT", key + " saved.")}
      onRemove={key => change(key, null, "DELETE", key + " removed.")}/>)}
    {adding && <SecretRow busy={busy} onCancel={() => setAdding(false)} onSave={async (key, value) => {
      if (names.includes(key)) { setError(key + " is already in the list. Use Replace on its line."); return false; }
      const saved = await change(key, { value }, "PUT", key + " saved.");
      if (saved) setAdding(false);
      return saved;
    }}/>}
    {names?.length === 0 && !adding && <p className="pc-message">No secrets yet. Add a line with a key and a value.</p>}
    <details className="pc-accounts">
      <summary>How tools use a secret</summary>
      <p>Write the key in the tool's setup: <code>"tokenEnv": "MY_KEY"</code> sends it as a bearer token.</p>
      <p>For any other header on an HTTP tool: <code>{"\"headers\": {\"X-Api-Key\": \"{{secrets.MY_KEY}}\"}"}</code></p>
      <p>A change works on the next tool call. No restart is needed.</p>
    </details>
  </section>;
}
