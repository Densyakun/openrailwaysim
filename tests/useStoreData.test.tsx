import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { createAppData, store } from "@/lib/game";
import { useStoreData } from "@/lib/client/useStoreData";

let renderCount = 0;

function FeatureCount() {
  const featureCollections = useStoreData("featureCollections");
  renderCount++;
  return <div>{Object.keys(featureCollections).length}</div>;
}

function TrackCount() {
  const tracks = useStoreData("tracks");
  renderCount++;
  return <div>{Object.keys(tracks).length}</div>;
}

beforeEach(() => {
  renderCount = 0;
  store.data = createAppData();
});

describe("useStoreData", () => {
  it("updates when the root property is replaced", async () => {
    render(<FeatureCount />);
    expect(screen.getByText("0")).toBeInTheDocument();

    await act(async () => {
      store.data.featureCollections = {
        fc1: { value: { type: "FeatureCollection", features: [] } },
      };
      await Promise.resolve();
    });

    expect(screen.getByText("1")).toBeInTheDocument();
  });

  it("does not rerender when unrelated properties change", () => {
    render(<FeatureCount />);
    const renders = renderCount;

    act(() => {
      store.data.nowDate += 1000;
    });

    expect(renderCount).toBe(renders);
  });

  it("does not rerender tracks when train state changes every frame", async () => {
    store.data.trains = { t: { speed: 0, bogies: [], otherBodies: [] } as never };
    store.data.tracks = { tr: { length: 1 } as never };
    render(<TrackCount />);
    const renders = renderCount;

    await act(async () => {
      store.data.trains.t.speed = 1;
      store.data.nowDate += 1;
      await Promise.resolve();
    });

    expect(renderCount).toBe(renders);
  });
});
