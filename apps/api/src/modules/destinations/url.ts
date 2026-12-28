import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

// Conservative special-use exclusions from the IANA IPv4 and IPv6 registries.
const excluded = new BlockList()
for (const subnet of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.31.196.0/24', '192.52.193.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '192.175.48.0/24', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20', '2620:4f:8000::/48',
]) {
  const [address, bits] = subnet.split('/')
  excluded.addSubnet(address!, Number(bits), address!.includes(':') ? 'ipv6' : 'ipv4')
}
excluded.addAddress('168.63.129.16') // Azure platform virtual IP
const globalIPv6 = new BlockList()
globalIPv6.addSubnet('2000::', 3, 'ipv6')

function publicAddress(address: string) {
  if (isIP(address) === 4) return !excluded.check(address)
  return isIP(address) === 6 && !address.includes('%') && globalIPv6.check(address, 'ipv6')
    && !excluded.check(address, 'ipv6')
}

async function resolve(host: string) {
  const results = await lookup(host, { all: true, verbatim: true })
  return results.map(result => result.address)
}

// The worker must resolve again and pin a checked address when opening a socket.
export async function resolveDestination(value: string, allowHttp: boolean, resolver = resolve) {
  if (!/^https?:\/\//i.test(value) || /[\s\\#]/u.test(value)) return null
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.port === '0') return null
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) return null
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(host)) return publicAddress(host) ? { url, address: host } : null
  if (!host.includes('.') || /\.(localhost|local|internal|home\.arpa)$/.test(host)) return null

  let timeout: NodeJS.Timeout | undefined
  try {
    const addresses = await Promise.race([
      resolver(host),
      new Promise<string[]>(resolve => { timeout = setTimeout(() => resolve([]), 2000) }),
    ])
    return addresses.length && addresses.every(publicAddress) ? { url, address: addresses[0]! } : null
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

export async function validateDestination(value: string, allowHttp: boolean, resolver = resolve) {
  return (await resolveDestination(value, allowHttp, resolver))?.url.href ?? null
}
