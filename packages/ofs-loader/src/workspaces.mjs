// Loader rules for persistent workspaces (x-blackarc.workspaces, and the stage keys workspaces, writeBack, repin).
// The factory names a workspace and the mode it needs; the host binds the folder, the file filter and the ceiling.
import { compileSchema, isStateRef } from '../../behaviors/src/manifest.mjs';
import { workspaceId } from '../../workspaces/src/index.mjs';
import { checkReference, conditionLeaves } from './behaviors.mjs';

const hostFields = ['path', 'include', 'history', 'backupDir', 'private', 'providers', 'content', 'merge'];
const declarationKeys = new Set(['id', 'purpose', 'write', 'readers', 'editors', 'state', 'writeBack', 'scan', 'overwrite']);
const stateFile = /^[\w.-]+(?:\/[\w.-]+)*\.(?:json|ya?ml)$/;
export const workspaceToolNames = ['workspace_list', 'workspace_read', 'workspace_search', 'state_get',
  'workspace_write', 'workspace_patch', 'state_update'];

async function readSchema(value, label, read, parseYaml) {
  let schema = value;
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.file === 'string') {
    const text = await read(value.file);
    schema = value.file.endsWith('.json') ? JSON.parse(text) : parseYaml(text, value.file);
  }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) throw new Error(label + ' needs a JSON Schema, inline or in a file of the factory');
  compileSchema(schema, label);
  return schema;
}

export async function compileWorkspaces(list, { read, parseYaml }) {
  if (list === undefined) return [];
  if (!Array.isArray(list) || list.length > 16) throw new Error('factory.yaml: x-blackarc.workspaces must list up to 16 workspaces');
  const declared = [];
  for (const entry of list) {
    const label = 'factory.yaml: workspace ' + String(entry?.id);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('factory.yaml: each workspace is a mapping');
    const host = Object.keys(entry).filter((key) => hostFields.includes(key));
    if (host.length) throw new Error(label + ': ' + host.join(', ') + ' is set by the host in BSF_WORKSPACES; the host owns paths and filters');
    const unknown = Object.keys(entry).filter((key) => !declarationKeys.has(key));
    if (unknown.length) throw new Error(label + ': unknown keys ' + unknown.join(', '));
    if (typeof entry.id !== 'string' || !workspaceId.test(entry.id)) throw new Error('factory.yaml: workspace IDs follow the project ID rule');
    if (declared.some(({ id }) => id === entry.id)) throw new Error(label + ' is declared twice');
    if (typeof entry.purpose !== 'string' || !entry.purpose.trim() || entry.purpose.length > 300) throw new Error(label + ': purpose is required text up to 300 characters');
    const write = entry.write ?? 'read';
    if (!['read', 'gate', 'auto'].includes(write)) throw new Error(label + ': write must be read, gate or auto');
    const readers = entry.readers ?? 'code';
    if (!['code', 'all'].includes(readers)) throw new Error(label + ': readers must be code or all');
    const editors = entry.editors ?? 'none';
    if (!['none', 'code', 'all'].includes(editors)) throw new Error(label + ': editors must be none, code or all');
    if (write === 'read' && editors !== 'none') throw new Error(label + ': write: read forces editors: none');
    if (entry.scan !== undefined && entry.scan !== 'secrets') throw new Error(label + ': scan must be secrets');
    if (entry.overwrite !== undefined && (typeof entry.overwrite !== 'boolean' || write !== 'auto')) throw new Error(label + ': overwrite is true or false, for auto only');
    let writeBack;
    if (write === 'auto') {
      writeBack = entry.writeBack ?? { at: 'end' };
      if (!writeBack || typeof writeBack !== 'object' || Object.keys(writeBack).some((key) => key !== 'at') || typeof writeBack.at !== 'string') {
        throw new Error(label + ': writeBack takes at: end or a stage ID');
      }
    } else if (entry.writeBack !== undefined) throw new Error(label + ': writeBack.at is for write: auto only');
    const state = entry.state ?? [];
    if (!Array.isArray(state) || state.length > 16) throw new Error(label + ': state lists up to 16 state files');
    const files = [];
    for (const item of state) {
      if (!item || typeof item.file !== 'string' || !stateFile.test(item.file) || item.file.split('/').some((part) => part === '..')) {
        throw new Error(label + ': a state file name must end in .json, .yaml or .yml');
      }
      if (item.schema === undefined) throw new Error(label + ': state file ' + item.file + ' needs a schema');
      if (Object.keys(item).some((key) => !['file', 'schema'].includes(key))) throw new Error(label + ': a state entry takes file and schema');
      if (files.some(({ file }) => file === item.file)) throw new Error(label + ': state file ' + item.file + ' is listed twice');
      files.push({ file: item.file, format: item.file.endsWith('.json') ? 'json' : 'yaml',
        schema: await readSchema(item.schema, label + ' state ' + item.file + ' schema', read, parseYaml) });
    }
    declared.push({ id: entry.id, purpose: entry.purpose.trim(), write, readers, editors, state: files,
      ...(writeBack && { writeBack }), ...(entry.scan && { scan: entry.scan }), overwrite: entry.overwrite === true });
  }
  return declared;
}

