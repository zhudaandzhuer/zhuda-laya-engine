# Route: a model built as text with the forma CLI, into a game or a film

A building, a prop or a whole diorama written as Forma-Pipe text by an agent, with no
GUI. forma checks that it is watertight, previews it with its own perspective
renderer and exports a GLB. A small standard-library tool then fixes the GLB for the
engine, and it continues through the inspection and levels of
[model-from-dcc](model-from-dcc.md). Checked on a Mac from the text to the engine
drawing the model alone, on WebGL and WebGPU at DPR 1, 2 and 3. forma also builds and
runs on Windows, but there the island failed forma's strict check (Pitfalls). Not yet
mounted in a game or film scene.

- **Id:** `model-from-forma`
- **Kind:** workflow
- **For:** Building a prop, a building or a diorama from text with the forma CLI instead of a DCC tool: getting forma, writing the model through a generator, passing forma's strict check, previews, export, and preparing the GLB for the engine.
- **Checked on:** desktop WebGL; desktop WebGPU (macOS, Apple M4, headless Chrome 158); forma and `glb_smooth.py` also on Windows 11 x64, command line only; no phone
- **Status:** checked on an Apple M4 (macOS, Node 26.13.1, Python 3.9), 2026-12-04, with forma 0.4.2 from the fork `zhudaandzhuer/forma-zhuda`, branch `zhuda-shot` (`7c6ba0a`). Two models passed forma's strict check: a floating observatory island of 181,494 triangles and a gazebo prop of 11,160. After `zhuda/glb_smooth.py`, both read `supported` with no diagnostics in the SDK's `inspectGltfAsset`, and `zhuda-laya-lod` made their levels. The engine drew both alone, before and after `glb_smooth.py`, on WebGL and WebGPU at DPR 1, 2 and 3, with no errors. The same day forma built on Windows 11 (i7-12700); there the gazebo passed and the island failed the strict check. The draw check was run again on 2.1.0 (`fabc6e5`): all 312 counts, colours and saturations and all 90 pictures were the same as on 1.18.0.
- **Reference consumer:** `work/forma-island` in the `zhuda-claude-workstation` folder on that Mac (outside this repository): generator `calc/gen_v2.py`, notes in its `README.md`; the forma fork `zhudaandzhuer/forma-zhuda` (private), branch `zhuda-shot`.
- **Engine version:** 2.1.0 (`fabc6e5`): the draw check gave the same counts and the same 90 pictures, byte for byte, as on 1.18.0 (`def94aa`), where the route was first checked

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
  - Build: `cargo build --release -p forma-cli`.
    - macOS: on an M4 with Rust 1.93 this takes 1–2 minutes and gives a binary of about 2 MB.
    - Windows: on Windows 11 x64 (i7-12700) with rustup's `stable-x86_64-pc-windows-msvc` (Rust 1.97.1) and the MSVC linker of Visual Studio 2022, it took 30 s and gave `forma.exe` of 3.3 MB.
    - A machine without a GitHub login for the private fork can build from `git archive --format=zip 7c6ba0a` made where the fork is checked out. Cargo still fetches the crates from crates.io.
  - Set `ZHUDA_FORMA` to the binary or put it on `PATH`.
  - A model checked on one platform can fail forma's strict check on another (Pitfalls). Keep the GLB exported where it passed.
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
  - the model inspector page ([model-from-dcc](model-from-dcc.md)), WebGL only;
  - for drawing on both backends: `buildBrowserSdk` with the profiles `3d-gltf` and `3d-gltf-webgpu`, and `ZhudaAssetShowcase` on a page of the consumer's own (step 9).
- **Draw check of the reference consumer**: `scratch/route/engine-draw/` in `work/forma-island` (`run.mjs`, `page.js`, `gpu-count.js`, a README). It imports the engine's build and Chrome helpers by path and stays outside this repository.

## Steps

1. **Get forma.**
   - Clone the fork's `zhuda-shot` branch, build it, and check that `forma version` prints `forma 0.4.2`.
   - Check: `forma eval --strict` on a one-line script `box(1, 1, 1)` prints `WT=ok NM=0 B=0`.
   - Check the renderer: `forma shot box.forma --size 160x120 --pt 4 --out box.png` exits 0. The Mac and Windows PNGs were the same bytes.
   - On Windows, check which `cargo` runs first. A machine may have another Rust earlier on `PATH`. On the checked host that was an MSI install of Rust 1.95 (GNU). Calling `%USERPROFILE%\.cargo\bin\cargo.exe` runs rustup's.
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
   - Prepare: `python3 zhuda/glb_smooth.py model.glb model.engine.glb --angle 40`. It smooths normals across edges under the angle, gives every material its own vertex buffer and makes the colours linear.
   - Choose the angle from the model's segment counts. An `N`-sided part turns by 360°/`N` at each edge:
     - it must be **above** that of the coarsest round part (a 12-sided finial: 30°);
     - it must be **below** that of the finest part that keeps its corners (an 8-sided base: 45°);
     - it must never **equal** either. The tool's default of 45° does on the gazebo (Pitfalls).
   - Check: it prints the triangle, vertex and primitive counts. Measured at 40°:
     - island: 181,494 triangles, 248,673 vertices, 19 primitives, 3–7 s (260,184 vertices at 45°);
     - gazebo: 11,160 triangles, 11,359 vertices (12,280 at 45°).
