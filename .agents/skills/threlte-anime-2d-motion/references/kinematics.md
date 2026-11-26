# 2D Anime Motion Kinematics & Parallax Formulations

## Kinematics Differential Equations
Semi-implicit Euler integration preserves energy and guarantees stability at 60fps / 120fps refresh rates:

$$v_{t+\Delta t} = v_t + a \cdot \Delta t$$
$$x_{t+\Delta t} = x_t + v_{t+\Delta t} \cdot \Delta t$$

### Terminal Velocity Constraints
Air drag coefficient $C_d = 0.08$:
$$v_y = \max(v_y, -V_{\text{terminal}}), \quad V_{\text{terminal}} = 32.0 \, \text{m/s}$$

## Volume-Preserving Squash and Stretch
When an anime sprite hits the ground or initiates a jump, deformation must conserve apparent 2D volume:
$$S_x \cdot S_y = 1.0 \implies S_y = \frac{1.0}{S_x}$$

Damped spring relaxation toward equilibrium $S_0 = 1.0$:
$$F_s = -k \cdot (S - S_0) - c \cdot \dot{S}$$
Typical anime spring constant: $k = 180.0$, damping factor: $c = 14.0$.

## Multi-Plane Parallax Depth Model
Given camera displacement $\Delta X_{\text{cam}}$:
$$\Delta X_{\text{layer}} = \Delta X_{\text{cam}} \cdot \left(1.0 - \frac{|Z_{\text{layer}}|}{Z_{\text{vanishing}}}\right)$$

| Layer Name | Z-Coordinate | Velocity Ratio | Texture Clamp |
|---|---|---|---|
| Deep Sky | -100.0 | 0.05 | RepeatWrapping |
| Distant Peaks | -50.0 | 0.20 | ClampToEdgeWrapping |
| Action Plane | 0.0 | 1.00 | ClampToEdgeWrapping |
| Foreground Foil | +15.0 | 1.40 | ClampToEdgeWrapping |
