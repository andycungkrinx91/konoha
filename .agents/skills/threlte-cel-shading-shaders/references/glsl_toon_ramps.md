# GLSL Anime Cel-Shading Ramps & Inverted-Hull Outlines

This reference details mathematical formulations and GLSL implementations for anime cel-shading in Threlte v8 (Three.js r174+) and Svelte 5.

## 1. Stepped Lighting Ramps

Cel-shading replaces continuous Lambertian diffuse lighting with discrete threshold bands.

### Diffuse Dot Product
Standard Lambertian diffuse factor:
$$N \cdot L = \max(\mathbf{n} \cdot \mathbf{l}, 0.0)$$

where:
- $\mathbf{n}$ is normalized surface normal in world/view space.
- $\mathbf{l}$ is normalized vector pointing to light source.

### 2-Band Hard Cut (Manga / Anime Action)
```glsl
float get2BandCel(float NdotL) {
    return step(0.3, NdotL);
}
```

### 3-Band Stepped Ramp (Standard Shonen Anime)
Divided into base shadow, mid-tone, and key highlight:
```glsl
float get3BandCel(float NdotL) {
    if (NdotL > 0.6) return 1.0;
    if (NdotL > 0.2) return 0.65;
    return 0.35;
}
```
Anti-aliased stepped transition using `smoothstep`:
```glsl
float getSmoothed3Band(float NdotL, float feather) {
    float band1 = smoothstep(0.2 - feather, 0.2 + feather, NdotL);
    float band2 = smoothstep(0.6 - feather, 0.6 + feather, NdotL);
    return mix(0.35, mix(0.65, 1.0, band2), band1);
}
```

### 4-Band Studio Ramp (Ghibli / Makoto Shinkai Style)
Adds warm rim reflection and deep ambient occlusion contact shadow:
```glsl
vec3 sample4BandColor(float NdotL, vec3 shadowCol, vec3 midCol, vec3 keyCol, vec3 rimCol) {
    float t0 = smoothstep(0.05, 0.12, NdotL);
    float t1 = smoothstep(0.35, 0.45, NdotL);
    float t2 = smoothstep(0.75, 0.85, NdotL);
    vec3 c = mix(shadowCol, midCol, t0);
    c = mix(c, keyCol, t1);
    c = mix(c, rimCol, t2);
    return c;
}
```

---

## 2. Inverted-Hull Ink Outline Pass

The inverted-hull technique renders mesh backfaces extruded along normal vectors with constant screen-space or world-space thickness.

### Vertex Shader Extrusion
```glsl
uniform float uOutlineWidth;
uniform vec3 uOutlineColor;

void main() {
    vec3 transformed = position + normal * uOutlineWidth;
    vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
    gl_Position = projectionMatrix * mvPosition;
}
```

### Screen-Space Perspective Compensation
To maintain constant pixel thickness regardless of camera distance:
```glsl
void main() {
    vec4 clipPosition = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vec3 clipNormal = mat3(projectionMatrix) * (mat3(modelViewMatrix) * normal);
    
    vec2 ndcOffset = normalize(clipNormal.xy) * (uOutlineWidth / 1000.0) * clipPosition.w;
    clipPosition.xy += ndcOffset;
    
    gl_Position = clipPosition;
}
```

### Three.js Material Configuration
```javascript
import * as THREE from 'three';

export const outlineMaterial = new THREE.ShaderMaterial({
  vertexShader: outlineVertexShader,
  fragmentShader: `
    uniform vec3 uOutlineColor;
    void main() {
      gl_FragColor = vec4(uOutlineColor, 1.0);
    }
  `,
  uniforms: {
    uOutlineWidth: { value: 0.02 },
    uOutlineColor: { value: new THREE.Color(0x111118) }
  },
  side: THREE.BackSide,
  depthWrite: true,
  depthTest: true
});
```

---

## 3. Rim Lighting & Specular Quantization

### Anime Specular Glint
Specular reflection must not exhibit smooth blinn-phong gradients; it forms sharp geometric circles or stars:
```glsl
float getAnimeSpecular(vec3 normal, vec3 viewDir, vec3 lightDir, float glossiness) {
    vec3 halfVec = normalize(lightDir + viewDir);
    float NdotH = max(dot(normal, halfVec), 0.0);
    float spec = pow(NdotH, glossiness);
    return step(0.85, spec);
}
```

### Rim Light (Chakra / Atmosphere Silhouette)
```glsl
float getRimIntensity(vec3 normal, vec3 viewDir, float power) {
    float rim = 1.0 - max(dot(viewDir, normal), 0.0);
    return smoothstep(0.6, 0.95, pow(rim, power));
}
```
