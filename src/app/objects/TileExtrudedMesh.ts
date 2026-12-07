import RenderableObject3D from "./RenderableObject3D";
import AbstractMesh from "~/lib/renderer/abstract-renderer/AbstractMesh";
import AbstractRenderer from "~/lib/renderer/abstract-renderer/AbstractRenderer";
import {RendererTypes} from "~/lib/renderer/RendererTypes";
import Vec3 from "~/lib/math/Vec3";
import {Tile3DBuffersExtruded} from "~/lib/tile-processing/tile3d/buffers/Tile3DBuffers";

interface MeshDisplayBufferPatch {
	start: number;
	size: number;
	value: number;
}
interface MeshPositionBufferPatch {
    start: number;
    size: number;
    dx: number;
    dy: number;
    dz: number;
}
// Tilt patch: adds dy = slopeX*(x - pivotX) + slopeZ*(z - pivotZ) to each vertex in
// [start, start+size). Used to slant one building so its roof crosses another's flat
// roof, producing a prominent z-fighting / moiré band along the crossing.
interface MeshPositionTiltPatch {
    start: number;
    size: number;
    pivotX: number;
    pivotZ: number;
    slopeX: number;
    slopeZ: number;
}
// Scale patch: scales x/z of each vertex in [start, start+size) about (pivotX, pivotZ),
// leaving y untouched. Used to shrink a z-fighting copy to fit inside its partner's
// footprint.
interface MeshPositionScalePatch {
	start: number;
	size: number;
	pivotX: number;
	pivotZ: number;
	scale: number;
}
// Duplicate patch: appends a copy of vertices [start, start+size) to the end of every
// attribute buffer. The mesh is non-indexed, so this adds a full copy of a building
// that can then be moved/tilted while the original stays in place.
interface MeshDuplicatePatch {
	start: number;
	size: number;
}

const EXTRUDED_ATTRIBUTE_BUFFERS: {attribute: string; buffer: keyof Tile3DBuffersExtruded}[] = [
	{attribute: 'position', buffer: 'positionBuffer'},
	{attribute: 'normal', buffer: 'normalBuffer'},
	{attribute: 'color', buffer: 'colorBuffer'},
	{attribute: 'uv', buffer: 'uvBuffer'},
	{attribute: 'textureId', buffer: 'textureIdBuffer'},
	{attribute: 'localId', buffer: 'localIdBuffer'},
	{attribute: 'display', buffer: null}
];

export default class TileExtrudedMesh extends RenderableObject3D {
	public mesh: AbstractMesh = null;
	private meshDisplayBufferPatches: MeshDisplayBufferPatch[] = [];
	private meshPositionBufferPatches: MeshPositionBufferPatch[] = [];
	private meshPositionTiltPatches: MeshPositionTiltPatch[] = [];
	private meshPositionScalePatches: MeshPositionScalePatch[] = [];
	private meshDuplicatePatches: MeshDuplicatePatch[] = [];
	// Vertex count including queued (not yet applied) duplicates, so callers can
	// address a copy's vertex range immediately.
	private vertexCount: number;

	public constructor(private buffers: Tile3DBuffersExtruded) {
		super();

		this.vertexCount = buffers.positionBuffer.length / 3;

		const box = buffers.boundingBox;

		this.setBoundingBox(
			new Vec3(box.minX, box.minY, box.minZ),
			new Vec3(box.maxX, box.maxY, box.maxZ)
		);
	}

	public addDisplayBufferPatch(patch: MeshDisplayBufferPatch): void {
		this.meshDisplayBufferPatches.push(patch);
	}

	public addPositionPatch(patch: MeshPositionBufferPatch): void {
    this.meshPositionBufferPatches.push(patch);
	}

	public addPositionTiltPatch(patch: MeshPositionTiltPatch): void {
		this.meshPositionTiltPatches.push(patch);
	}

	public addPositionScalePatch(patch: MeshPositionScalePatch): void {
		this.meshPositionScalePatches.push(patch);
	}

	/**
	 * Queues a copy of vertices [start, start+size) and returns the copy's start
	 * index. Position/tilt patches on the returned range apply to the copy only.
	 */
	public addDuplicatePatch(start: number, size: number): number {
		const copyStart = this.vertexCount;

		this.meshDuplicatePatches.push({start, size});
		this.vertexCount += size;

		return copyStart;
	}

	public isMeshReady(): boolean {
		return this.mesh !== null
			&& this.meshDuplicatePatches.length === 0
			&& this.meshDisplayBufferPatches.length === 0
			&& this.meshPositionBufferPatches.length === 0
			&& this.meshPositionTiltPatches.length === 0
			&& this.meshPositionScalePatches.length === 0;
	}

