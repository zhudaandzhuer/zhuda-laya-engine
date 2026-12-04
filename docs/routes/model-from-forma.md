# Route: a model built as text with the forma CLI, into a game or a film

A building, a prop or a whole diorama written as Forma-Pipe text by an agent, with no
GUI. forma checks that it is watertight, previews it with its own perspective
renderer and exports a GLB. A small standard-library tool then fixes the GLB for the
engine, and it continues through the inspection and levels of
[model-from-dcc](model-from-dcc.md). Checked from the command line on a Mac up to the
engine's inspector and level tool; the engine has not drawn a forma model yet.

- **Id:** `model-from-forma`
- **Kind:** workflow
- **For:** Building a prop, a building or a diorama from text with the forma CLI instead of a DCC tool: getting forma, writing the model through a generator, passing forma's strict check, previews, export, and preparing the GLB for the engine.
- **Checked on:** macOS (Apple M4), command line only; no engine draw; no phone
- **Status:** checked on an Apple M4 (macOS, Node 26.13.1, Python 3.9), 2026-12-04, with forma 0.4.2 from the fork `zhudaandzhuer/forma-zhuda`, branch `zhuda-shot` (`7c6ba0a`). Two models passed forma's strict check: a floating observatory island of 181,494 triangles and a gazebo prop of 11,160. After `zhuda/glb_smooth.py`, both read `supported` with no diagnostics in the SDK's `inspectGltfAsset`, and `zhuda-laya-lod` made their levels.
- **Reference consumer:** `work/forma-island` in the `zhuda-claude-workstation` folder on that Mac (outside this repository): generator `calc/gen_v2.py`, notes in its `README.md`; the forma fork `zhudaandzhuer/forma-zhuda` (private), branch `zhuda-shot`.
- **Engine version:** 1.18.0 (`def94aa`)

## When to take this route

**Take it for** hard-surface and procedural geometry:

- architecture: domes, arches, balustrades, stairs;
- props and terrain pieces;
- a diorama seen whole.

It fits when an agent has to model without a GUI and wants watertight output that the tool itself has checked.

**Take another route for:**

- characters, skins, animation, sculpted organic shapes and painted textures: [model-from-dcc](model-from-dcc.md) with Blender, or a generated character;
- geometry the engine can build at run time from parameters (boxes, lathes, terrain): [film-as-data](film-as-data.md) or [procedural assets](../procedural-assets.md).

## Tools

- **forma 0.4.2**:
  - A Rust CLI, licensed GPL-3.0-or-later.
  - Taken from the fork `zhudaandzhuer/forma-zhuda`, branch `zhuda-shot`. That is upstream `wrong-nebula/forma` at `8666147`, plus the `forma shot` renderer and the `zhuda/` tools. `main` is an unmodified mirror of upstream.
  - Build: `cargo build --release -p forma-cli`. On an M4 with Rust 1.93 this takes 1–2 minutes and gives a binary of about 2 MB.
  - Set `ZHUDA_FORMA` to the binary or put it on `PATH`.
- **Licence boundary**: forma is GPL and this repository is MIT.
  - Never commit forma's source, binary or WASM here.
  - Never bundle forma into a runtime: call it as an outside program.
  - Its output (GLB, PNG) is not covered by the GPL.
- **Python 3, standard library only**:
  - your generator script;
  - `zhuda/glb_smooth.py` and `zhuda/fprobe.py` from the fork.
- **forma's own help**: `forma spec` prints the language in about 350 tokens. Upstream also ships `forma-mcp`, an MCP server with four tools: eval, inspect, tx and export.
- **Engine**:
  - `inspectGltfAsset` from the SDK (from Node through `dist/sdk/zhuda-laya-engine.cjs`);
  - `zhuda-laya-lod`;
  - the model inspector page ([model-from-dcc](model-from-dcc.md)).

## Steps

1. **Get forma.**
   - Clone the fork's `zhuda-shot` branch, build it, and check that `forma version` prints `forma 0.4.2`.
   - Check: `forma eval --strict` on a one-line script `box(1, 1, 1)` prints `WT=ok NM=0 B=0`.
