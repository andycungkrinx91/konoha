'use strict';

/**
 * Phase 4B-3 extracted @konoha/kernel module manifest for test_monorepo_layer_packages.
 */
function buildPhase4b3KernelSpecs(kernelDist) {
  const k = (srcRel, nsKey, expectedKeys, extra = {}) => ({
    srcRel,
    pkgName: '@konoha/kernel',
    pkgDist: kernelDist,
    pkgSelect: (pkg) => pkg[nsKey],
    expectedKeys,
    ...extra
  });

  return [
  ];
}

module.exports = { buildPhase4b3KernelSpecs };