	public updateMesh(renderer: AbstractRenderer): void {
		if (!this.mesh) {
			this.mesh = renderer.createMesh({
				attributes: [
					renderer.createAttribute({
						name: 'position',
						size: 3,
						type: RendererTypes.AttributeType.Float32,
						format: RendererTypes.AttributeFormat.Float,
						normalized: false,
						buffer: renderer.createAttributeBuffer({
							data: this.buffers.positionBuffer
						})
					}),
					renderer.createAttribute({
						name: 'normal',
						size: 3,
						type: RendererTypes.AttributeType.Float32,
						format: RendererTypes.AttributeFormat.Float,
						normalized: false,
						buffer: renderer.createAttributeBuffer({
							data: this.buffers.normalBuffer
						})
					}),
					renderer.createAttribute({
						name: 'color',
						size: 3,
						type: RendererTypes.AttributeType.UnsignedByte,
						format: RendererTypes.AttributeFormat.Float,
						normalized: true,
						buffer: renderer.createAttributeBuffer({
							data: this.buffers.colorBuffer
						})
					}),
					renderer.createAttribute({
						name: 'uv',
						size: 2,
						type: RendererTypes.AttributeType.Float32,
						format: RendererTypes.AttributeFormat.Float,
						normalized: false,
						buffer: renderer.createAttributeBuffer({
							data: this.buffers.uvBuffer
						})
					}),
					renderer.createAttribute({
						name: 'textureId',
						size: 1,
						type: RendererTypes.AttributeType.UnsignedByte,
						format: RendererTypes.AttributeFormat.Integer,
						normalized: false,
						buffer: renderer.createAttributeBuffer({
							data: this.buffers.textureIdBuffer
						})
					}),
					renderer.createAttribute({
						name: 'localId',
						size: 1,
						type: RendererTypes.AttributeType.UnsignedInt,
						format: RendererTypes.AttributeFormat.Integer,
						normalized: false,
						buffer: renderer.createAttributeBuffer({
							data: this.buffers.localIdBuffer
						})
					}),
					renderer.createAttribute({
						name: 'display',
						size: 1,
						type: RendererTypes.AttributeType.UnsignedByte,
						format: RendererTypes.AttributeFormat.Integer,
						normalized: false,
						buffer: renderer.createAttributeBuffer({
							data: new Uint8Array(this.buffers.localIdBuffer.length)
						})
					})
				]
			});
		}

		// Duplicates first, so position/tilt patches queued for the copy's range find it.
		for (const {start, size} of this.meshDuplicatePatches) {
			const oldCount = this.mesh.getAttribute('position').buffer.data.length / 3;

			for (const {attribute, buffer: bufferKey} of EXTRUDED_ATTRIBUTE_BUFFERS) {
				const buffer = this.mesh.getAttribute(attribute).buffer;
				const data = buffer.data;
				const components = data.length / oldCount;
				const grown = new (data.constructor as any)((oldCount + size) * components);

				grown.set(data);
				grown.set(data.subarray(start * components, (start + size) * components), oldCount * components);
				buffer.setData(grown);

				// Keep the CPU-side buffers in sync (centroid/roof queries read them).
				if (bufferKey) {
					(this.buffers as any)[bufferKey] = grown;
				}
			}
		}

		this.meshDuplicatePatches.length = 0;

		for (const {start, size, value} of this.meshDisplayBufferPatches) {
			const buffer = this.mesh.getAttribute('display').buffer;
			const data = buffer.data;

			for (let i = start; i < start + size; i++) {
				data[i] = value;
			}

			buffer.setData(data);
		}

		this.meshDisplayBufferPatches.length = 0;

		for (const {start, size, dx, dy, dz} of this.meshPositionBufferPatches) {
			const buffer = this.mesh.getAttribute('position').buffer;
			const data = buffer.data;

			// position is 3 floats per vertex (x, y, z) — unlike the 1-byte-per-vertex
			// 'display' buffer above, we must multiply vertex indices by 3.
			for (let i = start; i < start + size; i++) {
				data[i * 3]     += dx;
				data[i * 3 + 1] += dy;
				data[i * 3 + 2] += dz;
			}

			buffer.setData(data);
		}

		this.meshPositionBufferPatches.length = 0;

		for (const {start, size, pivotX, pivotZ, slopeX, slopeZ} of this.meshPositionTiltPatches) {
			const buffer = this.mesh.getAttribute('position').buffer;
			const data = buffer.data;

			for (let i = start; i < start + size; i++) {
				const x = data[i * 3];
				const z = data[i * 3 + 2];
				data[i * 3 + 1] += slopeX * (x - pivotX) + slopeZ * (z - pivotZ);
			}

			buffer.setData(data);
		}

		this.meshPositionTiltPatches.length = 0;

		// After translation, so the pivot is in the building's final position.
		for (const {start, size, pivotX, pivotZ, scale} of this.meshPositionScalePatches) {
			const buffer = this.mesh.getAttribute('position').buffer;
			const data = buffer.data;

			for (let i = start; i < start + size; i++) {
				data[i * 3]     = pivotX + (data[i * 3] - pivotX) * scale;
				data[i * 3 + 2] = pivotZ + (data[i * 3 + 2] - pivotZ) * scale;
			}

			buffer.setData(data);
		}

		this.meshPositionScalePatches.length = 0;
	}

	public dispose(): void {
		if (this.mesh) {
			this.mesh.getAttribute('position').buffer.delete();
			this.mesh.getAttribute('normal').buffer.delete();
			this.mesh.getAttribute('color').buffer.delete();
			this.mesh.getAttribute('uv').buffer.delete();
			this.mesh.getAttribute('textureId').buffer.delete();
			this.mesh.getAttribute('localId').buffer.delete();
			this.mesh.getAttribute('display').buffer.delete();

			this.mesh.delete();
		}
	}
}