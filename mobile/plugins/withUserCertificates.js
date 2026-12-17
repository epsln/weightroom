// Lets the Android app trust user-installed CA certificates, such as the root
// certificate of Caddy's internal CA (WEIGHTROOM_TLS=internal), and allows explicit
// http:// self-hosted servers on trusted networks. Android 7+ apps only trust system
// CAs by default. iOS trusts a profile-installed CA once it is enabled under
// Settings > General > About > Certificate Trust Settings.
const fs = require('fs/promises')
const path = require('path')
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins')

const xml = (cleartext) => `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="${cleartext}">
    <trust-anchors>
      <certificates src="system" />
      <certificates src="user" />
    </trust-anchors>
  </base-config>
</network-security-config>
`

module.exports = function withUserCertificates(config) {
  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      // Explicit http:// self-hosted servers are supported on trusted networks, and the Metro dev server needs HTTP too.
      for (const [variant, cleartext] of [['main', true], ['debug', true]]) {
        const dir = path.join(cfg.modRequest.platformProjectRoot, `app/src/${variant}/res/xml`)
        await fs.mkdir(dir, { recursive: true })
        await fs.writeFile(path.join(dir, 'network_security_config.xml'), xml(cleartext))
      }
      return cfg
    },
  ])
  return withAndroidManifest(config, (cfg) => {
    const app = cfg.modResults.manifest.application?.[0]
    if (app) app.$['android:networkSecurityConfig'] = '@xml/network_security_config'
    return cfg
  })
}
