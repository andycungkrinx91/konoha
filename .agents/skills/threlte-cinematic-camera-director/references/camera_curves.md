# Spline Curves & Cinematic Math Reference

This reference details the mathematics of Catmull-Rom splines, Frenet-Serret frames, and velocity damping for 3D camera directors.

## 1. Catmull-Rom Cubic Spline Formulation

Given control points $\mathbf{P}_0, \mathbf{P}_1, \mathbf{P}_2, \mathbf{P}_3$, the interpolated position $\mathbf{C}(t)$ for $t \in [0, 1]$ between $\mathbf{P}_1$ and $\mathbf{P}_2$ is:

$$\mathbf{C}(t) = \frac{1}{2} \begin{bmatrix} 1 & t & t^2 & t^3 \end{bmatrix} \begin{bmatrix} 0 & 2 & 0 & 0 \\ -1 & 0 & 1 & 0 \\ 2 & -5 & 4 & -1 \\ -1 & 3 & -3 & 1 \end{bmatrix} \begin{bmatrix} \mathbf{P}_0 \\ \mathbf{P}_1 \\ \mathbf{P}_2 \\ \mathbf{P}_3 \end{bmatrix}$$

### Tangent Vector & Speed Ramping
The first derivative provides instantaneous camera velocity:
$$\mathbf{C}'(t) = \frac{1}{2} \begin{bmatrix} 0 & 1 & 2t & 3t^2 \end{bmatrix} \mathbf{M} \mathbf{P}$$

Normalizing $\mathbf{T}(t) = \frac{\mathbf{C}'(t)}{\|\mathbf{C}'(t)\|}$ gives the forward optical tangent.

---

## 2. Dynamic Framing & Aspect Ratios

Cinematic framing restricts the viewport to standardized theatrical ratios:

- **2.39:1 (Anamorphic Panavision)**: Standard for blockbuster action and dramatic anime battles.
- **1.85:1 (Flat / Theatrical Wide)**: Standard cinematic release format.
- **16:9 (1.78:1 HD / Web)**: Native display aspect.
- **4:3 (1.33:1 Academy / Retro Anime)**: Classic 90s anime aesthetic (Evangelion, Bebop).

### Frustum Vertical FOV Adjustment
When fitting an object of height $H$ at distance $D$:
$$\text{FOV}_v = 2 \cdot \arctan\left(\frac{H}{2D}\right)$$

When fitting an object of width $W$ across horizontal frustum:
$$\text{FOV}_h = 2 \cdot \arctan\left(\frac{W}{2D}\right)$$
$$\tan\left(\frac{\text{FOV}_v}{2}\right) = \frac{\tan(\text{FOV}_h / 2)}{\text{aspect}}$$

---

## 3. Depth-of-Field Circle of Confusion (CoC)

For cinematic macro and portrait closeups, compute the circle of confusion diameter $c$:

$$c = \frac{|S - D|}{D} \cdot \frac{f^2}{N \cdot (S - f)}$$

where:
- $S$ is focal subject distance.
- $D$ is object distance from lens.
- $f$ is lens focal length (e.g. 50mm, 85mm).
- $N$ is lens f-number (e.g. f/1.4, f/2.8).
