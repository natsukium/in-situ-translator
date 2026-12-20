import * as fc from "fast-check";

declare const __FC_NUM_RUNS__: string;

const numRuns = Number(__FC_NUM_RUNS__);
if (numRuns > 0) fc.configureGlobal({ numRuns });
