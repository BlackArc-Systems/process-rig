/** A note on a gate that can send work back is a request for changes, so it must not go out with an approval. */
export function gateChoice({ rejectTo, canRequestChanges, note }) {
  if (!note.trim() || !(rejectTo || canRequestChanges)) return { approve: true, primary: "approve", hint: "" };
  return { approve: false, primary: rejectTo ? "reject" : "request",
    hint: `To have it changed, choose ${rejectTo ? "Return for rework" : "Request changes"}. To approve, clear the note.` };
}
