import Vec2 from "~/lib/math/Vec2";
import System from "../System";
import PickingSystem from "./PickingSystem";
import GBufferPass from "../render/passes/GBufferPass";
import DepthOutputPass, {DepthBufferResult} from "../render/passes/DepthOutputPass";
import WebGL2Renderer from "~/lib/renderer/webgl2-renderer/WebGL2Renderer";
import AbstractRenderer from "~/lib/renderer/abstract-renderer/AbstractRenderer";
import * as RG from "~/lib/render-graph";
import RenderGraphResourceFactory from "../render/render-graph/RenderGraphResourceFactory";
import PassManager from '../render/PassManager';
import SceneSystem from './SceneSystem';
import TAAPass from '../render/passes/TAAPass';
import ShadowMappingPass from "../render/passes/ShadowMappingPass";
import ShadingPass from "../render/passes/ShadingPass";
import ScreenPass from "../render/passes/ScreenPass";
import SSAOPass from "../render/passes/SSAOPass";
import SelectionPass from "../render/passes/SelectionPass";
import LabelPass from "../render/passes/LabelPass";
import AtmosphereLUTPass from "../render/passes/AtmosphereLUTPass";
import SSRPass from "../render/passes/SSRPass";
import DoFPass from "../render/passes/DoFPass";
import TerrainTexturesPass from "../render/passes/TerrainTexturesPass";
import BloomPass from "../render/passes/BloomPass";
import FullScreenTriangle from "../objects/FullScreenTriangle";
import Node from "../../lib/render-graph/Node";
import SettingsSystem from "~/app/systems/SettingsSystem";
import SlippyMapPass from "~/app/render/passes/SlippyMapPass";
import AbstractTexture2D from "~/lib/renderer/abstract-renderer/AbstractTexture2D";
import ResourceLoader from "~/app/world/ResourceLoader";
import {RendererTypes} from "~/lib/renderer/RendererTypes";
import ControlsSystem from "~/app/systems/ControlsSystem";
import TerrainSystem from "~/app/systems/TerrainSystem";
import CursorStyleSystem from "~/app/systems/CursorStyleSystem";
import Vec3 from "~/lib/math/Vec3";
import AABB3D from "~/lib/math/AABB3D";
import Tile from "../objects/Tile";

export interface BuildingInjectionResult {
    tileLocalId: number;
    buildingIdA: number;
    buildingIdB: number;
    dx: number;
    dy: number;
    dz: number;
    overlapFraction: number;
    // z-fighting only: horizontal scale applied to the copy to fit B's footprint.
    fitScale?: number;
}

export interface SingleBuildingClipResult {
    objectId: number;
    tileLocalId: number;
    buildingLocalId: number;
    frontDepth: number;
    backDepth: number;
    cutDepth: number;
    mode: 'near' | 'far';
    near: number;
    far: number;
    tiltX: number;
    tiltY: number;
    pixels: number;
}

export default class RenderSystem extends System {
    private renderer: AbstractRenderer;
    private frameCount: number = 0;
    // Aliasing anomaly parameter, settable at runtime via setDegradationFactor().
    // 1.0 = native resolution; 0.25 or lower = severe, blocky, PS1-era aliasing.
    public degradationFactor: number = 1.0;

    private renderGraph: RG.RenderGraph;
    private renderGraphResourceFactory: RenderGraphResourceFactory;
    private passManager: PassManager;
    public fullScreenTriangle: FullScreenTriangle;

    public postInit(): void {
        const canvas = <HTMLCanvasElement>document.getElementById('canvas');

        // FORCE NEAREST-NEIGHBOR UPSCALING
        // This prevents the browser from blurring your low-res aliased output
        canvas.style.imageRendering = 'pixelated';

        this.renderer = new WebGL2Renderer(canvas.getContext('webgl2', {
            powerPreference: "high-performance",
            antialias: false // Hardware MSAA stays off
        }));
        this.renderer.setSize(this.resolutionUI.x, this.resolutionUI.y);

        console.log(`Vendor: ${this.renderer.rendererInfo[0]} \nRenderer: ${this.renderer.rendererInfo[1]}`);

        window.addEventListener('resize', () => this.resize());

        this.initScene();
        (window as any).renderSystem = this;
    }

    private initScene(): void {
        this.fullScreenTriangle = new FullScreenTriangle(this.renderer);

        this.renderGraph = new RG.RenderGraph();
        this.renderGraphResourceFactory = new RenderGraphResourceFactory(this.renderer);
        this.passManager = new PassManager(
            this.systemManager,
            this.renderer,
            this.renderGraphResourceFactory,
            this.renderGraph,
            this.systemManager.getSystem(SettingsSystem).settings
        );

        this.passManager.addPasses(
            new GBufferPass(this.passManager),
            new DepthOutputPass(this.passManager),
            new TAAPass(this.passManager),
            new ShadowMappingPass(this.passManager),
            new ShadingPass(this.passManager),
            new ScreenPass(this.passManager),
            new SSAOPass(this.passManager),
            new SelectionPass(this.passManager),
            new LabelPass(this.passManager),
            new AtmosphereLUTPass(this.passManager),
            new SSRPass(this.passManager),
            new DoFPass(this.passManager),
            new BloomPass(this.passManager),
            new TerrainTexturesPass(this.passManager),
            new SlippyMapPass(this.passManager)
        );

        this.passManager.listenToSettings();
    }

