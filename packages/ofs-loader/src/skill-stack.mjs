// Skill stacks in a worker (x-blackarc.stack). The exported files are plain OFS skills; this only
// checks them against the header `stack export` wrote and puts them in rank order, header first.
import { createHash } from 'node:crypto';

export const stackLayers = ['task', 'clean', 'voice', 'register', 'brand', 'format'];
const phases = { write: ['task', 'brand', 'format'], edit: ['clean', 'voice', 'register'], all: stackLayers };
const stackName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m;

export function checkStackLine(value, file) {
  const phase = value?.phase ?? 'all';
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.use !== 'string' || !stackName.test(value.use) ||
      !Object.hasOwn(phases, phase) || Object.keys(value).some((key) => !['use', 'phase'].includes(key))) {
    throw new Error(file + ': x-blackarc.stack needs use (a stack name) and phase (write, edit or all)');
  }
  return { use: value.use, phase };
}

function exportHeader(skill, parseYaml) {
  const match = frontmatter.exec(skill.content);
  if (match?.index !== 0) return undefined;
  return parseYaml(match[1], skill.path)?.['x-blackarc']?.stackExport;
}

// skills: the worker's own skills; base: the worker skills folder, such as workers/editor/skills.
export async function orderStackSkills({ line, skills, base, file, read, parseYaml }) {
  const { use, phase } = line;
  const headers = skills.map((skill) => [skill, exportHeader(skill, parseYaml)]).filter(([, value]) => value?.stack === use);
  if (headers.length !== 1) throw new Error(file + ': stack ' + use + (headers.length ? ' has more than one exported header' : ' has no exported header in ' + base));
  const [[headerSkill, header]] = headers;
  if (header.phase !== phase) throw new Error(headerSkill.path + ': stack ' + use + ' was exported for phase ' + header.phase + ', not ' + phase);
  if (!Array.isArray(header.files) || !header.files.length || header.files.length > stackLayers.length) {
    throw new Error(headerSkill.path + ': stackExport.files must list 1 to ' + stackLayers.length + ' files');
  }
  const seen = new Set();
  const stacked = [];
  for (const entry of header.files) {
    const path = base + '/' + entry?.path;
    if (typeof entry?.path !== 'string' || !/^(?:[\w.-]+\/)+SKILL\.md$/.test(entry.path) || entry.path.split('/').includes('..') ||
        typeof entry.digest !== 'string' || !stackLayers.includes(entry.layer)) {
      throw new Error(headerSkill.path + ': each stack file needs a path under the skills folder, a layer and a digest');
    }
    if (!phases[phase].includes(entry.layer)) throw new Error(path + ': layer ' + entry.layer + ' is not part of phase ' + phase);
    if (seen.has(entry.layer)) throw new Error(headerSkill.path + ': stack ' + use + ' lists two ' + entry.layer + ' files');
    seen.add(entry.layer);
    const skill = skills.find((item) => item.path === path);
    if (!skill) throw new Error(path + ': listed in stack ' + use + ' but missing');
    const digest = createHash('sha256').update(await read(path)).digest('hex');
    if (digest !== entry.digest) throw new Error(path + ': changed since the stack was exported (run stack export again)');
    stacked.push([stackLayers.indexOf(entry.layer), skill]);
  }
  stacked.sort(([left], [right]) => left - right);
  const ordered = [headerSkill, ...stacked.map(([, skill]) => skill)];
  return {
    stack: { use, phase, version: header.version, layers: stacked.map(([rank]) => stackLayers[rank]) },
    skills: [...ordered, ...skills.filter((skill) => !ordered.includes(skill))],
  };
}