// Stage keys: workspaces (worker tools), writeBack, repin.
export function compileStageWorkspaces(id, extension = {}, declared) {
  const location = 'Stage ' + id;
  const known = (name, label) => {
    const found = declared.find((item) => item.id === name);
    if (!found) throw new Error(location + ': ' + label + ' names an unknown workspace ' + String(name));
    return found;
  };
  const result = {};
  if (extension.workspaces !== undefined) {
    if (!Array.isArray(extension.workspaces) || extension.workspaces.length > 8) throw new Error(location + ': workspaces lists up to 8 workspaces');
    result.workspaces = extension.workspaces.map((item) => {
      const spec = typeof item === 'string' ? { id: item } : item;
      if (!spec || typeof spec.id !== 'string' || Object.keys(spec).some((key) => !['id', 'edit'].includes(key)) ||
          (spec.edit !== undefined && typeof spec.edit !== 'boolean')) throw new Error(location + ': a workspace entry is an ID or { id, edit }');
      known(spec.id, 'workspaces');
      return { id: spec.id, edit: spec.edit === true };
    });
    if (new Set(result.workspaces.map(({ id: name }) => name)).size !== result.workspaces.length) throw new Error(location + ': a workspace is listed twice');
  }
  if (extension.writeBack !== undefined) {
    if (!Array.isArray(extension.writeBack) || !extension.writeBack.length || extension.writeBack.length > 8) {
      throw new Error(location + ': writeBack lists the workspaces this stage writes back');
    }
    result.writeBack = extension.writeBack.map((item) => {
      const spec = typeof item === 'string' ? { id: item } : item;
      if (!spec || typeof spec.id !== 'string' || Object.keys(spec).some((key) => !['id', 'if'].includes(key))) {
        throw new Error(location + ': a writeBack entry is an ID or { id, if }');
      }
      const workspace = known(spec.id, 'writeBack');
      if (spec.if !== undefined) {
        if (workspace.write !== 'auto') throw new Error(location + ': a writeBack data test is for auto workspaces only');
        conditionLeaves(spec.if, location + ': writeBack ' + spec.id);
      }
      return { id: spec.id, ...(spec.if !== undefined && { if: spec.if }) };
    });
  }
  if (extension.repin !== undefined) {
    if (!Array.isArray(extension.repin) || !extension.repin.length || extension.repin.some((name) => typeof name !== 'string')) {
      throw new Error(location + ': repin lists workspace IDs');
    }
    for (const name of extension.repin) known(name, 'repin');
    result.repin = [...extension.repin];
  }
  return result;
}

const unconditional = (gate) => !gate.when && gate['x-blackarc']?.if === undefined;

