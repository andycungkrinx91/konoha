'use strict';

/**
 * Phase 6B extracted @konoha/cli module manifest for test_monorepo_layer_packages.
 */
function buildPhase6bCliSpecs(cliDist) {
  return [
    {
      srcRel: 'splash',
      pkgName: '@konoha/cli',
      pkgDist: cliDist,
      pkgSelect: (pkg) => pkg.splash,
      expectedKeys: ['runSplashScreen'],
      strictIdentity: true
    }
  ];
}

module.exports = { buildPhase6bCliSpecs };
