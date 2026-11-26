---
name: threlte-cinematic-camera-director
description: Dynamic cinematic camera rigs and director systems for Threlte v8 and Svelte 5. CatmullRom splines, tracking rails, Dutch angles, whip-pans, speed ramping, depth-of-field, and anamorphic letterboxing.
version: 1.0.0
author: andycungkrinx91 <andy.silva270114@gmail.com>
category: 3d-graphics
tags: [threlte, svelte5, threejs, yamanaka, jonin, cinematic, camera, rails]
---

# Threlte Cinematic Camera Director Standard Operating Procedure

This skill provides cinematic camera control, smooth spline interpolation, focal point tracking, whip-pans, trauma shake, and filmic framing in Threlte v8 and Svelte 5.

## Architecture Alignment

- **Archetype**: `@yamanaka` (Generative 3D & Spatial Subsystem) & `@jonin` (UI & Motion Direction)
- **Framework Target**: Threlte v8 (`@threlte/core`), Svelte 5 (`^5.59.1`), Three.js (`r174+`)
- **Key Capabilities**:
  1. Smooth continuous camera motion along 3D Catmull-Rom splines.
  2. Damped LookAt focal tracking with lead-target extrapolation.
  3. Action cinematics: Dutch tilt angles, whip-pan velocity ramping, and trauma-based screen shake.
  4. Anamorphic letterbox aspect ratio constraints (2.39:1, 16:9, 4:3).

---

## 1. Spline Rails & Motion Rig

Camera motion should follow cubic splines to prevent abrupt angular velocity spikes.

### Rail Controller Pattern
```svelte
<script>
  import { T, useTask, useThrelte } from '@threlte/core';
  import * as THREE from 'three';

  let { waypoints = [], duration = 8.0, lookAtTarget = [0, 0, 0], active = true } = $props();
  const { camera } = useThrelte();

  // Create smooth CatmullRom spline curve
  const curve = new THREE.CatmullRomCurve3(
    waypoints.map(p => new THREE.Vector3(...p))
  );

  let progress = $state(0);
  const targetVec = new THREE.Vector3(...lookAtTarget);
  const currentLookAt = new THREE.Vector3(...lookAtTarget);

  useTask((delta) => {
    if (!active || !$camera) return;

    progress = (progress + (delta / duration)) % 1.0;
    
    // Position along spline
    const camPos = curve.getPointAt(progress);
    $camera.position.copy(camPos);

    // Smooth focal target tracking using exponential damping
    currentLookAt.lerp(targetVec, 1.0 - Math.exp(-6.0 * delta));
    $camera.lookAt(currentLookAt);
  });
</script>
```

---

## 2. Action Cinematics & Dutch Angles

### Dutch Tilt (Camera Roll)
Apply camera rotation about the local optical axis ($Z$) without distorting spline tracking:
```javascript
export function applyDutchAngle(camera, angleDegrees) {
  const rad = angleDegrees * (Math.PI / 180);
  camera.rotateZ(rad);
}
```

### Whip-Pan Transition
To execute an anime-style instant whip-pan between two subjects:
```javascript
export function whipPan(progress, startRot, endRot) {
  // Extreme quintic ease-in-out curve
  const t = progress < 0.5
    ? 16 * Math.pow(progress, 5)
    : 1 - Math.pow(-2 * progress + 2, 5) / 2;
  
  return THREE.MathUtils.lerp(startRot, endRot, t);
}
```

---

## 3. Trauma-Based Screen Shake

Linear random shake looks robotic. High-impact anime cinematics use decaying quadratic trauma:
$$\text{Shake} = \text{Trauma}^2 \times \text{Noise}(t)$$

```javascript
export class CameraTraumaDirector {
  constructor() {
    this.trauma = 0.0;
    this.decayRate = 1.2; // Per second
  }

  addTrauma(amount) {
    this.trauma = Math.min(1.0, this.trauma + amount);
  }

  update(delta, time) {
    if (this.trauma <= 0.001) {
      this.trauma = 0.0;
      return { x: 0, y: 0, roll: 0 };
    }

    const shake = this.trauma * this.trauma;
    this.trauma = Math.max(0.0, this.trauma - this.decayRate * delta);

    return {
      x: shake * Math.sin(time * 35.0) * 0.15,
      y: shake * Math.cos(time * 42.0) * 0.15,
      roll: shake * Math.sin(time * 28.0) * 0.05
    };
  }
}
```

---

## 4. Director Control Script Verification

Run `node scripts/test_camera_rig.js` to verify spline smoothness, tangent calculation, and zero NaN values along arbitrary trajectory paths.