2. **Write the model through a generator, not by hand.**
   - forma has no loops. Anything repeated (balusters along a curve, stair treads, rock rings, leaf clumps) is computed by a Python script that writes plain Forma-Pipe.
   - The `.forma` file the script writes is the source to rebuild from, with forma alone.
   - Coordinates: forma is Z-up and in metres. Build a prop at its own origin, its base on z = 0, its front facing -Y; the GLB export turns that into glTF's Y-up with the front at +Z.
   - Reference: `calc/gen_v2.py`.
3. **Name materials for what they are**: `mat("stone", color=(r, g, b), metallic=0, roughness=0.6)`.
   - Pick colours by eye (sRGB); step 7 makes them linear.
   - The name selects the look in `forma shot`: stone joints, travertine, floor slabs, earth, boulder, tile, gold, bronze, foliage, bark, glow.
   - The engine only receives the name and the plain PBR values.
4. **Run the strict check after every change**: `forma eval --strict model.forma`.
   - It refuses a part that is not watertight (`WT`) or that has non-manifold (`NM`) or open (`B`) edges, and rolls the step back.
   - When it fails, find the piece with `zhuda/fprobe.py`:
     - give it expressions, or `--chain` with the assembly's parts in order;
     - add `--skip` to leave out the slow parts. On the island, a probe took 2.5 s instead of 2–3 minutes.
   - Then go through the Pitfalls below.
5. **Stay under 200,000 faces per part**. `load()` of a GLB has the same limit.
   - Cut repeated ornaments first: the island's 1,043 leaf clumps went from 44 to about 32 faces each with `sphere(r, segs=8) | decimate(0.18)`.
   - Thin tubes need only 6 sides.
6. **Preview.**
   - Find the framing with the raster mode: `forma shot` without `--pt`.
   - Check the look with path tracing: `--pt 16` to `32`.
   - `forma render` gives forma's four-view sheet.
   - Load a GLB with `--no-strict`.
   - The island's hero shot used: `--pt 32 --sun-size 2 --sun-az -85 --sun-el 30 --sky-power 2.2 --sun-power 0.9 --exposure 0.9 --vignette 0.3 --glow 0.5 --dof 0.2`.
     - 2752×1536 took about 10 minutes on a heavily loaded M4.
     - Trials at 688×384 with `--pt 8` took 1–2 minutes.
   - To match a reference picture, solve its camera from ground features first, as `calc/cam/` in the reference consumer does.
7. **Export, then prepare the GLB for the engine.**
   - Export: `forma eval --strict --out model.glb model.forma`.
   - Prepare: `python3 zhuda/glb_smooth.py model.glb model.engine.glb`. It smooths normals across edges under 45°, gives every material its own vertex buffer and makes the colours linear.
   - Check: it prints the triangle, vertex and primitive counts. Measured:
     - island: 181,494 triangles, 260,184 vertices, 19 primitives, 3.3 s;
     - gazebo: 11,160 triangles, 12,280 vertices; the dome is left with no flat-shaded triangles.
8. **Inspect and make levels** as in [model-from-dcc](model-from-dcc.md) steps 2 and 5.
   - `inspectGltfAsset` must read `supported` with no diagnostics.
   - `zhuda-laya-lod model.engine.glb --ratio 0.5,0.2`. The whole island at 0.5 took 1.8 s and gave 90,740 triangles in 7.6 MB.
9. **Draw it alone, then mount it**: [model-from-dcc](model-from-dcc.md) steps 6 and 7. Not yet done for a forma model.

## Pitfalls

Most costly first.

- **Adding many separate parts to one big part, one at a time, breaks it.**
  - Seen: 69 boulders added to the rock loft one after another left a self-intersection (`WT=BAD NM=0 B=0`), although each boulder alone was fine. Even two boulders 10 m apart broke it together.
  - Cause: every union re-cuts the big part, and a later part hits a sliver left by an earlier one.
  - Fix: join the separate parts with each other first (`group = a | add(b) | add(c)`). That needs no boolean work. Then add the group once: `big | add(group)`.
- **Faces closer than about 5 mm** (coplanar or nearly) break booleans.
  - Fix: bury overlapping parts 2–5 cm into each other, or keep them at least 2 cm apart.
- **The order of unions matters.**
  - The bridge's parapets merged only with the -Y side first.
  - The island merged only in this order: base, plaza, bridge, pool.
  - Fix: probe the chain with `fprobe.py --chain` and try another order before redesigning.
- **A cutter that ends a few centimetres from another face breaks.**
  - Seen: the pool's glass notch, 3 cm too wide on each side.
  - Fix: trim the cutter, or make the gap at least 2 cm.
