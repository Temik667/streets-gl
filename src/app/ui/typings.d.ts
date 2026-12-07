declare module "*.scss" {
	const styles: { [className: string]: string };
	export default styles;
}

declare const COMMIT_SHA: string;
declare const COMMIT_BRANCH: string;
declare const VERSION: string;
// Build with FLAT_TERRAIN=1 to skip the arcgis elevation server (unreachable on the
// IPv6-only HPC compute nodes) and render on flat (zero-height) terrain.
declare const FLAT_TERRAIN: boolean;