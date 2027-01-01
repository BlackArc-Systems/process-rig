import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, CircleAlert, Plug, X } from "lucide-react";
import { request } from "./client";
import "./provider-credentials.css";
import "./integration-settings.css";

const endpoint = "/integration-settings";
const adapters = Object.entries(import.meta.glob("./connection-adapters/*.jsx", { eager: true }))
  .map(([path, { default: Component, connection }]) => {
    const id = path.split("/").at(-1).slice(0, -4);
    return { id, Component, name: id, Icon: Plug, ...connection };
  });

function ConnectionDialog({ adapter, busy, onClose, children }) {
  const ref = useRef(null);
  const { name, description, Icon } = adapter;
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className="pc-panel connection-dialog" aria-label={name + " settings"}
    onCancel={(event) => { if (busy) event.preventDefault(); }} onClose={onClose}>
    <div className="pc-header">
      <span className="pc-mark"><Icon size={19} aria-hidden="true"/></span>
      <div className="connection-dialog-title"><h2>{name}</h2>{description && <p>{description}</p>}</div>
      <button type="button" className="icon-button connection-close" aria-label="Close settings"
        onClick={() => ref.current.close()} disabled={busy} autoFocus><X size={19}/></button>
    </div>
    {children}
  </dialog>;
}

export default function IntegrationSettings({ onChanged, initialConnection }) {
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState(initialConnection);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [attempt, retry] = useState(0);

  function select(id) {
    setSelected(id);
    setError("");
    setNotice("");
  }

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
  const available = adapters.filter(({ id }) => Object.hasOwn(data, id));
  const current = available.find(({ id }) => id === selected);
  const Component = current?.Component;
  return <>
    <div className="integration-settings">
      {available.map(({ id, name, Icon }) => <button type="button" className="connection-card" key={id}
        aria-haspopup="dialog" onClick={() => select(id)}>
        <span className="pc-mark"><Icon size={19} aria-hidden="true"/></span>
        <span className="connection-card-label"><strong>{name}</strong>
          <small className={data[id].configured ? "connection-active" : undefined}>
            {data[id].configured ? "Configured" : "Setup needed"}
          </small>
        </span>
        <ChevronRight size={16} aria-hidden="true"/>
      </button>)}
    </div>
    {current && <ConnectionDialog key={selected} adapter={current} busy={busy} onClose={() => select(null)}>
      {error && <p className="pc-error" role="alert"><CircleAlert size={16}/>{error}</p>}
      {notice && <p className="pc-notice" role="status"><Check size={16}/>{notice}</p>}
      <Component data={data[selected]} busy={busy}
        reload={() => { setError(""); retry((value) => value + 1); onChanged?.(); }}
        save={(body, method, message) => save(selected, body, method, message)}/>
    </ConnectionDialog>}
  </>;
}
