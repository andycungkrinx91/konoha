# Anime VFX Physics & Particle Math

This reference details the motion dynamics, integration methods, and blending modes for anime visual effects.

## 1. Particle Motion Integration

### Euler Integration with Drag
Standard velocity update with medium resistance:
$$\mathbf{v}_{t+\Delta t} = \mathbf{v}_t + \mathbf{a}\Delta t - k_{\text{drag}}\mathbf{v}_t\Delta t$$
$$\mathbf{p}_{t+\Delta t} = \mathbf{p}_t + \mathbf{v}_{t+\Delta t}\Delta t$$

where:
- $\mathbf{a}$ is acceleration (gravity, wind, chakra vortex suction).
- $k_{\text{drag}}$ is fluid drag coefficient ($0.05$ for air, $0.25$ for energy field).

---

## 2. Chakra Aura Swirl Field

Aura particles swirl along cylindrical coordinates with angular velocity $\omega$ and upward lift $v_z$:

$$\theta_{t+\Delta t} = \theta_t + \omega \Delta t$$
$$r_{t+\Delta t} = r_0 + A \sin(k_z z + \phi)$$
$$x = r \cos(\theta), \quad y = r \sin(\theta), \quad z = z + v_z \Delta t$$

---

## 3. Expanding Torus Shockwave

When an attack lands, a radial blast wave expands outward with decreasing thickness:

$$R(t) = R_{\max} \cdot \left(1 - (1 - t)^3\right)$$
$$\text{Opacity}(t) = (1 - t)^2$$
$$\text{Width}(t) = W_0 \cdot (1 - 0.5t)$$

for normalized progress $t \in [0, 1]$.

---

## 4. Additive vs Normal Blending

| VFX Type | Three.js Blending | Depth Write | Color Strategy |
| :--- | :--- | :--- | :--- |
| **Chakra Flames** | `THREE.AdditiveBlending` | `false` | High saturation cyan/gold/magenta |
| **Speed Lines** | `THREE.NormalBlending` | `false` | Crisp white `#ffffff` or black ink `#0a0a0f` |
| **Smoke / Dust Puffs** | `THREE.NormalBlending` | `false` | Grayscale with stepped opacity ramp |
| **Shockwave Ring** | `THREE.AdditiveBlending` | `false` | High-emissive bloom trigger |
