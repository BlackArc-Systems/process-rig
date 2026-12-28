import { BlockList, isIP } from 'node:net'

const privateRanges = new BlockList()
for (const [address, prefix] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['100.64.0.0', 10], ['0.0.0.0', 8]]) privateRanges.addSubnet(address, prefix, 'ipv4')
for (const [address, prefix] of [['::1', 128], ['::', 128], ['fc00::', 7], ['fe80::', 10]]) privateRanges.addSubnet(address, prefix, 'ipv6')

const plainHost = (hostname) => hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()

/** A loopback, private-network, link-local or tailnet IP address. */
export function privateAddress(address) {
  const version = isIP(address)
  return Boolean(version) && privateRanges.check(address, version === 6 ? 'ipv6' : 'ipv4')
}

/** A host on this machine, a private network or a tailnet, by address or by name. */
export function privateHost(hostname) {
  const host = plainHost(hostname)
  if (isIP(host)) return privateAddress(host)
  return !host.includes('.') || /\.(?:ts\.net|local|localhost|internal|lan|home\.arpa)$/.test(host)
}

/** Plain HTTP is fine for a model server on this machine, the local network or a tailnet, which encrypts it. */
export function plainHttpAllowed(hostname) {
  const host = plainHost(hostname)
  return host.startsWith('169.254.') ? false : privateHost(host)
}
