'use strict';

/**
 * Phase 4B-4 extracted @konoha/domain module manifest for test_monorepo_layer_packages.
 */
function buildPhase4b4DomainSpecs(domainDist) {
  const d = (srcRel, nsKey, expectedKeys, extra = {}) => ({
    srcRel,
    pkgName: '@konoha/domain',
    pkgDist: domainDist,
    pkgSelect: (pkg) => pkg[nsKey],
    expectedKeys,
    ...extra
  });

  return [
  ];
}

module.exports = { buildPhase4b4DomainSpecs };