    private resize(): void {
        const {x: widthUI, y: heightUI} = this.resolutionUI;
        const {x: widthScene, y: heightScene} = this.resolutionUI;

        this.renderer.setSize(widthUI, heightUI);
        this.passManager.resize();

        for (const pass of this.passManager.passes) {
            pass.setSize(widthScene, heightScene);
        }
    }

    public update(deltaTime: number): void {
        const controlsSystem = this.systemManager.getSystem(ControlsSystem);
        const sceneSystem = this.systemManager.getSystem(SceneSystem);
        const settings = this.systemManager.getSystem(SettingsSystem).settings;
        const tiles = sceneSystem.objects.tiles;

        // --- 1. DISABLE LENS AND BLUR EFFECTS ---
        // const opticalSettings = ['taa', 'dof', 'bloom', 'ssr'];
        // for (const key of opticalSettings) {
        //     const setting = settings.get(key);
        //     if (setting && setting.statusValue !== 'off') {
        //         setting.statusValue = 'off';
        //     }
        // }

        // --- 2. PERMANENTLY DISABLE UI LABELS (TEXT) ---
        if (settings.get('labels').statusValue !== 'off') {
            settings.get('labels').statusValue = 'off';
        }

        // Force jitter to 0 to keep the camera mathematically still
        const jitterFactor = 0;

        this.passManager.updateRenderGraph(
            controlsSystem.isSlippyMapVisible,
            controlsSystem.isTilesVisible
        );

        // Because we forced it off above, the engine will safely skip calculating the text meshes entirely
        if (settings.get('labels').statusValue === 'on') {
            sceneSystem.objects.labels.updateFromTiles(tiles, sceneSystem.objects.camera, this.resolutionScene);
        }

        for (const object of sceneSystem.getObjectsToUpdateMesh()) {
            object.updateMesh(this.renderer);
        }

        sceneSystem.objects.camera.updateJitteredProjectionMatrix(
            this.frameCount,
            this.resolutionScene.x,
            this.resolutionScene.y,
            jitterFactor
        );

        sceneSystem.objects.camera.updateFrustum();

        this.renderGraph.render();

        this.pickObjectId();

        ++this.frameCount;
    }

    public getLastRenderGraph(): Set<RG.Node> {
        return this.renderGraph.lastGraph;
    }

    public getLastRenderGraphPassList(): RG.Pass<any>[] {
        return this.renderGraph.lastSortedPassList;
    }

    public getRenderGraphNodeConnectionSets(): {
        indegree: Map<Node, Set<Node>>;
        outdegree: Map<Node, Set<Node>>;
    } {
        return {
            indegree: this.renderGraph.indegreeSets,
            outdegree: this.renderGraph.outdegreeSets
        };
    }

    public createTileTexture(image: HTMLImageElement): AbstractTexture2D {
        return this.renderer.createTexture2D({
            width: image.width,
            height: image.height,
            data: image,
            minFilter: RendererTypes.MinFilter.Linear,
            magFilter: RendererTypes.MagFilter.Linear,
            wrap: RendererTypes.TextureWrap.ClampToEdge,
            format: RendererTypes.TextureFormat.RGBA8Unorm,
            mipmaps: false,
            flipY: false
        });
    }

    private pickObjectId(): void {
        const pickingSystem = this.systemManager.getSystem(PickingSystem);
        const controlsSystem = this.systemManager.getSystem(ControlsSystem);
        const pass = <GBufferPass>this.passManager.getPass('GBufferPass');

        if (!pass || !controlsSystem.isTilesVisible) {
            pickingSystem.clearHoveredObjectId();
            return;
        }

        pass.objectIdX = pickingSystem.pointerPosition.x;
        pass.objectIdY = pickingSystem.pointerPosition.y;

        pickingSystem.readObjectId(pass.objectIdBuffer);
    }

    public get resolutionUI(): Vec2 {
        const pixelRatio = window.devicePixelRatio;
        return new Vec2(window.innerWidth * pixelRatio, window.innerHeight * pixelRatio);
    }

    public get resolutionScene(): Vec2 {
        // --- SENSOR DEGRADATION ---
        // degradationFactor is a public field set at runtime by setDegradationFactor()
        // (called from Playwright via window.renderSystem) — no source rewrite needed.
        return new Vec2(
            Math.floor(window.innerWidth * this.degradationFactor),
            Math.floor(window.innerHeight * this.degradationFactor)
        );
    }

    /**
     * Runtime anomaly setters for automated dataset generation. Each replaces a
     * former source-constant rewrite (Python regex + webpack rebuild per image),
     * which leaked dev-server memory and eventually OOM'd Node on long runs.
     *
     * Call from Playwright, e.g.:
     *   await page.evaluate("window.renderSystem.setDegradationFactor(0.25)")
     */
    public setDegradationFactor(factor: number): void {
        this.degradationFactor = factor;
        // Render targets are only sized on resize events, so re-run it now.
        this.resize();
    }

