import React from "react";
import { Plug } from "lucide-react";
import ConnectionCredential from "../ConnectionCredential";

export default function ComposioSettings({ data, busy, save }) {
  return <section className="pc-panel" aria-label="Composio settings">
    <div className="pc-header"><span className="pc-mark"><Plug size={19} aria-hidden="true"/></span><div>
      <h2>Composio</h2><p>Supply a project API key for the account and tool bindings configured in each factory.</p>
    </div></div>
    <ConnectionCredential status={data} secretName="Composio API key" field="apiKey" busy={busy}
      onSave={(body) => save(body, "PUT", "Composio API key saved.")}
      onRemove={() => save(null, "DELETE", "Stored Composio key removed.")}/>
  </section>;
}
