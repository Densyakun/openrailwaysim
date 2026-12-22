import fs from 'node:fs';
import path from 'node:path';
import { generateTracksFromFeatureCollections } from '../lib/featureCollectionTracks';

type SaveData = {
  originCoordinate: [number, number];
  featureCollections: Parameters<typeof generateTracksFromFeatureCollections>[0];
  tracks: unknown;
  switches?: unknown;
  platforms?: unknown;
  diagrams?: unknown;
  trains?: unknown;
  trainGroups?: unknown;
  constructionZones?: unknown;
  tunnels?: unknown;
  terrainCsgCache?: unknown;
};

const savePath = path.resolve(process.argv[2] ?? '../openrailwaysim-saves/yamanote.json');
const save = JSON.parse(fs.readFileSync(savePath, 'utf8')) as SaveData;

const result = generateTracksFromFeatureCollections(save.featureCollections, {
  originCoordinate: save.originCoordinate,
});

save.tracks = result.tracks;
save.switches = result.switches;
save.platforms = {};
save.diagrams = {};
save.trains = {};
save.trainGroups = {};
save.constructionZones = {};
save.tunnels = {};
delete save.terrainCsgCache;

fs.writeFileSync(savePath, JSON.stringify(save));
console.log(`save: ${savePath}`);
console.log(`features: ${result.featureCount}, chains: ${result.chainCount}, closed: ${result.closedChainCount}`);
console.log(`tracks: ${result.trackIds.length}, switches: ${result.switchCount}`);
result.gaugeBoundaries.forEach(boundary => {
  console.log(
    `gauge boundary: ${boundary.coordinate[0].toFixed(6)}, ${boundary.coordinate[1].toFixed(6)} `
    + `${boundary.gauges[0]}mm <-> ${boundary.gauges[1]}mm `
    + `(${boundary.featureIds[0]} / ${boundary.featureIds[1]})`
  );
});
console.log(`wrote ${fs.statSync(savePath).size} bytes`);
