# Film Post-Processing Pipeline & LUT Grading Reference

This reference details the mathematical formulation of chromatic aberration, 3D LUT sampling, and tone mapping passes.

## 1. Chromatic Aberration Formulation

Lens fringing results from wavelength-dependent refractive indices. Red wavelengths bend less than blue wavelengths.

### Screen-Space Offset Mapping
For fragment coordinate $\mathbf{u} \in [0, 1]^2$ with center $\mathbf{c} = (0.5, 0.5)$:

$$\mathbf{d} = \mathbf{u} - \mathbf{c}$$
$$\mathbf{u}_R = \mathbf{u} + \mathbf{d} \cdot k_{\text{distortion}}$$
$$\mathbf{u}_G = \mathbf{u}$$
$$\mathbf{u}_B = \mathbf{u} - \mathbf{d} \cdot k_{\text{distortion}}$$

Fragment sample:
$$C_{\text{final}} = \begin{bmatrix} T_R(\mathbf{u}_R) \\ T_G(\mathbf{u}_G) \\ T_B(\mathbf{u}_B) \end{bmatrix}$$

---

## 2. 3D LUT Cube Sampling

A $32 \times 32 \times 32$ or $64 \times 64 \times 64$ 3D LUT provides trilinear volumetric color remapping:

$$C_{\text{out}} = \text{LUT}_{3\text{D}}(R_{\text{in}}, G_{\text{in}}, B_{\text{in}})$$

### Trilinear Interpolation Equation
Given lattice coordinates $(r_0, g_0, b_0)$ and fractional weights $(\Delta r, \Delta g, \Delta b)$:

$$V = \sum_{i=0}^1 \sum_{j=0}^1 \sum_{k=0}^1 \omega_{ijk} \cdot \text{Lattice}[r_0+i, g_0+j, b_0+k]$$
$$\omega_{ijk} = (1 - \Delta r)^{1-i} \Delta r^i \cdot (1 - \Delta g)^{1-j} \Delta g^j \cdot (1 - \Delta b)^{1-k} \Delta b^k$$

---

## 3. Render Pass Order Invariant

The terminal pass of the `EffectComposer` chain must handle color space conversion:

```
[Scene Graph] 
      │
      ▼
1. RenderPass (RGB Linear Space)
      │
      ▼
2. SelectiveBloomPass (High Dynamic Range Highlights)
      │
      ▼
3. Lens Distortions (Chromatic Aberration, Vignette)
      │
      ▼
4. Color Grading (3D LUT Remap)
      │
      ▼
5. OutputPass / ToneMapping (ACESFilmic / AgX -> sRGB Display Buffer)
```