// Whole-blueprint rules, after every stage is compiled.
export function checkWorkspaceUse(stages, declared, governance) {
  if (!declared.length) {
    const used = stages.find((stage) => stage.workspaces || stage.writeBack || stage.repin || Object.keys(stage.behavior?.mounts ?? {}).length);
    if (used) throw new Error('Stage ' + used.id + ' uses a workspace, but x-blackarc.workspaces declares none');
    return;
  }
  if (governance.allowAutomaticDelivery) {
    throw new Error('factory.yaml: a factory that declares workspaces must set governance.allowAutomaticDelivery: false');
  }
  const byId = new Map(declared.map((item) => [item.id, item]));
  const writers = new Map();
  for (const stage of stages) {
    const location = 'Stage ' + stage.id;
    const parent = stages.find(({ id }) => id === stage.parentId);
    for (const { id, edit } of stage.workspaces ?? []) {
      const workspace = byId.get(id);
      if (stage.kind !== 'worker') throw new Error(location + ': workspaces gives worker tools; a behavior stage uses behavior.mounts');
      if (workspace.readers !== 'all') throw new Error(location + ': workspace ' + id + ' has readers: code, so no worker may read it');
      if (edit && workspace.editors !== 'all') throw new Error(location + ': edit: true on ' + id + ' needs editors: all');
    }
    for (const [name, id] of Object.entries(stage.behavior?.mounts ?? {})) {
      const workspace = byId.get(id);
      if (!workspace) throw new Error(location + ': mount ' + name + ' names an unknown workspace ' + id);
      if (stage.behavior.manifest.mounts[name].edit && workspace.editors === 'none') {
        throw new Error(location + ': mount ' + name + ' may edit files, but workspace ' + id + ' has editors: none');
      }
    }
    for (const [key, value] of Object.entries(stage.behavior?.with ?? {})) {
      if (!isStateRef(value)) continue;
      const workspace = byId.get(value.state);
      if (!workspace) throw new Error(location + ': with.' + key + ' reads an unknown workspace ' + value.state);
      if (!workspace.state.some(({ file }) => file === value.file)) throw new Error(location + ': with.' + key + ' names no state file ' + value.file + ' of ' + value.state);
      checkReference({ path: value.path }, location + ': with.' + key);
    }
    for (const { id } of stage.writeBack ?? []) {
      const workspace = byId.get(id);
      if (stage.kind === 'scope') throw new Error(location + ': writeBack belongs on a leaf stage');
      if (parent?.parallel) throw new Error(location + ': a write-back stage cannot sit inside a parallel scope');
      if (workspace.write === 'read') throw new Error(location + ': workspace ' + id + ' is write: read');
      if (workspace.write === 'auto' && workspace.writeBack.at !== stage.id) {
        throw new Error(location + ': workspace ' + id + ' writes back at ' + workspace.writeBack.at + ', not here');
      }
      if (workspace.write === 'gate') {
        if (!stage.gates?.some(unconditional)) throw new Error(location + ': a gate write-back stage needs an unconditional gate');
        if (!stage.rejectTo) throw new Error(location + ': a gate write-back stage needs x-blackarc.rejectTo');
      }
      writers.set(id, [...(writers.get(id) ?? []), stage.id]);
    }
  }
  for (const workspace of declared) {
    const found = writers.get(workspace.id) ?? [];
    if (workspace.write === 'gate' && found.length !== 1) {
      throw new Error('factory.yaml: workspace ' + workspace.id + ' (write: gate) needs exactly one write-back stage');
    }
    if (workspace.write === 'auto' && workspace.writeBack.at !== 'end') {
      const stage = stages.find(({ id }) => id === workspace.writeBack.at);
      if (!stage || stage.kind === 'scope') throw new Error('factory.yaml: workspace ' + workspace.id + ' writes back at an unknown stage ' + workspace.writeBack.at);
      if (stages.find(({ id }) => id === stage.parentId)?.parallel) throw new Error('Stage ' + stage.id + ': a write-back stage cannot sit inside a parallel scope');
      if (!found.length) stage.writeBack = [...(stage.writeBack ?? []), { id: workspace.id }];
    }
    if (workspace.write === 'auto' && workspace.writeBack.at === 'end' && found.length) {
      throw new Error('factory.yaml: workspace ' + workspace.id + ' writes back at end; no stage lists it in writeBack');
    }
  }
}
