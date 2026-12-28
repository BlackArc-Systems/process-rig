// Loader rules for behavior stages (x-blackarc.behavior on a leaf stage).
import { builtinData, compileSchema, isDataRef, schemaErrors } from '../../behaviors/src/manifest.mjs';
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
      Object.keys(spec).some((key) => !['use', 'with', 'save', 'mounts'].includes(key))) {
    throw new Error(location + ': x-blackarc.behavior takes use, with, save and mounts');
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
  const mounts = spec.mounts ?? {};
  if (!mounts || typeof mounts !== 'object' || Array.isArray(mounts)) throw new Error(location + ': mounts must map mount names to workspace IDs');
  for (const [name, workspace] of Object.entries(mounts)) {
    if (!Object.hasOwn(manifest.mounts ?? {}, name)) throw new Error(`${location}: mount ${name} is not a mount of ${manifest.id}`);
    if (typeof workspace !== 'string') throw new Error(`${location}: mount ${name} must name a workspace ID`);
  }
  for (const name of Object.keys(manifest.mounts ?? {})) {
    if (!Object.hasOwn(mounts, name)) throw new Error(`${location}: the stage must bind mount ${name} of ${manifest.id} to a workspace`);
  }
  return { use: spec.use, with: values, save, data: id + '.' + save, manifest, mounts: { ...mounts } };
}

// x-blackarc.produces on a worker stage: a typed result the worker returns through submit_result.
// x-blackarc.reads: data records the harness puts into the worker's input.
export async function compileWorkerData(id, extension = {}, read) {
  const location = 'Stage ' + id;
  const result = {};
  if (extension.produces !== undefined) {
    const spec = extension.produces;
    if (!spec || typeof spec !== 'object' || typeof spec.name !== 'string' || !saveName.test(spec.name) || spec.schema === undefined ||
        Object.keys(spec).some((key) => !['name', 'schema', 'demo'].includes(key))) {
      throw new Error(location + ': produces needs a name and a schema (and an optional demo record)');
    }
    const json = async (value, label) => {
      if (typeof value !== 'string') return value;
      try { return JSON.parse(await read(value)); }
      catch (error) { throw new Error(location + ': ' + label + ' ' + value + ' is not readable JSON', { cause: error }); }
    };
    const schema = await json(spec.schema, 'produces.schema');
    if (!schema || typeof schema !== 'object' || schema.type !== 'object') throw new Error(location + ': produces.schema must be an object schema');
    const check = compileSchema(schema, location + ': produces.schema');
    const demo = spec.demo === undefined ? undefined : await json(spec.demo, 'produces.demo');
    if (demo !== undefined && !check(demo)) throw new Error(location + ': produces.demo does not match produces.schema: ' + schemaErrors(check));
    result.produces = { name: spec.name, data: id + '.' + spec.name, schema, ...(demo !== undefined && { demo }) };
  }
  if (extension.reads !== undefined) {
    if (!Array.isArray(extension.reads) || extension.reads.length > 12 || extension.reads.some((name) => typeof name !== 'string')) {
      throw new Error(location + ': reads must list up to 12 data names');
    }
    result.reads = extension.reads;
  }
  return result;
}

const operators = ['equals', 'notEquals', 'in', 'gt', 'gte', 'lt', 'lte', 'exists'];

// Check a data test and return its leaf tests. Shared by edges, gates and data scorers.
export function conditionLeaves(condition, label) {
  if (!condition || typeof condition !== 'object' || Array.isArray(condition)) throw new Error(label + ': if must be a data test');
  for (const group of ['all', 'any']) {
    if (Object.hasOwn(condition, group)) {
      if (Object.keys(condition).length !== 1 || !Array.isArray(condition[group]) || !condition[group].length || condition[group].length > 12) {
        throw new Error(label + ': ' + group + ' must list 1 to 12 tests');
      }
      return condition[group].flatMap((item) => conditionLeaves(item, label));
    }
  }
  const used = operators.filter((key) => Object.hasOwn(condition, key));
  const extra = Object.keys(condition).filter((key) => !['data', 'path', 'version', ...operators].includes(key));
  if (typeof condition.data !== 'string' || used.length !== 1 || extra.length) {
    throw new Error(label + ': a test names data, an optional path, and one of ' + operators.join(', '));
  }
  const [operator] = used;
  if (operator === 'in' && !Array.isArray(condition.in)) throw new Error(label + ': in must list values');
  if (['gt', 'gte', 'lt', 'lte'].includes(operator) && typeof condition[operator] !== 'number') throw new Error(label + ': ' + operator + ' needs a number');
  if (operator === 'exists' && typeof condition.exists !== 'boolean') throw new Error(label + ': exists must be true or false');
  checkReference({ path: condition.path, version: condition.version }, label);
  return [condition];
}

