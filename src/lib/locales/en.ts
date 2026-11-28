import { enCore } from "./en-core";
import { enTrading } from "./en-trading";
import { enStats } from "./en-stats";
import { enAuto } from "./en-auto";
import { enAi } from "./en-ai";

export const en: Record<string, string> = {
  ...enCore,
  ...enTrading,
  ...enStats,
  ...enAuto,
  ...enAi,
};
