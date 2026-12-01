import assert from 'node:assert/strict'
import test from 'node:test'
import { recoveryOptions, startRecovery } from './discovery_recovery.mjs'

test('binds the Pod interface rather than a changing DHCP address', () => {
  const options = recoveryOptions({})
  assert.deepEqual(options.responder, { interface: 'wlan0' })
  assert.equal(options.service.hostname, 'sleepypod')
  assert.equal(options.service.port, 3000)
  assert.equal(options.service.txt.wsPort, '3001')
  assert.equal(options.service.type, 'sleepypod')
})

test('supports another interface and validates ports', () => {
  const options = recoveryOptions({ SLEEPYPOD_DISCOVERY_INTERFACE: 'eth0', PORT: '4300', PIEZO_WS_PORT: '4301' })
  assert.deepEqual(options.responder, { interface: 'eth0' })
  assert.equal(options.service.port, 4300)
  for (const port of ['0', '65536', 'NaN', '1.5']) assert.throws(() => recoveryOptions({ PORT: port }))
  assert.throws(() => recoveryOptions({ SLEEPYPOD_DISCOVERY_INTERFACE: 'wlan0\nanything' }))
})

test('startup and repeated shutdown own exactly one service and responder', async () => {
  const calls = []
  const stop = await startRecovery((options) => {
    calls.push(options)
    return {
      createService: (options) => {
        calls.push(options.type)
        return { advertise: async () => calls.push('advertise'), destroy: async () => calls.push('destroy') }
      },
      shutdown: async () => calls.push('shutdown'),
    }
  }, {})
  await Promise.all([stop(), stop()])
  assert.deepEqual(calls, [{ interface: 'wlan0' }, 'sleepypod', 'advertise', 'destroy', 'shutdown'])
})

test('startup failure releases resources and propagates the original error', async () => {
  const failure = new Error('network unavailable')
  let destroyed = false
  let shutdown = false
  await assert.rejects(startRecovery(() => ({
    createService: () => ({
      advertise: async () => { throw failure },
      destroy: async () => {
        destroyed = true
        throw new Error('withdrawal unavailable')
      },
    }),
    shutdown: async () => { shutdown = true },
  }), {}), error => error === failure)
  assert.equal(destroyed, true)
  assert.equal(shutdown, true)
})
