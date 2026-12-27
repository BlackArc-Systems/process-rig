// Loader rules for behavior stages (x-blackarc.behavior on a leaf stage).
import { builtinData, isDataRef } from '../../behaviors/src/manifest.mjs';
import { resolveBehavior } from '../../behaviors/src/resolve.mjs';

const saveName = /^[a-zA-Z][\w-]{0,39}$/;
const pointer = /^(?:\/(?:[^~/]|~[01])*)*$/;

// OFS requires prompt on every leaf stage. Say so plainly before the schema check reports it.
export function checkBehaviorPrompts(scope) {
  for (const [id, stage] of Object.entries(scope?.stages ?? {})) {
    if (!stage || typeof stage !== 'object') continue;
    if (stage['x-blackarc']?.behavior !== undefined && stage.prompt === undefined) {
      throw new Error(`Stage ${id}: a behavior stage still needs prompt (OFS requires it; the text documents the step)`);
    }
    if (stage.stages) checkBehaviorPrompts(stage);
  }
}

export function checkReference(value, label) {
  if (!pointer.test(value.path ?? '')) throw new Error(label + ' path must be a JSON pointer such as /lines');
  if (value.version !== undefined && (!Number.isInteger(value.version) || value.version < 1)) {
    throw new Error(label + ' version must be a whole number from 1');
  }
}

export async function compileBehaviorStage(id, spec, context) {
  const location = 'Stage ' + id;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) ||
      Object.keys(spec).some((key) => !['use', 'with', 'save'].includes(key))) {
    throw new Error(location + ': x-blackarc.behavior takes use, with and save');
  }
  const manifest = await resolveBehavior(spec.use, { ...context, location });
  const values = spec.with ?? {};
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(location + ': with must be a mapping');
  const properties = manifest.inputs.properties ?? {};
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(properties, key)) throw new Error(`${location}: with.${key} is not an input of ${manifest.id}`);
    if (isDataRef(value)) checkReference(value, `${location}: with.${key}`);
  }
  for (const key of manifest.inputs.required ?? []) {
    if (!Object.hasOwn(values, key)) throw new Error(`${location}: with must set required input ${key}`);
  }
  const save = spec.save ?? 'result';
  if (typeof save !== 'string' || !saveName.test(save)) throw new Error(location + ': save must be a short data name');
  return { use: spec.use, with: values, save, data: id + '.' + save, manifest };
}

export function producedData(stages) {
  const produced = new Map();
  for (const stage of stages) {
    if (stage.behavior) produced.set(stage.behavior.data, { producer: 'behavior', schema: stage.behavior.manifest.outputs, stage });
    if (stage.produces) produced.set(stage.produces.data, { producer: 'worker', schema: stage.produces.schema, stage });
  }
  return produced;
}

export function checkDataReferences(stages) {
  const produced = producedData(stages);
  for (const stage of stages) {
    for (const [key, value] of Object.entries(stage.behavior?.with ?? {})) {
      if (isDataRef(value) && !builtinData.has(value.from) && !produced.has(value.from)) {
        throw new Error(`Stage ${stage.id}: with.${key} reads unknown data ${value.from}`);
      }
    }
    for (const name of stage.reads ?? []) {
      if (!builtinData.has(name) && !produced.has(name)) throw new Error(`Stage ${stage.id}: reads names unknown data ${name}`);
    }
  }
  return produced;
}