function schemaAt(schema, path) {
  let node = schema;
  for (const raw of (path ?? '').split('/').slice(1)) {
    const key = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    if (node?.properties && Object.hasOwn(node.properties, key)) node = node.properties[key];
    else if (node?.items && /^\d+$/.test(key)) node = node.items;
    else return undefined;
  }
  return node;
}

const classifying = (node) => Boolean(node) && (Array.isArray(node.enum) || node.type === 'boolean' || Object.hasOwn(node, 'const'));

// Section 1.6 rules 1, 4 and 5: behavior branches route in code, a worker field that routes must be
// an enum or a boolean, and only behavior data can skip a gate.
export function checkRouting(stages, produced) {
  for (const stage of stages) {
    const location = 'Stage ' + stage.id;
    const edges = Array.isArray(stage.to) ? stage.to : [];
    const tested = edges.filter((edge) => edge['x-blackarc']?.if !== undefined);
    if ((stage.kind === 'behavior' && edges.length && tested.length !== edges.length) ||
        (tested.length && tested.length !== edges.length)) {
      throw new Error(location + ': a conditional edge after a behavior needs x-blackarc.if on every edge' +
        (stage.kind === 'behavior' ? '' : ' (do not mix if and judged edges)'));
    }
    const leaves = (condition, label) => conditionLeaves(condition, label).map((leaf) => {
      const source = produced.get(leaf.data);
      if (!source && !builtinData.has(leaf.data)) throw new Error(label + ' tests unknown data ' + leaf.data);
      return { leaf, source };
    });
    for (const edge of tested) {
      const label = location + ': edge to ' + edge.stage;
      for (const { leaf, source } of leaves(edge['x-blackarc'].if, label)) {
        if (source?.producer === 'worker' && !classifying(schemaAt(source.schema, leaf.path))) {
          throw new Error(`${label} reads worker field ${leaf.data}${leaf.path ?? ''}, which must be an enum or a boolean in its schema`);
        }
      }
    }
    for (const gate of stage.gates ?? []) {
      if (gate['x-blackarc']?.if === undefined) continue;
      const label = location + ': gate ' + gate.id;
      for (const { leaf, source } of leaves(gate['x-blackarc'].if, label)) {
        if (source?.producer !== 'behavior') {
          throw new Error(`${label} can be skipped only on data a behavior made; ${leaf.data} comes from ${source ? 'a worker' : 'the host'}`);
        }
      }
    }
  }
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

const targetsOf = (edges) => edges === undefined ? [] : typeof edges === 'string' ? [edges] : edges.map(({ stage }) => stage);
const unconditional = (gate) => !gate.when && gate['x-blackarc']?.if === undefined;

// Section 1.5: a write behavior (load into the ERP, publish, send) loads only when every way into
// its stage passes an unconditional human gate, and no rejection can reach it.
export function checkWriteGates(stages, start) {
  for (const stage of stages) {
    if (stage.kind !== 'behavior' || stage.behavior.manifest.effects !== 'write') continue;
    const fail = (reason) => {
      throw new Error('Stage ' + stage.id + ': a write behavior must be reached only through an unconditional human gate; ' + reason);
    };
    const parent = stages.find(({ id }) => id === stage.parentId);
    if (targetsOf(parent ? parent.start : start).includes(stage.id)) fail('the start reaches it');
    for (const source of stages) {
      if (source.parentId !== stage.parentId) continue;
      if (source.rejectTo === stage.id) fail(source.id + ' rejects into it');
      if (!targetsOf(source.to).includes(stage.id)) continue;
      if (!source.gates?.some(unconditional)) fail(source.id + ' has none');
      if (!source.rejectTo && Array.isArray(source.to)) fail('a rejection at ' + source.id + ' can still route onward; add x-blackarc.rejectTo');
    }
  }
}