8. **Inspect and make levels** as in [model-from-dcc](model-from-dcc.md) steps 2 and 5.
   - `inspectGltfAsset` must read `supported` with no diagnostics.
   - `zhuda-laya-lod model.engine.glb --ratio 0.5,0.2`. The whole island at 0.5 took 1.8 s and gave 90,740 triangles in 7.6 MB.
9. **Draw it alone, then mount it**: [model-from-dcc](model-from-dcc.md) steps 6 and 7.
   - The model inspector page draws on WebGL only. For both backends, draw on a page of your own:
     - build the browser SDK with `buildBrowserSdk({ profiles: ['3d-gltf', '3d-gltf-webgpu'] })` into an empty folder, and add the GLBs after it;
     - boot with `renderer` from `ZhudaBundle.renderer` and `dprCap` set to the DPR;
     - use `ZhudaModelLibrary`, `ZhudaAssetShowcase` and the inspector's lights: ambient `[0.34, 0.4, 0.52]`, a sun at `rotationEuler [-35, -30, 0]`, intensity 1.15;
     - frame the camera on the renderers' bounds.
   - Reference: `scratch/route/engine-draw/page.js` and `run.mjs` in the reference consumer. They also count draws and GPU buffer bytes, and test the colour and the stepping of the shading.
   - Check that the page drew with the backend it was built for: `context.renderer.selected` and `status: 'ready'`, and `canvas.getContext('webgpu')` (or `'webgl2'`) returns the context.
   - Look at a close-up of a curved part. If it is drawn in facets, step 7 was skipped.
   - Mounting a forma model in a game or film scene: not done yet.

## Pitfalls

Most costly first.

- **The same `.forma` does not give the same mesh on another platform, and may fail there.**
  - Seen: built from the same commit (`7c6ba0a`), forma on Windows x64 failed the island's strict check, while on the M4 it passed.
    - The failing step was the first assembly: `ERR: invariant violation on 'base': non-manifold result (WT=false …) (auto-rolled back)`, after 2 s, the same on a second run.
    - The gazebo passed on both, but with 11,158 triangles on Windows and 11,160 on the Mac.
    - Its `forma shot` pictures differed in 1,255 of 76,800 pixels (at most 42 levels); a single box gave the same bytes.
  - Cause: not found. The booleans are evidently sensitive to floating-point differences between the platforms, and the island's merges are near the limits listed below.
  - Fix: treat the GLB exported where the strict check passed as the artifact, with the platform and forma commit beside it. Run the strict check again on any machine that rebuilds from the `.forma`. To make the island pass on Windows, its pitfalls below would have to be worked through again on Windows.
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
- **forma's GLB is not engine-ready.** Seen when the engine drew it (Checks):
  - Normals are flat, so curved parts draw faceted. On the gazebo's dome, 96.5 % of the change in shading came in steps of 3 levels or more; after `glb_smooth.py`, 0.4 % at DPR 1 and none at DPR 2 and 3.
  - All primitives share one vertex buffer, and the engine uploads it once for each primitive.
    - The island: 10,345,158 vertices and 333 MB of GPU buffers instead of 260,184 and 10.5 MB.
    - It also kept 354 MB of JS heap on WebGL and 685 MB on WebGPU, instead of 22 and 30 MB.
    - The number of draws does not change: one a primitive either way.
  - The script's sRGB colours sit in the linear `baseColorFactor`, so the model draws pale. The gazebo's mean saturation was 0.12 instead of 0.19, the island's 0.17 instead of 0.26.
  - Fix: `glb_smooth.py` (step 7).
- **`glb_smooth.py` at its default 45° spoils 8-sided parts.**
  - Seen on the gazebo, whose base and entablature have 8 sides, so their faces turn by exactly 45°.
    - Some of their corners were smoothed and others not, which left dark smears on the corners.
    - Thin fans of light lines appeared on the flat walls around the arches.
  - Cause: those edges turn by exactly the threshold, so floating-point rounding decides each one. Both faults went away when the threshold moved off 45°.
  - Fix: `--angle 40`. At 40° and at 30° both faults were gone, and the dome stayed smooth. 30° also looked clean, but it equals the turn of the 12-sided finial, so rounding decides there instead.
  - Pictures: `scratch/route/engine-draw/out-angle/evidence/walls-raw-45-40-30.png` in the reference consumer.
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
  - The importer does not warn either: the forma GLB reads `supported` with no diagnostics, and loads every primitive's copy of the shared buffer (333 MB for the island).
