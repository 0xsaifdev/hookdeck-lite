import { expect, test } from 'vitest'
import { resolveDestination, validateDestination } from './url.ts'

test('destination URLs exclude special-use networks and malformed or unsafe addresses', async () => {
  for (const host of ['localhost', '127.0.0.1', '2130706433', '0x7f000001', '127.1', '0.0.0.0',
    '10.1.1.1', '172.31.255.255', '192.168.0.1', '169.254.169.254', '100.64.0.1', '224.0.0.1',
    '168.63.129.16', '[::]', '[::1]', '[fe80::1]', '[fd00::1]', '[::ffff:127.0.0.1]', '[2001:db8::1]',
    '[64:ff9b::a00:1]', '[2002:7f00:1::]', '[ff02::1]', 'service.internal', 'abc.local']) {
    expect(await validateDestination('https://' + host, true, async () => ['8.8.8.8']), host).toBeNull()
  }
  for (const url of ['file:///tmp', 'https://user:pass@8.8.8.8', 'https://8.8.8.8#x', 'bogus', 'http://8.8.8.8']) {
    expect(await validateDestination(url, false)).toBeNull()
  }
  expect(await validateDestination('http://8.8.8.8', true)).toBe('http://8.8.8.8/')
  expect(await validateDestination('https://[2606:4700:4700::1111]/', false)).toBeTruthy()
})

test('all DNS results must be public and resolution failures fail closed', async () => {
  const url = 'https://hooks.example.org/path?a=b'
  expect(await validateDestination(url, false, async () => ['8.8.8.8', '::1'])).toBeNull()
  expect(await validateDestination(url, false, async () => ['8.8.8.8', '10.0.0.1'])).toBeNull()
  expect(await validateDestination(url, false, async () => [])).toBeNull()
  expect(await validateDestination(url, false, async () => { throw new Error('DNS') })).toBeNull()
  expect(await validateDestination(url, false, async () => ['8.8.8.8', '2606:4700:4700::1111'])).toBe(url)
})

test('a public URL that rebinds to loopback is blocked on the next resolution', async () => {
  const host = 'https://receiver.example.org/events'
  const answers = ['8.8.8.8', '127.0.0.1']
  const resolve = async () => [answers.shift()!]
  expect(await validateDestination(host, false, resolve)).toBe(host)
  expect(await resolveDestination(host, false, resolve)).toBeNull()
})
