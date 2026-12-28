// The run side of persistent workspaces: binding checks at create, pins, worker tools, behavior mounts,
// and the write-back points (a gate approval, an auto stage, the end of the run).
import { modeRank } from '../../../../packages/workspaces/src/index.mjs'

// At thread create: every declared workspace is bound on the host, the host ceiling covers the mode,
// and a worker stage that reads a provider-limited workspace runs on one of those model profiles.
export function checkWorkspaceBindings(definition, blueprint, config, modelSelection = {}) {
  for (const workspace of definition.workspaces ?? []) {
    const binding = config.workspaces?.get(workspace.id)
    if (!binding) throw new Error('Bind workspace ' + workspace.id + ' in BSF_WORKSPACES before running this factory')
    if (modeRank(workspace.write) > modeRank(binding.write)) {
      throw new Error('Workspace ' + workspace.id + ' needs write: ' + workspace.write + ', but the host allows only ' + binding.write)
    }
  }
  for (const stage of blueprint.stages ?? []) {
    for (const { id } of stage.workspaces ?? []) {
      const providers = config.workspaces?.get(id)?.providers
      const provider = modelSelection[stage.worker]?.provider
      if (providers && provider && !providers.includes(provider)) {
        throw new Error('Stage ' + stage.id + ' reads workspace ' + id + ', which the host limits to model profiles ' + providers.join(', '))
      }
    }
  }
}
