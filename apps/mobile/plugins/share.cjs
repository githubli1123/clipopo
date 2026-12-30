const { withEntitlementsPlist, withXcodeProject } = require('expo/config-plugins');
const name = 'ClipopoShareExtension';
const folder = '../modules/clipopo-share/ios/';
const group = 'group.com.clipopo.mobile';

module.exports = function withShare(config) {
  const bundleId = config.ios.bundleIdentifier + '.share';
  const entitlements = { 'com.apple.security.application-groups': [group] };
  config = withEntitlementsPlist(config, (mod) => {
    Object.assign(mod.modResults, entitlements);
    return mod;
  });
  return withXcodeProject(config, (mod) => {
    const p = mod.modResults;
    if (p.pbxTargetByName(name)) return mod;
    const objects = p.hash.project.objects;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    const target = p.addTarget(name, 'app_extension', name, bundleId);
    const sources = ['ShareStore.swift', 'ShareTransfer.swift', 'Extension/ShareController.swift'];
    p.addBuildPhase(
      sources.map((f) => folder + f),
      'PBXSourcesBuildPhase',
      'Sources',
      target.uuid,
    );
    const list = objects.XCConfigurationList[target.pbxNativeTarget.buildConfigurationList];
    for (const { value } of list.buildConfigurations) {
      Object.assign(objects.XCBuildConfiguration[value].buildSettings, {
        APPLICATION_EXTENSION_API_ONLY: 'YES',
        INFOPLIST_FILE: folder + 'Extension/Info.plist',
        CODE_SIGN_ENTITLEMENTS: folder + 'Extension/Share.entitlements',
        CURRENT_PROJECT_VERSION: config.ios.buildNumber ?? '1',
        MARKETING_VERSION: config.version,
        IPHONEOS_DEPLOYMENT_TARGET: '16.4',
        TARGETED_DEVICE_FAMILY: '"1,2"',
        SWIFT_VERSION: '5.0',
      });
    }
    return mod;
  });
};
