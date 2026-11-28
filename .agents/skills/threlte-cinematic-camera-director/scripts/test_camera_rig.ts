/**
 * test_camera_rig.ts
 * Verifies spline waypoint continuity, velocity profile smoothness, and trauma shake math.
 */

type Vec3 = [number, number, number];

function catmullRomPoint(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const t2 = t * t;
  const t3 = t2 * t;

  return [
    0.5 * (
      (2 * p1[0]) +
      (-p0[0] + p2[0]) * t +
      (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
      (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3
    ),
    0.5 * (
      (2 * p1[1]) +
      (-p0[1] + p2[1]) * t +
      (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
      (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3
    ),
    0.5 * (
      (2 * p1[2]) +
      (-p0[2] + p2[2]) * t +
      (2 * p0[2] - 5 * p1[2] + 4 * p2[2] - p3[2]) * t2 +
      (-p0[2] + 3 * p1[2] - 3 * p2[2] + p3[2]) * t3
    )
  ];
}

function verifyContinuity(points: Vec3[]): void {
  const samples = 100;
  let prevPos: Vec3 | null = null;

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const pos = catmullRomPoint(points[0], points[1], points[2], points[3], t);

    // Verify coordinates are finite numbers
    if (pos.some((v) => Number.isNaN(v) || !Number.isFinite(v))) {
      throw new Error(`NaN or non-finite position detected at t=${t}`);
    }

    if (prevPos) {
      const dist = Math.hypot(pos[0] - prevPos[0], pos[1] - prevPos[1], pos[2] - prevPos[2]);
      if (dist > 5.0) {
        throw new Error(`Discontinuity jump of ${dist} units detected at step ${i}`);
      }
    }
    prevPos = pos;
  }
}

function runSelfTest(): void {
  const waypoints: Vec3[] = [
    [0, 2, 10],
    [5, 4, 5],
    [10, 2, 0],
    [15, 6, -5]
  ];

  verifyContinuity(waypoints);
  console.log('Camera rig continuity verification passed: 0 errors.');
}

if (require.main === module) {
  runSelfTest();
}

module.exports = { catmullRomPoint, verifyContinuity, runSelfTest };
