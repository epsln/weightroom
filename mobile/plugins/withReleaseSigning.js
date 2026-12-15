// Generated Android files are not tracked: configure signing through a CNG plugin.
const { withAppBuildGradle } = require('expo/config-plugins')

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    const marker = 'signingConfigs {'
    if (!cfg.modResults.contents.includes(marker)) throw new Error('Android signingConfigs block not found')
    cfg.modResults.contents = cfg.modResults.contents.replace(marker, `${marker}
        release {
            if (System.getenv('WEIGHTROOM_KEYSTORE')) {
                storeFile file(System.getenv('WEIGHTROOM_KEYSTORE'))
                storePassword System.getenv('WEIGHTROOM_STORE_PASSWORD')
                keyAlias System.getenv('WEIGHTROOM_KEY_ALIAS')
                keyPassword System.getenv('WEIGHTROOM_KEY_PASSWORD')
            }
        }`)
    cfg.modResults.contents = cfg.modResults.contents.replace(
      'signingConfig signingConfigs.debug\n            def enableShrinkResources',
      `signingConfig System.getenv('WEIGHTROOM_KEYSTORE') ? signingConfigs.release : signingConfigs.debug
            def enableShrinkResources`,
    )
    if (!cfg.modResults.contents.includes('signingConfig System.getenv')) throw new Error('Android release buildType signing block not found')
    return cfg
  })
}
