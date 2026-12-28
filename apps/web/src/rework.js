/** The approval stage that sent work back and has not run again yet. */
export function reworkOf(outputs = [], stages = []) {
  const last = outputs.findLastIndex(({ decisions }) => decisions?.some(({ approved }) => !approved));
  const stage = stages.find(({ id, rejectTo }) => rejectTo && id === outputs[last]?.stageId);
  return stage && !outputs.slice(last + 1).some(({ stageId }) => stageId === stage.id) ? stage : undefined;
}