- **The model inspector page (`zhuda-model-editor`) boots WebGL only.**
  - Workaround: draw on WebGPU from a page of the consumer's own (step 9).
  - No plan item.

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

**forma on Windows** (2026-12-04, Windows 11 x64, i7-12700, built from `7c6ba0a`):

- `forma version` printed `forma 0.4.2`.
- `forma eval --strict` on `box(1, 1, 1)` printed `WT=ok NM=0 B=0`.
- `forma shot --size 160x120 --pt 4` of the box gave the same bytes as on the Mac.
- The gazebo passed with 11,158 triangles, and `glb_smooth.py` under Python 3.13 gave 12,287 vertices in 5 primitives. `inspectGltfAsset` read that GLB as `supported` with no diagnostics.
- The island failed (Pitfalls).

**Drawn alone in the engine** (2026-12-04, Apple M4, headless Chrome 158, the browser SDK of 1.18.0; run again on 2.1.0 with `ZHUDA_ENGINE` set to a 2.1.0 checkout and `OUT=out-2.1.0`, which gave the same numbers and pictures, byte for byte, and no errors):

- Command, from anywhere: `node scratch/route/engine-draw/run.mjs` in the reference consumer, after `npm run build` here. Evidence: `engine-draw/out/evidence/results.json` and the pictures beside it.
- Six runs: WebGL (ANGLE Metal) and WebGPU (adapter apple / metal-3, not a fallback), each at DPR 1, 2 and 3. Canvases were 640×480, 1280×960 and 1920×1440.
- Each page reported the backend it was built for, `ready`, and the matching canvas context.
- No page, console, renderer, WebGL or WebGPU errors.
- The WebGL and WebGPU pictures were the same pixel for pixel at every DPR (15 pairs).
- Draws are per frame in the raw presentation. Buffers are the GPU buffer bytes that loading the model added. Heap is the JS heap that loading the model alone added (DPR 1, after garbage collection), WebGL / WebGPU. Steps is the share of the dome's shading change in steps of 3 levels or more:

| Model                    | Vertices drawn | Draws WebGL / WebGPU | Buffers        | Heap             | Dome steps  | Mean saturation |
| ------------------------ | -------------- | -------------------- | -------------- | ---------------- | ----------- | --------------- |
| Gazebo, as exported      | 167,400        | 7 / 16               | 5.51 MB        | 7.2 / 12.3 MB    | 96.5–96.7 % | 0.121           |
| Gazebo, `glb_smooth` 45° | 12,280         | 7 / 16               | 0.48 MB        | 1.4 / 2.0 MB     | 0–0.4 %     | 0.194           |
| Gazebo, 45°, level 0.5   | 6,441          | 7 / 16               | 0.26 MB        | —                | 0–0.4 %     | 0.193           |
| Gazebo, 45°, level 0.2   | 2,761          | 7 / 16               | 0.12 MB        | —                | 0 %         | 0.190           |
| Gazebo, `glb_smooth` 40° | 11,359         | 7 / 16               | 0.45 MB        | —                | 0 %         | 0.197           |
| Island, as exported      | 10,345,158     | 21 / 30              | 333.26 MB      | 353.7 / 684.9 MB | —           | 0.167           |
| Island, `glb_smooth` 45° | 260,184        | 21 / 30              | 10.54 MB       | 21.7 / 30.4 MB   | —           | 0.262           |
| Island, `glb_smooth` 40° | 248,673        | 21 / 30              | 10.17–10.18 MB | —                | —           | 0.263           |

- The draws are one a primitive, plus 2 on WebGL and 11 on WebGPU for the frame itself. They are the same before and after `glb_smooth.py`.
- The 40° rows were drawn at DPR 2 only. Every other row's buffers were the same on both backends and at every DPR.
- Loading took 0.5–0.9 s for the exported island and 0.06–0.4 s after `glb_smooth.py`.
- Raw, gameplay and cinematic drew the same instance (same meshes and materials), with 7, 12 and 30 draws on WebGL and 16, 21 and 39 on WebGPU.
- Levels, in a close-up of the dome: at 0.5 it looked the same as the full model. At 0.2 the dome's outline and its base ring showed corners, and some ribs stood off the dome.
- One run: a picture call at WebGL DPR 3 did not answer within 20 s. The same step took 0.1–0.5 s in three later runs.

## Not checked

- A forma model in a prefab, a game scene or a film scene; shadows, lightmaps, other lights.
- Any phone; any GPU but the M4's; drawing in the engine on Windows.
- Why the island fails forma's strict check on Windows, and an island that passes there.
- forma on Linux or on an Intel Mac.
- `forma-mcp` driven by an agent client.
- The Khronos glTF Validator.
- The look of the island's levels. The gazebo's levels were drawn only in a close-up of the dome and a whole view.
- Skinned or animated models: forma makes none.

## Boundaries

- forma (GPL) stays outside this repository; the route only calls it.
- The generator scripts, `.forma` files, GLBs and renders belong to the consumer.
- The engine owns inspection, levels and drawing.
