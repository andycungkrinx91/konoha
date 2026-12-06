"""Unit tests for Blender worker PBR materials, texture resolution, and light aim."""

import os
import tempfile
import unittest

import _fake_bpy_harness as harness  # noqa: E402
from blender_worker_materials import (  # noqa: E402
    build_principled_material,
    node_material_spec,
    resolve_texture_size,
)
from blender_worker_views import step_materials, step_studio  # noqa: E402


class _FakeSocket:
    def __init__(self, name):
        self.name = name
        self.default_value = None
        self.is_linked = False


class _FakeNode:
    def __init__(self, node_type):
        self.type = node_type
        self.image = None
        self.inputs = {
            name: _FakeSocket(name)
            for name in (
                "Base Color",
                "Metallic",
                "Roughness",
                "Sheen Weight",
                "Sheen Roughness",
                "Sheen Tint",
                "Coat Weight",
                "Coat Roughness",
                "Transmission Weight",
                "IOR",
                "Alpha",
                "Subsurface Weight",
                "Emission Color",
                "Emission Strength",
                "Normal",
                "Surface",
            )
        }
        self.outputs = {
            name: _FakeSocket(name) for name in ("BSDF", "Color", "Normal")
        }


class _FakeNodeList(list):
    def new(self, shader_type):
        mapping = {
            "ShaderNodeBsdfPrincipled": "BSDF_PRINCIPLED",
            "ShaderNodeOutputMaterial": "OUTPUT_MATERIAL",
            "ShaderNodeTexImage": "TEX_IMAGE",
        }
        node = _FakeNode(mapping.get(shader_type, shader_type))
        self.append(node)
        return node


class _FakeLinks(list):
    def new(self, src, dst):
        dst.is_linked = True
        self.append((src, dst))


class _FakeMaterial:
    def __init__(self, name):
        self.name = name
        self.use_nodes = False
        self.node_tree = type(
            "NT", (), {"nodes": _FakeNodeList(), "links": _FakeLinks()}
        )()


class _FakeMaterialsStore(list):
    def new(self, name):
        mat = _FakeMaterial(name)
        self.append(mat)
        return mat

    def clear(self):
        super().clear()


class _FakeImage:
    def __init__(self, name, width, height, alpha=True):
        self.name = name
        self.size = [width, height]
        self.alpha = alpha
        self.pixels = [0.0] * (width * height * 4)
        self.filepath_raw = ""
        self.file_format = "PNG"

    def save(self):
        with open(self.filepath_raw, "wb") as handle:
            handle.write(b"\x89PNG\r\n\x1a\n")


class _FakeImagesStore(list):
    def new(self, name, width=128, height=128, alpha=True):
        img = _FakeImage(name, width, height, alpha=alpha)
        self.append(img)
        return img


class _FakePoly:
    def __init__(self):
        self.normal = type("N", (), {"x": 0.0, "y": 0.0, "z": 1.0})()
        self.loop_indices = []
        self.material_index = 0


class _FakeMeshObj:
    def __init__(self, name):
        self.name = name
        self.type = "MESH"
        self.bound_box = [(-0.5, -0.5, 0.0), (0.5, 0.5, 1.0)]
        self.matrix_world = type(
            "M", (), {"__matmul__": lambda _s, v: v}
        )()
        self.data = type(
            "D",
            (),
            {
                "materials": _FakeMaterialsStore(),
                "loops": [],
                "uv_layers": type("U", (), {"active": None, "new": lambda *_: None})(),
                "vertices": [],
                "polygons": [_FakePoly()],
                "calc_loop_triangles": staticmethod(lambda: None),
                "loop_triangles": [1, 2],
            },
        )()


class TestBlenderMaterialsAndLighting(unittest.TestCase):
    def setUp(self):
        harness.reset_module_state()
        self.bpy = harness.fresh_bpy()
        self.bpy.data.materials = _FakeMaterialsStore()
        self.bpy.data.images = _FakeImagesStore()

    def test_texture_resolution_and_pbr_sockets(self):
        self.assertEqual(resolve_texture_size({"texture_resolution": 1024}, max_size=512), 512)
        self.assertEqual(resolve_texture_size({"texture_resolution": 256}, max_size=512), 256)
        self.assertEqual(resolve_texture_size({}, default_size=256), 256)

        with tempfile.TemporaryDirectory() as tmp:
            mat = self.bpy.data.materials.new("glass")
            build_principled_material(
                self.bpy,
                mat,
                {
                    "color": "#ffffff",
                    "roughness": 0.05,
                    "metalness": 0.0,
                    "clearcoat": 0.8,
                    "clearcoatRoughness": 0.04,
                    "transmission": 0.95,
                    "ior": 1.52,
                    "opacity": 0.9,
                },
                fur=False,
                mat_index=0,
                tex_dir=tmp,
                tex_size=256,
            )
            bsdf = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
            self.assertAlmostEqual(bsdf.inputs["Transmission Weight"].default_value, 0.95)
            self.assertAlmostEqual(bsdf.inputs["IOR"].default_value, 1.52)
            self.assertAlmostEqual(bsdf.inputs["Coat Roughness"].default_value, 0.04)
            self.assertAlmostEqual(bsdf.inputs["Alpha"].default_value, 0.9)
            self.assertEqual(self.bpy.data.images[-1].size, [256, 256])

    def test_step_materials_avoids_pbr_cache_collision(self):
        obj_ceramic = _FakeMeshObj("visor_ceramic")
        obj_glass = _FakeMeshObj("visor_glass")
        self.bpy.scene.objects.extend([obj_ceramic, obj_glass])
        with tempfile.TemporaryDirectory() as tmp:
            cfg = {
                "final_glb_path": os.path.join(tmp, "model.glb"),
                "texture_resolution": 256,
                "materials": {
                    "visor_ceramic": {"color": "#ffffff", "roughness": 0.05, "metalness": 0.0, "clearcoat": 0.9, "transmission": 0.0},
                    "visor_glass": {"color": "#ffffff", "roughness": 0.05, "metalness": 0.0, "clearcoat": 0.1, "transmission": 0.95, "ior": 1.52},
                },
            }
            res = step_materials(self.bpy, cfg)
            self.assertEqual(res["materials_shaded"], 2)
            self.assertEqual(res["unique_materials"], 2)
            self.assertEqual(res["texture_resolution_applied"], 256)

    def test_node_material_spec_prefix_and_step_studio_aim(self):
        obj = _FakeMeshObj("arm")
        spec = node_material_spec({"materials": {"arm_left": {"color": "#ff0000"}}}, obj)
        self.assertIsNotNone(spec)
        self.assertEqual(spec["color"], "#ff0000")

        self.bpy.scene.objects.append(_FakeMeshObj("hero"))
        step_studio(self.bpy, {"compute_mode": "cpu"}, purpose="intermediate")
        lights = [
            obj for obj in self.bpy.scene.objects
            if getattr(obj, "name", "").startswith("KonohaLight")
        ]
        self.assertGreaterEqual(len(lights), 3)
        self.assertTrue(
            any(any(abs(val) > 1e-3 for val in light.rotation_euler) for light in lights)
        )


if __name__ == "__main__":
    unittest.main()
