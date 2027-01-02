import React, { useEffect, useState } from "react";
import { Check, CircleAlert, RefreshCw, UserRound } from "lucide-react";
import { request } from "./client";
import "./provider-credentials.css";

export default function ModelAccounts({ onChanged }) {
  const [accounts, setAccounts] = useState(null);
  const [signIn, setSignIn] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => { request("/model-accounts").then(setAccounts, failure => setError(failure.message)); }, []);

  // While a ChatGPT sign-in is open in another tab, watch for it to finish.
  useEffect(() => {
    if (!signIn) return undefined;
    const timer = setInterval(() => request("/model-accounts").then(next => {
      setAccounts(next);
      if (next.chatgpt.connected) { setSignIn(null); setNotice("ChatGPT account connected."); onChanged?.(); }
      else if (!next.chatgpt.pending) { setSignIn(null); setError("The ChatGPT sign-in did not finish. Start it again."); }
    }).catch(() => {}), 2500);
    return () => clearInterval(timer);
  }, [signIn]);

  async function act(path, body, method, message) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await request("/model-accounts" + path, body, method);
      setAccounts(next);
      setNotice(next.notice ?? message);
      setSignIn(null);
      onChanged?.();
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  async function startChatgpt() {
    // Open the tab during the click, so the browser does not block it.
    const desktop = navigator.userAgent.includes("Electron/");
    const tab = desktop ? null : window.open("", "_blank");
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { url } = await request("/model-accounts/chatgpt", {}, "POST");
      if (desktop) window.location.assign(url);
      else if (tab) { tab.opener = null; tab.location.href = url; }
      setSignIn({ url });
    } catch (failure) { tab?.close(); setError(failure.message); }
    finally { setBusy(false); }
  }

  const claude = accounts?.claude;
  const chatgpt = accounts?.chatgpt;
  const claudeDetail = !claude ? "" : !claude.installed ? "Claude Code is not installed on this host" :
    !claude.signedIn ? "Not signed in on this host" : "Signed in on this host" + (claude.plan ? ` · ${claude.plan} plan` : "");
  return <section className="pc-panel" aria-label="Model accounts">
    <div className="pc-header">
      <span className="pc-mark"><UserRound size={19} aria-hidden="true"/></span>
      <div><h2>Your accounts</h2><p>Use your own Claude or ChatGPT plan for workers and web research.</p></div>
    </div>
    {error && <p className="pc-error" role="alert"><CircleAlert size={16}/>{error}</p>}
    {notice && <p className="pc-notice" role="status"><Check size={16}/>{notice}</p>}
    {!accounts && !error && <p className="pc-message" role="status">Checking accounts…</p>}
    {accounts && <>
      <div className="pc-row">
        <div className="pc-label"><strong>Claude</strong><small>{claudeDetail}</small></div>
        <small className={`pc-state${claude.connected && claude.signedIn ? " is-configured" : ""}`}>{claude.connected ? claude.signedIn ? "Connected" : "Needs sign-in" : "Not connected"}</small>
        <div className="pc-actions">
          {!claude.signedIn && <button type="button" className="secondary" disabled={busy} onClick={() => act("", undefined, "GET", "")}><RefreshCw size={14}/> Check again</button>}
          {claude.connected
            ? <button type="button" className="secondary" disabled={busy} onClick={() => act("/claude", null, "DELETE", "Claude account disconnected.")}>Disconnect Claude</button>
            : <button type="button" className="primary" disabled={busy || !claude.signedIn} onClick={() => act("/claude", {}, "POST", "Claude account connected.")}>Connect Claude</button>}
        </div>
      </div>
      {claude.installed && !claude.signedIn && <p className="pc-message">In a terminal on this host, run <code>claude auth login</code>. Then select Check again.</p>}
      {!claude.installed && <p className="pc-message">Install Claude Code on this host, run <code>claude auth login</code>, then select Check again.</p>}
      <div className="pc-row">
        <div className="pc-label"><strong>ChatGPT</strong><small>{chatgpt.connected ? chatgpt.email : "Signs in through OpenAI in a new tab"}</small></div>
        <small className={`pc-state${chatgpt.connected ? " is-configured" : ""}`}>{chatgpt.connected ? "Connected" : "Not connected"}</small>
        <div className="pc-actions">{chatgpt.connected
          ? <button type="button" className="secondary" disabled={busy} onClick={() => act("/chatgpt", null, "DELETE", "ChatGPT account signed out.")}>Sign out of ChatGPT</button>
          : <button type="button" className="primary" disabled={busy} onClick={startChatgpt}>Continue with ChatGPT</button>}</div>
      </div>
      {signIn && <form className="pc-form" onSubmit={event => {
        event.preventDefault();
        act("/chatgpt", { callbackUrl: event.currentTarget.elements.callback.value }, "PUT", "ChatGPT account connected.");
      }}>
        <p>Finish in the tab that opened, or <a href={signIn.url} target="_blank" rel="noreferrer">open the sign-in page</a>. If the last page does not load because ProcessRig runs on another machine, copy that page's full address and paste it here.</p>
        <label>Address of the last page<input name="callback" required autoComplete="off" spellCheck={false} placeholder="http://127.0.0.1:…/auth/callback?code=…" disabled={busy}/></label>
        <div className="pc-actions"><button type="submit" className="secondary" disabled={busy}>Finish sign-in</button></div>
      </form>}
    </>}
  </section>;
}
