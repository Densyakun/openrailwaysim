import { proxy } from "valtio";

export const terrainsState = proxy<{
  hoveredTileX: number;
  hoveredTileY: number;
  selectedTileX: number;
  selectedTileY: number;
  isVisible: boolean;
  showLodDebug: boolean;
}>({
  hoveredTileX: -1,
  hoveredTileY: -1,
  selectedTileX: -1,
  selectedTileY: -1,
  isVisible: true,
  showLodDebug: false,
});

export const terrainLodState = proxy<{
  step: number;
}>({
  step: 1,
});
