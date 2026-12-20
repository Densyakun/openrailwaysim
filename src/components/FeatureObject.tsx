import * as React from 'react'
import { Position } from 'geojson'
import { getRelativePosition, getRotation } from '@/lib/gis'

import { store } from '@/lib/game'
import { useStoreData } from "@/lib/client/useStoreData";

export default function FeatureObject({
  children,
  coordinate,
}: {
  children: React.ReactNode;
  coordinate: Position;
}) {
  const originCoordinate = useStoreData("originCoordinate");

  return <group position={getRelativePosition(coordinate, originCoordinate as number[])} rotation={getRotation(coordinate, originCoordinate as number[])}>
    {children}
  </group>;
}
