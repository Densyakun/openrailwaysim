import { proxy } from "valtio";
import { initialProceduralJobState, type ProceduralJobState } from "@/lib/proceduralRegistry";

export const proceduralJobState = proxy<ProceduralJobState>({
  ...initialProceduralJobState,
  logs: [],
});
