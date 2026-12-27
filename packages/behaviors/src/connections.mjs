// The host side of a behavior's plan phase. Code decides which calls to make; the host checks
// every request, then makes the calls with the token it already holds. The container never sees
// the network or a secret value. One plan round per stage, at most 50 calls.
import { bindHttpTools } from '../../http-tools/src/index.mjs'
import { networkAllows } from '../../factory-policy/src/index.mjs'

export const callLimit = 50

// sent: answers already received for some keys (a write journal); those calls are not made again.
// onResponse(key, response, responses) runs after each call, so a write is journaled one call at a time.
export async function callConnections({ behavior, plan, httpTools, network = [], signal, sent = {}, onResponse }) {
  if (!Array.isArray(plan)) throw new Error(behavior.id + ': the plan must be a list of requests')
  if (plan.length > callLimit) throw new Error(behavior.id + ': a plan may make at most ' + callLimit + ' calls')
  const bound = new Map()
  // Check every request before making any call.
  for (const { key, tool, args } of plan) {
    if (!behavior.connections.includes(tool)) throw new Error(behavior.id + ': tool ' + tool + ' is not in its connections')
    const registered = httpTools?.get(tool)
    if (!registered) throw new Error(behavior.id + ': host tool ' + tool + ' is not registered')
    if (!registered.valid(args)) throw new Error(behavior.id + ': request ' + key + ' does not match the ' + tool + ' schema')
    if (!networkAllows(network, registered.url.href)) {
      throw new Error(behavior.id + ': the network policy denies ' + registered.url.hostname + ' for ' + tool)
    }
    if (!bound.has(tool)) bound.set(tool, bindHttpTools(httpTools, [tool])[0])
  }
  const responses = {}
  let calls = 0
  for (const { key, tool, args } of plan) {
    if (Object.hasOwn(sent, key)) {
      responses[key] = sent[key]
      continue
    }
    signal?.throwIfAborted()
    // bindHttpTools redacts the token from the response text before it leaves this function.
    responses[key] = JSON.parse(await bound.get(tool).execute(args, signal))
    calls++
    onResponse?.(key, responses[key], responses)
  }
  return { responses, calls }
}
