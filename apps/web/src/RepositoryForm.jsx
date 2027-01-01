import React, { useState } from "react";
import { request } from "./client";

export default function RepositoryForm({ className, onCancel, onRegistered }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function register(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const repository = await request("/repositories", { id: form.get("id").trim(), path: form.get("path").trim() });
      onRegistered(repository);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <form className={className} onSubmit={register}>
    <h3>Add repository</h3>
    <label>Repository ID<input name="id" required maxLength={64} placeholder="my-repo"
      pattern="[a-zA-Z0-9][a-zA-Z0-9_.\-]{0,63}" spellCheck={false} disabled={busy} autoFocus/></label>
    <label>Checkout path<input name="path" required maxLength={4096} placeholder="/srv/git/my-repo"
      spellCheck={false} disabled={busy}/></label>
    <p>Enter the absolute path to an existing Git checkout on the ProcessRig host.</p>
    {error && <p className="error" role="alert">{error}</p>}
    <div className="ops-actions">
      <button type="button" className="secondary" disabled={busy} onClick={onCancel}>Cancel</button>
      <button type="submit" className="primary" disabled={busy}>{busy ? "Adding…" : "Add repository"}</button>
    </div>
  </form>;
}
