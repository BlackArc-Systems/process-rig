import React, { useState } from "react";
import { parseDocument } from "yaml";
import { request } from "./client";

const webTools = ["web_search", "web_fetch"];

export default function WebResearch({ factory, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const workers = factory.workers.filter(({ id }) => !id.startsWith("@"));
  const on = ({ tools }) => webTools.some(name => factory.tools?.includes(name) && (!tools || tools.includes(name)));

  async function save(event) {
    event.preventDefault();
    const chosen = new Set(new FormData(event.currentTarget).getAll("worker"));
    setBusy(true);
    setError("");
    try {
      const endpoint = "/factories/" + encodeURIComponent(factory.id) + "/source";
      const { revision, files } = await request(endpoint);
      if (revision !== factory.revision) throw new Error("The factory changed. Reload before saving.");
      const next = { ...files };
      const base = (factory.tools ?? []).filter(name => !webTools.includes(name));
      const manifest = parseDocument(files["factory.yaml"]);
      manifest.setIn(["x-blackarc", "tools"], chosen.size ? [...base, ...webTools] : base);
      next["factory.yaml"] = manifest.toString();
      for (const worker of workers) {
        // A worker without its own tool list follows the factory, so it needs a list only to stay out.
        if (!worker.tools && (chosen.has(worker.id) || !chosen.size)) continue;
        const path = "workers/" + worker.id + "/worker.md";
        const header = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(files[path] ?? "");
        if (header?.index !== 0) throw new Error(worker.name + " has no local worker.md file to change.");
        const document = parseDocument(header[1]);
        const own = (worker.tools ?? factory.tools).filter(name => !webTools.includes(name));
        document.setIn(["x-blackarc", "tools"], chosen.has(worker.id) ? [...own, ...webTools] : own);
        next[path] = "---\n" + document.toString() + "---\n" + files[path].slice(header[0].length);
      }
      await request(endpoint, { revision, files: next }, "PUT");
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  return <section className="panel configuration">
    <div className="section-heading"><div><h2>Web research</h2>
      <p>Let workers search the web and read public pages through a connected Claude, ChatGPT, OpenAI or Gemini account.</p></div></div>
    <form key={factory.revision} onSubmit={save}>
      {workers.map(worker => <label key={worker.id} className="runner-script-row">
        <input type="checkbox" name="worker" value={worker.id} defaultChecked={on(worker)} disabled={busy || !factory.editable}/><span>{worker.name}</span>
      </label>)}
      {factory.editable ? <button className="primary" disabled={busy}>Save web research</button> : <p>Create an editable factory to change this.</p>}
    </form>
    {!factory.webResearch && <p>Connect an account in <a href="#/settings?view=providers">Settings</a> first. Until then, the web tools stay off.</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
