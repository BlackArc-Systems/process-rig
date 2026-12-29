// Where answers and operator messages sit in the conversation. Returns a map from output index to its notes, oldest
// first. Index -1 is the end of the conversation.
// An answer sits above the first output of the stage that asked, at or after the point of the question. A message sits
// above the output that followed it, and never above an answer that came before it.
export function notesByOutput({ outputs, answeredInputs = [], directions = [] }) {
  const position = (index) => index === -1 ? Infinity : index;
  const notes = answeredInputs.map((answer) => ({ time: answer.time, note: { answer },
    at: position(outputs.findIndex((output, index) => index >= answer.turn && output.stageId === answer.stageId)) }));
  for (const direction of directions) {
    if (direction.gateId) continue; // An approval note shows with its decision.
    const answered = notes.filter(({ note, time }) => note.answer && time <= direction.time).map(({ at }) => at);
    notes.push({ time: direction.time, note: { direction },
      at: Math.max(direction.turn < outputs.length ? direction.turn : Infinity, ...answered) });
  }
  const placed = new Map();
  for (const { at, note } of notes.sort((left, right) => left.time.localeCompare(right.time))) {
    const index = at === Infinity ? -1 : at;
    placed.set(index, [...(placed.get(index) ?? []), note]);
  }
  return placed;
}
