/** Independent discovery for retained controllers without Avahi. Never opens the DAC or databases. */
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function recoveryOptions(environment) {
  const port = Number(environment.PORT ?? 3000)
  const websocketPort = Number(environment.PIEZO_WS_PORT ?? 3001)
  if (![port, websocketPort].every(value => Number.isInteger(value) && value >= 1 && value <= 65535)) {
    throw new Error('Discovery ports must be between 1 and 65535')
  }
  const networkInterface = environment.SLEEPYPOD_DISCOVERY_INTERFACE ?? 'wlan0'
  if (!/^[a-zA-Z0-9_.:-]+$/.test(networkInterface)) throw new Error('Specify one network interface')
  return {
    responder: { interface: networkInterface },
    service: {
      name: 'SleepyPod recovery', type: 'sleepypod', hostname: 'sleepypod', port,
      txt: { wsPort: String(websocketPort), version: '1.0.0', discovery: 'recovery' },
    },
  }
}

/** Advertise only after ciao confirms it; release the responder on startup or shutdown failure. */
export async function startRecovery(getResponder, environment) {
  const options = recoveryOptions(environment)
  const responder = getResponder(options.responder)
  let service
  let stopping
  const stop = () => stopping ??= (async () => {
    try {
      await service?.destroy()
    }
    finally { await responder.shutdown() }
  })()
  try {
    service = responder.createService(options.service)
    await service.advertise()
    return stop
  }
  catch (error) {
    await stop().catch(() => {})
    throw error
  }
}

async function main() {
  const applicationPath = process.argv[2]
  if (!applicationPath || !isAbsolute(applicationPath)) throw new Error('Supply the installed application directory')
  const applicationRequire = createRequire(join(applicationPath, 'package.json'))
  const homeKitRequire = createRequire(applicationRequire.resolve('hap-nodejs'))
  const { getResponder } = homeKitRequire('@homebridge/ciao')
  const stop = await startRecovery(getResponder, process.env)
  console.log('SleepyPod discovery ready at sleepypod.local')
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      void stop().then(() => process.exit(0), () => process.exit(1))
    })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('SleepyPod discovery failed:', error.message)
    process.exit(1)
  })
}
