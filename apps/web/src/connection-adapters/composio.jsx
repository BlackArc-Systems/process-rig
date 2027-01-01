import React from "react";
import { Plug } from "lucide-react";
import ConnectionCredential from "../ConnectionCredential";

export const connection = {
  name: "Composio", Icon: Plug,
  description: "Set the API key for Composio accounts and tools used by factories.",
};

export default function ComposioSettings({ data, busy, save }) {
  return <ConnectionCredential status={data} secretName="Composio API key" field="apiKey" busy={busy}
      onSave={(body) => save(body, "PUT", "Composio API key saved.")}
      onRemove={() => save(null, "DELETE", "Stored Composio key removed.")}/>;
}