- **A vertex that lands exactly on another part's triangulation edge breaks.**
  - Fix: shift that row of parts sideways by a few millimetres. Seen: 4 mm on the balusters under a rail. Moving them vertically did not help.
- **An inward offset at a concave corner kinks or grows spikes.**
  - Seen: a balustrade's band, and the clipping outline of the floor grooves.
  - Fix: build tight bends from true arcs, and clip with an outline that leaves the bump out.
- **Large flat polygons with many points triangulate into slivers.**
  - Fix: keep outlines to about 100–130 points. A loft ring of 112 points merged where 128 broke.
- **Loft rings fold into each other.**
  - Cause: forma resamples every ring by arc length and aligns its first vertex.
  - Fix: move ring points only along the radius, and let noise change smoothly from ring to ring.
- **Changing a material changes the merge.**
  - Cause: coplanar faces with different materials are not merged.
  - Fix: run the strict check again after recolouring.
- **Water and the things seen through it must not be merged.**
  - Cause: the interface between them disappears.
  - Fix: leave a 3 cm gap between the water body and the walls, floor and piers.
- **forma's GLB is not engine-ready.**
  - Normals are flat, so curved parts draw faceted.
  - All primitives share one vertex buffer. The inspector then counts 10.3 M vertices for a mesh of 544 k.
  - The script's sRGB colours sit in the linear `baseColorFactor`.
  - Fix: `glb_smooth.py` (step 7).
- **Looks stay behind.** The procedural materials of `forma shot` (stone joints, travertine, metal tarnish) exist only in forma's renderer. In the engine the model has flat PBR colours.
- **A GLB of many separate shells (leaves, roots) is refused by `load()` in strict mode** ("overlapping/self-intersecting multi-shell mesh").
  - Load it with `--no-strict` for previews. The strict check of the `.forma` is what counts.
- **Stored flags in zsh.** `$FLAGS` is passed as a single argument, with no error. Expand it with `${=FLAGS}`.

## Engine gaps and their workarounds

- **No baked textures for forma models.** They arrive with flat PBR colours.
  - Workaround: keep material names meaningful and assign engine materials by name in the consumer, or texture the model in a DCC tool.
  - No plan item.
- **The engine has no step that smooths flat normals or splits a vertex buffer shared by every primitive.**
  - Workaround: `zhuda/glb_smooth.py` from the fork. `zhuda-laya-lod` also repacks the buffers, but it leaves the normals flat.

## Checks

- `forma eval --strict model.forma` exits 0, and every part reads `WT=ok NM=0 B=0`.
- `python3 zhuda/glb_smooth.py model.glb model.engine.glb` prints the counts.
- From the engine repository:

  ```sh
  node -e "const s=require('./dist/sdk/zhuda-laya-engine.cjs');const r=s.inspectGltfAsset(require('fs').readFileSync('model.engine.glb'));console.log(r.status,JSON.stringify(r.inventory.summary),r.diagnostics.length)"
  ```

  Expected: `supported`, the inventory, and `0`.

- `zhuda-laya-lod model.engine.glb --ratio 0.5,0.2`, with each level inspected the same way.

Measured on 2026-12-04 (Apple M4):

| Model                         | Triangles | Vertices                        | Primitives | Size   | Inspector   |
| ----------------------------- | --------- | ------------------------------- | ---------- | ------ | ----------- |
| Gazebo, as exported           | 11,160    | counted 167,400 (shared buffer) | 5          | 1.2 MB | `supported` |
| Gazebo, after `glb_smooth.py` | 11,160    | 12,280                          | 5          | 0.5 MB | `supported` |
| Island, after `glb_smooth.py` | 181,494   | 260,184                         | 19         | —      | `supported` |
| Island level at 0.5           | 90,740    | —                               | —          | 7.6 MB | `supported` |

## Not checked

- Drawing a forma model in the engine: WebGL, WebGPU, a prefab, a film scene.
- Any phone.
- A Windows build of forma.
- `forma-mcp` driven by an agent client.
- The Khronos glTF Validator.
- The look of the simplified levels.
- Skinned or animated models: forma makes none.

## Boundaries

- forma (GPL) stays outside this repository; the route only calls it.
- The generator scripts, `.forma` files, GLBs and renders belong to the consumer.
- The engine owns inspection, levels and drawing.
