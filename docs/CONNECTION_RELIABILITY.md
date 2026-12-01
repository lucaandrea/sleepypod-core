# Remembered local connections

Owner browser sessions now last 30 days. The connection gate checks the cookie on
open, focus, and every 30 seconds. During its last seven days, an authorized,
same-origin PUT renews it without retaining the owner key in browser storage.
Expired sessions still require the key. Explicit sign-out, key rotation, and
personal-account boundaries continue to apply; scoped renewal compares the
persisted browser revision before replacing its session.

## Retained-controller discovery

`scripts/deployment/discovery_recovery.mjs` is an independent responder for older
controllers whose discovery code requires unavailable Avahi. Run it with the
installed release's Node executable and absolute application directory. It loads
that release's locked HomeKit ciao dependency, binds `wlan0` by interface name,
and advertises `sleepypod.local:3000` and `_sleepypod._tcp`. Override the interface
with `SLEEPYPOD_DISCOVERY_INTERFACE` for another network adapter. It neither
authenticates clients nor opens the device socket or databases.

Use a dedicated systemd unit with `After=network.target sleepypod.service`,
`Restart=always`, `RestartSec=10`, and the existing `dac` user. Do not depend on
`network-online.target`: the Pod's unrelated wait-online job can remain pending.
Keep its pinned runtime until replacing this service with verified integrated
discovery. Restrict its write access; it needs no persistent writable directory.

Enroll clients explicitly at `http://sleepypod.local:3000` once. Native and ESP32
keys must remain scoped to the enrolled origin; a discovered IP is not permission
to copy a key to another controller. DNS-SD is discovery, not identity proof.
The hostname is local-network access, not remote access over the internet.

## Validation

- Authentication regressions cover persistence across nights, expiry and renewal,
  rotation, duplicate cookies, cross-origin requests, scoped revision conflicts,
  superseded cookies, and sign-out.
- Four standalone responder tests cover interface/port options and lifecycle
  cleanup, including failed advertisement.
- On the retained Pod, a service restart was followed by local name resolution
  and an authenticated capabilities response. Physical clients still need to
  enroll at the stable origin and verify recovery on their own network stacks.