    /** Tilts are tangent gradients (tan of the tilt angle), not degrees. Resets the
     * single-building clip target so the near/far/tilt apply to ALL buildings. */
    public setClippingParams(near: number, far: number, tiltX: number, tiltY: number): void {
        const pass = <GBufferPass>this.passManager.getPass('GBufferPass');

        if (!pass) return;

        pass.errorNearClip = near;
        pass.errorFarClip = far;
        pass.planeTiltX = tiltX;
        pass.planeTiltY = tiltY;
        pass.clipTargetId = 0;  // 0 -> global (all buildings)
    }

    /**
     * Clips a SINGLE on-screen building with a plane, leaving every other building
     * untouched. Picks the most prominent building in the central region of the
     * frame, measures that building's actual front-to-back depth range, and sets
     * the clip plane to slice a visible chunk out of just that building.
     *
     * mode='near' removes the FRONT cutFraction of the building (you see into its
     * hollow interior); mode='far' removes the BACK cutFraction. cutFraction is a
     * fraction of the building's own depth extent, so the cut is always visible
     * regardless of the building's size. Tilts are in DEGREES (0 = a clean
     * fronto-parallel cut; non-zero slants the cut plane).
     *
     * maxCameraDistance (metres) rejects the shot if the chosen building's nearest
     * point is farther than this, so the clipped building stays a foreground subject.
     *
     * Returns the chosen target + clip params (for the dataset CSV), or null if no
     * suitable building was found on screen.
     *
     * Call from Playwright:
     *   await page.evaluate("window.renderSystem.injectSingleBuildingClip()")
     */
    public async injectSingleBuildingClip(
        cutFraction: number = 0.45,
        mode: 'near' | 'far' = 'near',
        tiltXDeg: number = 0,
        tiltYDeg: number = 0,
        centralFraction: number = 0.6,
        minPixels: number = 400,
        maxCameraDistance: number = 400
    ): Promise<SingleBuildingClipResult | null> {
        const pass = <GBufferPass>this.passManager.getPass('GBufferPass');

        if (!pass) return null;

        const depth = await this.getDepthBuffer();
        if (!depth) return null;
        const {width, height, data} = depth;

        // Object-id buffer comes back in OpenGL's bottom-to-top order; flip it to
        // top-left so it lines up with getDepthBuffer() index-for-index.
        const idsRaw = await pass.requestVisibleObjectIds();
        const ids = new Uint32Array(width * height);
        for (let row = 0; row < height; row++) {
            const srcRow = height - row - 1;
            ids.set(idsRaw.subarray(srcRow * width, srcRow * width + width), row * width);
        }

        // Most-covered building within the central region (prominent, roughly framed).
        const x0 = Math.floor(width * (1 - centralFraction) / 2);
        const x1 = width - x0;
        const y0 = Math.floor(height * (1 - centralFraction) / 2);
        const y1 = height - y0;

        const counts = new Map<number, number>();
        for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
                const v = ids[y * width + x];
                if (v === 0 || v === 4294967295) continue;
                counts.set(v, (counts.get(v) ?? 0) + 1);
            }
        }

        let target = 0;
        let best = 0;
        for (const [id, c] of counts) {
            if (c > best) {
                best = c;
                target = id;
            }
        }

        if (target === 0 || best < minPixels) {
            console.warn('[injectSingleBuildingClip] No prominent central building found to clip.');
            return null;
        }

        // Front/back distance of the target building over the whole frame.
        let front = Infinity;
        let back = -Infinity;
        for (let i = 0; i < ids.length; i++) {
            if (ids[i] !== target) continue;
            const d = data[i];
            if (!isFinite(d) || d <= 0) continue;
            if (d < front) front = d;
            if (d > back) back = d;
        }

        if (!isFinite(front) || back <= front) {
            console.warn('[injectSingleBuildingClip] Target building has no usable depth range.');
            return null;
        }

        // Distance-to-building check: `front` is the nearest camera-to-target
        // distance in metres straight from the depth buffer (no floating-origin
        // matrixWorld dance needed here). Reject far buildings so the clipped
        // building is a practically-visible foreground subject, not a distant speck.
        if (front > maxCameraDistance) {
            console.warn(`[injectSingleBuildingClip] Nearest building at ${front.toFixed(1)}m ` +
                `exceeds maxCameraDistance=${maxCameraDistance}m — too far, skipping.`);
            return null;
        }

        const cutDepth = front + cutFraction * (back - front);
        const tiltX = Math.tan(tiltXDeg * Math.PI / 180);
        const tiltY = Math.tan(tiltYDeg * Math.PI / 180);

        // near removes fragments closer than `near` (front slice); far removes
        // fragments beyond `far` (back slice). Leave the other bound wide open.
        const near = mode === 'near' ? cutDepth : 5;
        const far = mode === 'far' ? cutDepth : 100000;

        pass.clipTargetId = target;
        pass.errorNearClip = near;
        pass.errorFarClip = far;
        pass.planeTiltX = tiltX;
        pass.planeTiltY = tiltY;

        console.log(`[injectSingleBuildingClip] objectId=${target} pixels=${best} ` +
            `depth=[${front.toFixed(1)}, ${back.toFixed(1)}] mode=${mode} cut=${cutDepth.toFixed(1)} ` +
            `near=${near.toFixed(1)} far=${far.toFixed(1)} tilt=(${tiltXDeg}, ${tiltYDeg})`);

        return {
            objectId: target,
            tileLocalId: target >>> 16,
            buildingLocalId: (target & 0xFFFF) - 1,
            frontDepth: front,
            backDepth: back,
            cutDepth,
            mode,
            near,
            far,
            tiltX,
            tiltY,
            pixels: best
        };
    }

    public setShadowBiases(shadowBias: number, normalBias: number): void {
        const sceneSystem = this.systemManager.getSystem(SceneSystem);

        sceneSystem.injectedShadowBias = shadowBias;
        sceneSystem.injectedNormalBias = normalBias;
    }

    /**
     * Call this from your automated dataset generation script after rendering a frame.
     * Returns true if the camera spawned inside a building.
     */
    public async isCameraInsideBuilding(): Promise<boolean> {
        const pass = <GBufferPass>this.passManager.getPass('GBufferPass');

        if (!pass) return false;

        const centerX = Math.floor(this.resolutionUI.x / 2);
        const centerY = Math.floor(this.resolutionUI.y / 2);

        // requestObjectIdAt waits for the NEXT real render before resolving,
        // so this always reflects a fresh read at dead-center — never stale
        // data left over from the mouse-hover picker.
        const objectId = await pass.requestObjectIdAt(centerX, centerY);

        // 4294967295 is the emergency flag we set in the fragment shader
        return objectId === 4294967295;
    }
    public async isScreenClipped(): Promise<boolean> {
        const pass = <GBufferPass>this.passManager.getPass('GBufferPass');
        if (!pass) return false;

        const width = this.resolutionUI.x;
        const height = this.resolutionUI.y;
        const step = 50;

        for (let x = 0; x < width; x += step) {
            for (let y = 0; y < height; y += step) {
                const objectId = await pass.requestObjectIdAt(x, y);

                if (objectId === 4294967295) {
                    return true; // Penetration detected!
                }
            }
        }

        // Always check the exact dead-center just in case the stride skipped over it
        const centerId = await pass.requestObjectIdAt(width / 2, height / 2);

        return centerId === 4294967295;
    }

    /**
     * Returns true when the camera sits below the terrain surface (plus a small
     * margin), which produces garbage frames where the ground is see-through.
     * Uses the same TerrainHeightProvider the free-camera navigator clamps
     * against, so the height convention (mercator-scaled meters) matches
     * camera.position exactly.
     *
     * Returns false when height data isn't loaded yet for this spot — the check
     * is deliberately permissive rather than rejecting shots on missing data.
     *
     * Call from Playwright:
     *   await page.evaluate("window.renderSystem.isCameraUnderTerrain()")
     */
    /**
     * Counts the distinct buildings visible in the current frame by reading the
     * G-buffer's object-id attachment (only building fragments write non-zero
     * ids). Buildings covering fewer than minPixels pixels are ignored so that
     * distant slivers on the horizon don't inflate the count.
     *
     * Used by the intersection-anomaly generator to keep only sparse scenes
     * where the injected building overlap is clearly identifiable.
     *
     * Call from Playwright:
     *   await page.evaluate("window.renderSystem.countVisibleBuildings()")
     */
    public async countVisibleBuildings(minPixels: number = 30): Promise<number | null> {
        const pass = <GBufferPass>this.passManager.getPass('GBufferPass');

        if (!pass) return null;

        const ids = await pass.requestVisibleObjectIds();
        const pixelsPerId = new Map<number, number>();

        for (let i = 0; i < ids.length; i++) {
            const id = ids[i];

            if (id === 0 || id === 4294967295) continue;

            pixelsPerId.set(id, (pixelsPerId.get(id) ?? 0) + 1);
        }

        let count = 0;

        for (const pixels of pixelsPerId.values()) {
            if (pixels >= minPixels) count++;
        }

        return count;
    }

    /**
     * Nearest on-screen building distance in metres (min linear depth over all
     * building pixels), or null if no building is visible. Used to reject shots
     * where there is no building within a maximum distance.
     *
     * Call from Playwright:
     *   await page.evaluate("window.renderSystem.getNearestBuildingDistance()")
     */
    public async getNearestBuildingDistance(): Promise<number | null> {
        const pass = <GBufferPass>this.passManager.getPass('GBufferPass');
        if (!pass) return null;

        const depth = await this.getDepthBuffer();
        if (!depth) return null;
        const {width, height, data} = depth;

        // Object-id buffer is GL bottom-to-top; flip it to top-left so ids[i] pairs
        // with the top-left-origin depth data[i].
        const idsRaw = await pass.requestVisibleObjectIds();
        const ids = new Uint32Array(width * height);
        for (let row = 0; row < height; row++) {
            const srcRow = height - row - 1;
            ids.set(idsRaw.subarray(srcRow * width, srcRow * width + width), row * width);
        }

        let minDist = Infinity;
        for (let i = 0; i < ids.length; i++) {
            const v = ids[i];
            if (v === 0 || v === 4294967295) continue;  // terrain/road/sky or camera-inside flag
            const d = data[i];
            if (isFinite(d) && d > 0 && d < minDist) minDist = d;
        }
        // Infinity (no building) serialises to null over page.evaluate.
        return isFinite(minDist) ? minDist : null;
    }

    public isCameraUnderTerrain(margin: number = 1.0): boolean {
        const camera = this.systemManager.getSystem(SceneSystem).objects.camera;
        const terrainSystem = this.systemManager.getSystem(TerrainSystem);

        const terrainHeight = terrainSystem.terrainHeightProvider.getHeightGlobalInterpolated(
            camera.position.x,
            camera.position.z,
            true
        );

        if (terrainHeight === null) return false;

        return camera.position.y < terrainHeight + margin;
    }

    /**
     * Returns the per-pixel linear depth (distance from the camera, in meters)
     * for the last rendered frame, at the resolution of the 3D scene (see
     * resolutionScene — this shrinks when aliasing degradation is injected).
     *
     * `data` is a flat, JSON-friendly row-major array of length width * height,
     * top-left origin, one float per pixel — pair it with the screenshot to get
     * ground-truth depth alongside the RGB image.
     *
     * Call from Playwright:
     *   await page.evaluate("window.renderSystem.getDepthBuffer()")
     */
    public async getDepthBuffer(): Promise<{ width: number; height: number; data: number[] } | null> {
        const pass = <DepthOutputPass>this.passManager.getPass('DepthOutputPass');

        if (!pass) return null;

        const result: DepthBufferResult = await pass.readDepthBuffer();

        return {
            width: result.width,
            height: result.height,
            data: Array.from(result.data)
        };
    }

    /**
     * Checks whether a tile-local point is within the camera's visible frustum.
     * Uses the engine's own isFrustumIntersectsBoundingBox method (same one
     * RenderableObject3D.inCameraFrustum uses) rather than hand-rolled NDC math,
     * since this engine uses a floating-origin coordinate convention where
     * camera.matrixWorldInverse does NOT encode absolute world translation —
     * GBufferPass.getCameraPositionRelativeToTile handles that offset manually.
     */
    private isPointInFrustum(camera: Camera, tile: Tile, tileLocalPoint: Vec3): boolean {
        const padding = 1.0;
        const min = new Vec3(
            tileLocalPoint.x - padding,
            tileLocalPoint.y - padding,
            tileLocalPoint.z - padding
        );
        const max = new Vec3(
            tileLocalPoint.x + padding,
            tileLocalPoint.y + padding,
            tileLocalPoint.z + padding
        );
        const box = new AABB3D(min, max);

        return camera.isFrustumIntersectsBoundingBox(box.toSpace(tile.matrixWorld));
    }
    /**
     * Finds two buildings currently visible in the camera frustum and
     * translates one toward the other to create a visible intersection/
     * z-fighting anomaly. Returns true if an injection was successfully made,
     * false if no suitable on-screen building pair was found (e.g. camera
     * over water or empty terrain).
     *
     * Call from the browser console:
     *   window.renderSystem.injectBuildingIntersection()
     * or from Playwright:
     *   await page.evaluate("window.renderSystem.injectBuildingIntersection()")
     */
    public injectBuildingIntersection(overlapFraction: number = 1, maxAttempts: number = 20, maxCameraDistance: number = 400): BuildingInjectionResult | null {
        const sceneSystem = this.systemManager.getSystem(SceneSystem);
        const tiles = sceneSystem.objects.tiles;
        const camera = sceneSystem.objects.camera;

        // Filter to tiles that are loaded, in-frustum, and have at least 2 buildings.
        const candidateTiles = tiles.filter(tile =>
            tile.inFrustum &&
            tile.extrudedMesh &&
            tile.buildingOffsetMap.size >= 2
        );

        if (candidateTiles.length === 0) {
            console.warn('[injectBuildingIntersection] No candidate tiles found.');
            return null;
        }

        // Sort by distance so we bias toward buildings close to and likely
        // visible from the camera.
        candidateTiles.sort((a, b) =>
            (a.distanceToCamera ?? Infinity) - (b.distanceToCamera ?? Infinity)
        );

        // The camera's position in the camera-relative space tile.matrixWorld maps to.
        const cameraRelativePos = new Vec3(0, camera.position.y, 0);

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            // Cycle through tiles rather than hammering one repeatedly.
            const tile = candidateTiles[attempt % candidateTiles.length];
            const buildingIds = Array.from(tile.buildingOffsetMap.keys());

            if (buildingIds.length < 2) {
                continue;
            }

            const indexA = Math.floor(Math.random() * buildingIds.length);
            let indexB = Math.floor(Math.random() * buildingIds.length);
            while (indexB === indexA) {
                indexB = Math.floor(Math.random() * buildingIds.length);
            }

            const idA = buildingIds[indexA];
            const idB = buildingIds[indexB];

            const centroidA = tile.getBuildingCentroid(idA);
            const centroidB = tile.getBuildingCentroid(idB);

            if (!centroidA || !centroidB) {
                continue;
            }

            // Per-building frustum check using the engine's own method,
            // passing tile-local centroids — toSpace(tile.matrixWorld) inside
            // isPointInFrustum handles the coordinate conversion correctly.
            if (!this.isPointInFrustum(camera, tile, centroidA) ||
                !this.isPointInFrustum(camera, tile, centroidB)) {
                continue;
            }

            // Reject far-away pairs: a distant intersection isn't practically
            // visible to a human even if it changes enough pixels to pass
            // verification. tile.matrixWorld yields camera-relative coords, so
            // compare against cameraRelativePos, not the absolute camera.position.
            const worldA = Vec3.applyMatrix4(centroidA, tile.matrixWorld);
            if (Vec3.distance(worldA, cameraRelativePos) > maxCameraDistance) {
                continue;
            }

            const dx = (centroidB.x - centroidA.x) * overlapFraction;
            const dy = (centroidB.y - centroidA.y) * overlapFraction;
            const dz = (centroidB.z - centroidA.z) * overlapFraction;

            const success = tile.translateBuilding(idA, dx, dy, dz);

            if (!success) {
                continue;
            }

            console.log(`[injectBuildingIntersection] attempt ${attempt + 1}: tile ${tile.localId}, ` +
                `moving building ${idA} by dx=${dx.toFixed(1)}, dy=${dy.toFixed(1)}, dz=${dz.toFixed(1)}`);

            return {
                tileLocalId: tile.localId,
                buildingIdA: idA,
                buildingIdB: idB,
                dx,
                dy,
                dz,
                overlapFraction
            };
        }

        console.warn(`[injectBuildingIntersection] Gave up after ${maxAttempts} attempts — no on-screen pair found.`);
        return null;
    }

    /**
     * Like injectBuildingIntersection, but engineered to produce true z-fighting
     * rather than clean interpenetration seams. Z-fighting needs two surfaces at
     * (nearly) identical depth, so this picks two FLAT-ROOFED buildings, slides
     * one horizontally into the other, and shifts it vertically so both roof
     * planes are EXACTLY coplanar. The two roofs have different triangulations,
     * so their interpolated depths differ by sub-precision amounts across the
     * overlap area — the classic stitching/shimmering artifact.
     *
     * Call from Playwright:
     *   await page.evaluate("window.renderSystem.injectBuildingZFighting()")
     */
    public injectBuildingZFighting(
        overlapFraction: number = 1.0,
        maxTiles: number = 8,
        maxRoofHeightDelta: number = 8,
        minFlatVertices: number = 6,
        maxPairDistance: number = 60,
        minPairDistance: number = 1.5,
        maxCameraDistance: number = 400,
        tiltSlope: number = 0,
        duplicate: boolean = true,
        fitInside: boolean = false,
        minFitScale: number = 0.4
    ): BuildingInjectionResult | null {
        const sceneSystem = this.systemManager.getSystem(SceneSystem);
        const tiles = sceneSystem.objects.tiles;
        const camera = sceneSystem.objects.camera;

        const candidateTiles = tiles.filter(tile =>
            tile.inFrustum &&
            tile.extrudedMesh &&
            tile.buildingOffsetMap.size >= 2
        );

        if (candidateTiles.length === 0) {
            console.warn('[injectBuildingZFighting] No candidate tiles found.');
            return null;
        }

        // Nearest tiles first so the z-fight lands close to the camera.
        candidateTiles.sort((a, b) =>
            (a.distanceToCamera ?? Infinity) - (b.distanceToCamera ?? Infinity)
        );

        // The camera's position in the camera-relative space tile.matrixWorld maps to.
        const cameraRelativePos = new Vec3(0, camera.position.y, 0);

        for (const tile of candidateTiles.slice(0, maxTiles)) {
            // Collect every flat-roofed, on-screen building in this tile.
            const suitable: {id: number; centroid: Vec3; maxY: number; roofSignature: number}[] = [];

            for (const id of tile.buildingOffsetMap.keys()) {
                const centroid = tile.getBuildingCentroid(id);
                const roof = tile.getBuildingRoofInfo(id);

                if (!centroid || !roof) continue;
                if (roof.flatVertexCount < minFlatVertices) continue;
                if (roof.roofSignature < 0) continue;
                if (!this.isPointInFrustum(camera, tile, centroid)) continue;

                // Reject buildings too far from the camera: a distant z-fight,
                // even if it changes enough pixels to pass verification, is not
                // practically visible to a human. tile.matrixWorld yields
                // CAMERA-RELATIVE coords (the tile hierarchy is offset by
                // -camera.x/-camera.z via the scene wrapper), so the camera sits
                // at (0, camera.position.y, 0) in this space — NOT at the absolute
                // mercator camera.position.
                const worldCentroid = Vec3.applyMatrix4(centroid, tile.matrixWorld);
                if (Vec3.distance(worldCentroid, cameraRelativePos) > maxCameraDistance) continue;

                suitable.push({id, centroid, maxY: roof.maxY, roofSignature: roof.roofSignature});
            }

            if (suitable.length < 2) {
                continue;
            }

            // Collect compatible pairs, CLOSEST first. A small separation keeps the
            // horizontal slide short, so building A stays near B and on screen —
            // the failure mode we're avoiding is teleporting A hundreds of metres
            // into a far-away partner, which produces a tiny z-fight in the
            // distance instead of a prominent near-field one.
            const pairs: {a: typeof suitable[0]; b: typeof suitable[0]; dist: number}[] = [];

            for (let i = 0; i < suitable.length; i++) {
                for (let j = i + 1; j < suitable.length; j++) {
                    const a = suitable[i];
                    const b = suitable[j];

                    if (Math.abs(a.maxY - b.maxY) > maxRoofHeightDelta) continue;

                    // Require DIFFERENT roof appearance, else the coplanar overlap
                    // renders identically whichever surface wins and the z-fight is
                    // invisible ("normalized"). This is the fix the user asked for:
                    // only place roofs of different textures/colors together.
                    if (a.roofSignature === b.roofSignature) continue;

                    const ddx = b.centroid.x - a.centroid.x;
                    const ddz = b.centroid.z - a.centroid.z;
                    const dist = Math.sqrt(ddx * ddx + ddz * ddz);

                    // Below minPairDistance the two ids are almost always parts of
                    // the SAME physical building (Simple 3D Buildings splits a
                    // building into parts sharing a footprint) — overlapping those
                    // is a no-op, so require a real gap between distinct buildings.
                    if (dist < minPairDistance || dist > maxPairDistance) continue;

                    pairs.push({a, b, dist});
                }
            }

            pairs.sort((p, q) => p.dist - q.dist);

            // Pick the closest pair (in either direction) whose copy can sit inside
            // the partner's footprint. With fitInside the copy is placed at a point
            // inside B and shrunk horizontally until every vertex lies on B's roof,
            // so nothing overhangs onto the ground (an overhang reads as a building
            // intersection, not z-fighting). The copy's walls then sit under B's
            // roof and are hidden; only the coplanar roofs remain visible.
            let chosen: {a: typeof suitable[0]; b: typeof suitable[0]; dist: number;
                pivotX: number; pivotZ: number; scale: number} | null = null;

            for (const pair of pairs) {
                const orientations = [[pair.a, pair.b], [pair.b, pair.a]];

                for (const [from, to] of orientations) {
                    if (!fitInside) {
                        chosen = {a: from, b: to, dist: pair.dist,
                            pivotX: from.centroid.x + (to.centroid.x - from.centroid.x) * overlapFraction,
                            pivotZ: from.centroid.z + (to.centroid.z - from.centroid.z) * overlapFraction,
                            scale: 1};
                        break;
                    }

                    const fit = RenderSystem.fitInsideFootprint(tile, from.id, from.centroid, to.id);

                    if (fit && fit.scale >= minFitScale && (!chosen || fit.scale > chosen.scale)) {
                        chosen = {a: from, b: to, dist: pair.dist, ...fit};
                    }
                }

                if (chosen) {
                    break;
                }
            }

            if (!chosen) {
                continue;
            }

            // Move A's copy so its centroid lands on the pivot inside B, aligning roofs exactly.
            const {a, b, pivotX, pivotZ, scale} = chosen;
            const dx = pivotX - a.centroid.x;
            const dz = pivotZ - a.centroid.z;
            const dy = b.maxY - a.maxY;

            // Move a COPY of A rather than A itself, so A's original footprint is not
            // left as an empty patch of ground (which would be a second, unintended
            // anomaly in the frame).
            const movedId = duplicate ? tile.duplicateBuilding(a.id) : a.id;

            if (movedId === null) {
                continue;
            }

            const success = tile.translateBuilding(movedId, dx, dy, dz);

            if (!success) {
                continue;
            }

            if (scale < 1) {
                tile.scaleBuildingXZ(movedId, pivotX, pivotZ, scale);
            }

            // Optional slant of the copy around B's centroid. Default 0: exact
            // coplanarity gives the strongest z-fighting (stripes across the whole
            // overlap). The depth buffer is Depth32Float with near=10 (~0.2 mm
            // resolution at 200 m), so any slope above ~3e-5 resolves cleanly into a
            // sharp intersection line instead of z-fighting; ~1e-5 gives a partial band.
            if (tiltSlope > 0) {
                tile.tiltBuilding(movedId, b.centroid.x, b.centroid.z, tiltSlope, tiltSlope * 0.6);
            }

            console.log(`[injectBuildingZFighting] tile ${tile.localId}, ` +
                `moving ${duplicate ? 'copy of ' : ''}building ${a.id} by dx=${dx.toFixed(1)}, dy=${dy.toFixed(3)}, dz=${dz.toFixed(1)} ` +
                `(pair ${chosen.dist.toFixed(1)}m apart, roof planes aligned at y=${b.maxY.toFixed(2)}, ` +
                `fitScale=${scale.toFixed(3)}, tiltSlope=${tiltSlope})`);

            return {
                tileLocalId: tile.localId,
                buildingIdA: a.id,
                buildingIdB: b.id,
                dx,
                dy,
                dz,
                overlapFraction,
                fitScale: scale
            };
        }

        console.warn(`[injectBuildingZFighting] Gave up — no nearby flat-roofed on-screen pair found.`);
        return null;
    }

    /**
     * Where and how much to shrink a copy of building A so it lies entirely inside
     * building B's footprint (B's flat-roof triangles in XZ, tile-local coords).
     * The pivot is B's area-weighted roof centroid, or the centroid of B's largest
     * roof triangle when that falls outside (L/U-shaped footprints). A's copy is
     * centred on the pivot and the largest scale in (0, 1] keeping every vertex
     * inside B is found by bisection, then pulled in by `margin` so edges don't
     * coincide. Returns null if B has no usable roof.
     */
    private static fitInsideFootprint(
        tile: Tile, idA: number, centroidA: Vec3, idB: number, margin: number = 0.97
    ): {pivotX: number; pivotZ: number; scale: number} | null {
        const tris = tile.getBuildingRoofTrianglesXZ(idB);
        const vertsA = tile.getBuildingVerticesXZ(idA);

        if (!tris || tris.length === 0 || !vertsA) {
            return null;
        }

        let areaSum = 0, cx = 0, cz = 0;
        let largestArea = 0, largestX = 0, largestZ = 0;

        for (let t = 0; t < tris.length; t += 6) {
            const area = Math.abs(
                (tris[t + 2] - tris[t]) * (tris[t + 5] - tris[t + 1]) -
                (tris[t + 4] - tris[t]) * (tris[t + 3] - tris[t + 1])
            ) / 2;
            const tx = (tris[t] + tris[t + 2] + tris[t + 4]) / 3;
            const tz = (tris[t + 1] + tris[t + 3] + tris[t + 5]) / 3;

            areaSum += area;
            cx += tx * area;
            cz += tz * area;

            if (area > largestArea) {
                largestArea = area;
                largestX = tx;
                largestZ = tz;
            }
        }

        if (areaSum <= 0) {
            return null;
        }

        let pivotX = cx / areaSum;
        let pivotZ = cz / areaSum;

        if (!RenderSystem.pointInTrianglesXZ(pivotX, pivotZ, tris)) {
            pivotX = largestX;
            pivotZ = largestZ;
        }

        // Offsets of A's distinct XZ vertices from its centroid (walls repeat the
        // footprint ring at several heights, so dedupe to cut the work).
        const offsets: number[] = [];
        const seen = new Set<string>();

        for (let i = 0; i < vertsA.length; i += 2) {
            const ox = vertsA[i] - centroidA.x;
            const oz = vertsA[i + 1] - centroidA.z;
            const key = `${ox.toFixed(2)},${oz.toFixed(2)}`;

            if (!seen.has(key)) {
                seen.add(key);
                offsets.push(ox, oz);
            }
        }

        const fits = (s: number): boolean => {
            for (let i = 0; i < offsets.length; i += 2) {
                if (!RenderSystem.pointInTrianglesXZ(pivotX + offsets[i] * s, pivotZ + offsets[i + 1] * s, tris)) {
                    return false;
                }
            }
            return true;
        };

        let scale: number;

        if (fits(1)) {
            scale = 1;
        } else {
            let lo = 0, hi = 1;

            for (let iter = 0; iter < 16; iter++) {
                const mid = (lo + hi) / 2;

                if (fits(mid)) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }

            scale = lo;
        }

        return {pivotX, pivotZ, scale: scale * margin};
    }

    /** True if (x, z) lies inside any triangle of a flat [x0, z0, x1, z1, x2, z2, ...] list. */
    private static pointInTrianglesXZ(x: number, z: number, tris: number[], eps: number = 1e-4): boolean {
        for (let t = 0; t < tris.length; t += 6) {
            const ax = tris[t], az = tris[t + 1];
            const bx = tris[t + 2], bz = tris[t + 3];
            const cx = tris[t + 4], cz = tris[t + 5];

            const d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz);
            const d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz);
            const d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az);

            const hasNeg = d1 < -eps || d2 < -eps || d3 < -eps;
            const hasPos = d1 > eps || d2 > eps || d3 > eps;

            if (!(hasNeg && hasPos)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Replays a previously recorded building injection deterministically.
     * Pass the BuildingInjectionResult object saved from a prior
     * injectBuildingIntersection call to reproduce the exact same visual error.
     * Returns true if the tile and building were found and the patch was applied.
     */
    public replayBuildingIntersection(result: BuildingInjectionResult): boolean {
        const sceneSystem = this.systemManager.getSystem(SceneSystem);
        const tiles = sceneSystem.objects.tiles;

        const tile = tiles.find(t => t.localId === result.tileLocalId);

        if (!tile) {
            console.warn(`[replayBuildingIntersection] Tile ${result.tileLocalId} not found — is the same URL loaded?`);
            return false;
        }

        if (!tile.extrudedMesh) {
            console.warn(`[replayBuildingIntersection] Tile ${result.tileLocalId} has no extrudedMesh yet — tiles still loading?`);
            return false;
        }

        return tile.translateBuilding(result.buildingIdA, result.dx, result.dy, result.dz);
    }
}