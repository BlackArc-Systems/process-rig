import React, { useEffect, useState } from "react";
import { Check, CircleAlert } from "lucide-react";
import { request } from "./client";
import "./provider-credentials.css";
import "./integration-settings.css";

const endpoint = "/integration-settings";
const adapters = Object.entries(import.meta.glob("./connection-adapters/*.jsx", { eager: true, import: "default" }))
  .map(([path, Component]) => [path.split("/").at(-1).slice(0, -4), Component]);

export default function IntegrationSettings({ onChanged }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, retry] = useState(0);

  useEffect(() => {
    let stale = false;
    request(endpoint).then((result) => { if (!stale) setData(result); })
      .catch((failure) => { if (!stale) setError(failure.message); });
    return () => { stale = true; };
  }, [attempt]);

  async function save(service, body, method, message) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setData(await request(`${endpoint}/${service}`, body, method));
      setNotice(message);
      onChanged?.();
      return true;
    } catch (failure) {
      const secret = body?.apiKey || body?.token;
      const detail = String(failure.message || "Could not update the connection.");
      setError((secret ? detail.replaceAll(secret, "[redacted]") : detail).slice(0, 500));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!data) return <section className="pc-panel" aria-label="Connections">
    {error ? <p className="pc-error" role="alert"><CircleAlert size={16}/>{error}
      <button className="secondary" onClick={() => { setError(""); retry((value) => value + 1); }}>Retry</button>
    </p> : <p className="pc-message" role="status">Loading connections…</p>}
  </section>;
  return <div className="integration-settings">
    {error && <p className="pc-error" role="alert"><CircleAlert size={16}/>{error}</p>}
    {notice && <p className="pc-notice" role="status"><Check size={16}/>{notice}</p>}
    {adapters.map(([id, Component]) => Object.hasOwn(data, id) && <Component key={id} data={data[id]} busy={busy}
      save={(body, method, message) => save(id, body, method, message)}/>)}
  </div>;
}
